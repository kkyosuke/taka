import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { agent } from "../db/schema/board.ts";
import { task, taskState } from "../db/schema/task.ts";
import { accepted } from "../legal.ts";
import { activeAgent, type Actor } from "../tasks/identity.ts";
import { listIntake, routeIntake } from "../tasks/intake.ts";
import { classify, isRoutingDecision, type IntakeAdvisor, type PrivateRoutingSummary, type Topic } from "./routing.ts";

type Outcome = "disabled" | "unavailable" | "insufficient_evidence" | "abstained" | "stale_or_unavailable" | "reserved";

// One bounded manual invocation only. No entry point, environment lookup,
// global fetch, polling, background startup, or automatic retries.
export async function runIntakeOnce(
  db: TaskDatabase,
  actor: Actor,
  options?: { enabled: boolean; advisor: IntakeAdvisor },
): Promise<Outcome> {
  if (options?.enabled !== true) return "disabled";
  if (!actor.agentId) return "unavailable";
  const permitted = async () => {
    const active = await activeAgent(db, actor.agentId!);
    if (active.boardId !== actor.boardId || !(await accepted(db, { boardId: actor.boardId }))) return false;
    const [enabled] = await db.select({ id: agent.id }).from(agent)
      .where(and(eq(agent.id, actor.agentId!), eq(agent.boardId, actor.boardId), eq(agent.routeIntake, true)));
    return Boolean(enabled);
  };
  let mayHaveWritten = false;
  try {
    if (!(await permitted())) return "unavailable";
    const { requests, candidates } = await listIntake(db, actor);
    if (!requests.length || !candidates.length) return "unavailable";
    // Conservative first pass: skip all requests with prerequisites. The owner
    // can route those manually; never route based on stale completion of parents.
    const inspected = requests.flatMap((row) => {
      if (row.dependencyIds.length) return [];
      const scope = classify(row.title + "\n" + row.description);
      return scope.length ? [{ entry: row, scope }] : [];
    }).slice(0, 3);
    async function rankedHistory(entry: (typeof requests)[number], scope: Topic[]) {
      // Limit completed tasks, never agents by display-name order. Joining
      // here also avoids one D1 parameter per agent and checks current access.
      const history = await db.select({ assignee: agent.id, title: task.title })
        .from(taskState).innerJoin(task, and(eq(task.id, taskState.taskId), eq(task.boardId, taskState.boardId)))
        .innerJoin(agent, and(eq(agent.id, taskState.assigneeId), eq(agent.boardId, task.boardId)))
        .where(and(
          eq(task.boardId, actor.boardId), eq(taskState.status, "completed"),
          sql`${task.projectId} IS ${entry.projectId}`,
          isNull(agent.disabledAt), ne(agent.id, actor.agentId!),
        )).orderBy(desc(taskState.updatedAt), task.id).limit(120);
      const counts = new Map<string, number>();
      for (const item of history) {
        // A multi-topic request needs evidence covering all of its topics.
        const previous = new Set(classify(item.title));
        if (scope.every((name) => previous.has(name)))
          counts.set(item.assignee, (counts.get(item.assignee) ?? 0) + 1);
      }
      return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5);
    }
    let eligible;
    for (const item of inspected) {
      const ranked = await rankedHistory(item.entry, item.scope);
      if (ranked.length && ranked[0][1] >= 2 && ranked[0][1] !== ranked[1]?.[1]) {
        eligible = { ...item, ranked };
        break;
      }
    }
    if (!eligible) return "insufficient_evidence";
    const { entry, scope, ranked } = eligible;
    const summary: PrivateRoutingSummary = {
      topics: [...scope],
      candidates: ranked.map(([, relatedCompletions], index) => ({
        alias: `c${index + 1}`, relatedCompletions,
      })),
    };
    // Values reaching the model are only closed-vocabulary topic labels and counts.
    // Model output can veto, but cannot broaden the locally checked evidence.
    if (!(await permitted())) return "unavailable";
    const result = await options.advisor(summary);
    if (!isRoutingDecision(result) || result.candidate !== "c1") return "abstained";
    if (!(await permitted())) return "unavailable";
    // The recommendation is valid only for the same aliases and evidence.
    // routeIntake separately guards the request and assignment in the UPDATE.
    const current = await rankedHistory(entry, scope);
    if (current.length !== ranked.length || current.some(([id, count], i) =>
      id !== ranked[i][0] || count !== ranked[i][1])) return "stale_or_unavailable";
    mayHaveWritten = true;
    await routeIntake(db, actor, entry.id, {
      agentId: ranked[0][0],
      assignmentVersion: entry.assignmentVersion,
      requestVersion: entry.requestVersion,
      // Store our own explanation, never arbitrary model text or a private history excerpt.
      reason: `${entry.projectId ? "同じプロジェクト" : "プロジェクト未指定のタスク"}の関連する完了実績（${ranked[0][1]}件）をもとに担当予定を設定しました。`,
    });
    return "reserved";
  } catch {
    // Never log task data, credentials, model output or service error strings.
    // A write receipt may be lost; callers must check TAKA and never auto-retry.
    return mayHaveWritten ? "stale_or_unavailable" : "unavailable";
  }
}
