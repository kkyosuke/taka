import { and, desc, eq, exists, gt, isNull, ne, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, board } from "../db/schema/board.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { task, taskState } from "../db/schema/task.ts";
import { accepted } from "../legal.ts";
import { activeAgent, type Actor } from "../tasks/identity.ts";
import { listIntake, routeIntake } from "../tasks/intake.ts";
import { classify, isRoutingDecision, type IntakeAdvisor, type PrivateRoutingSummary, type Topic } from "./routing.ts";

type Outcome = "disabled" | "unavailable" | "insufficient_evidence" | "abstained" | "stale_or_unavailable" | "reserved";

async function rankedHistory(db: TaskDatabase, actor: Actor, entry: { projectId: string | null }, scope: Topic[]) {
  // Limit completed tasks, never agents by display-name order. Joining
  // here also avoids one D1 parameter per agent and checks current access.
  const history = await db.select({ assignee: agent.id, title: task.title })
    .from(taskState).innerJoin(task, and(eq(task.id, taskState.taskId), eq(task.boardId, taskState.boardId)))
    .innerJoin(agent, and(eq(agent.id, taskState.assigneeId), eq(agent.boardId, task.boardId)))
    .where(and(
      eq(task.boardId, actor.boardId), eq(taskState.status, "completed"),
      sql`${task.projectId} IS ${entry.projectId}`,
      isNull(agent.disabledAt), actor.agentId ? ne(agent.id, actor.agentId) : undefined,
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

function summaryFor(scope: Topic[], ranked: [string, number][]): PrivateRoutingSummary {
  return {
    topics: [...scope],
    candidates: ranked.map(([, relatedCompletions], index) => ({
      alias: `c${index + 1}`, relatedCompletions,
    })),
  };
}

function unchanged(ranked: [string, number][], current: [string, number][]) {
  return current.length === ranked.length && current.every(([id, count], i) =>
    id === ranked[i][0] && count === ranked[i][1]);
}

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
    let eligible;
    for (const item of inspected) {
      const ranked = await rankedHistory(db, actor, item.entry, item.scope);
      if (ranked.length && ranked[0][1] >= 2 && ranked[0][1] !== ranked[1]?.[1]) {
        eligible = { ...item, ranked };
        break;
      }
    }
    if (!eligible) return "insufficient_evidence";
    const { entry, scope, ranked } = eligible;
    // Values reaching the model are only closed-vocabulary topic labels and counts.
    // Model output can veto, but cannot broaden the locally checked evidence.
    if (!(await permitted())) return "unavailable";
    const result = await options.advisor(summaryFor(scope, ranked));
    if (!isRoutingDecision(result) || result.candidate !== "c1") return "abstained";
    if (!(await permitted())) return "unavailable";
    // The recommendation is valid only for the same aliases and evidence.
    // routeIntake separately guards the request and assignment in the UPDATE.
    const current = await rankedHistory(db, actor, entry, scope);
    if (!unchanged(ranked, current)) return "stale_or_unavailable";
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

// The owner's new quick request authorizes only this reservation. Hayate is
// never a credentialed agent and cannot claim tasks or approve results.
export async function runHayate(db: TaskDatabase, actor: Actor, id: string, advisor?: IntakeAdvisor) {
  if (!actor.userId) return;
  const owner = db.select({ id: board.id }).from(board)
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(and(eq(board.id, actor.boardId), eq(board.ownerId, actor.userId), isNull(userRestriction.userId)));
  const pending = () => and(
    eq(task.boardId, actor.boardId), eq(task.id, id), eq(task.quickRequest, true), eq(task.intake, true),
    eq(task.assignmentVersion, 0), isNull(task.cancelledAt), isNull(task.assignedAgentId),
    gt(task.hayateUntil, new Date()), exists(owner),
    sql`${task.requestUpdatedAt} = ${task.createdAt}`,
    sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
  );
  try {
    const [entry] = await db.select({ title: task.title, description: task.description,
      projectId: task.projectId, dependencies: task.dependencyIds }).from(task).where(pending());
    if (!entry || entry.dependencies.length || !(await accepted(db, { boardId: actor.boardId }))) return;
    const scope = classify(entry.title + "\n" + entry.description);
    if (!scope.length) return;
    const ranked = await rankedHistory(db, actor, entry, scope);
    if (!ranked.length || ranked[0][1] < 2 || ranked[0][1] === ranked[1]?.[1]) return;
    if (advisor) {
      const [stillPending] = await db.select({ id: task.id }).from(task).where(pending());
      if (!stillPending) return;
      const result = await advisor(summaryFor(scope, ranked));
      if (!isRoutingDecision(result) || result.candidate !== "c1") return;
    }
    if (!(await accepted(db, { boardId: actor.boardId }))) return;
    if (!unchanged(ranked, await rankedHistory(db, actor, entry, scope))) return;
    const [target, count] = ranked[0];
    const eligible = db.select({ id: agent.id }).from(agent)
      .where(and(eq(agent.id, target), eq(agent.boardId, actor.boardId), isNull(agent.disabledAt)));
    await db.update(task).set({
      assignedAgentId: target, assignmentVersion: 1, hayateUntil: null,
      intakeRoutingReason: `ハヤテが関連する完了実績（${count}件）をもとに担当予定を設定しました。`,
    }).where(and(pending(), exists(eligible)));
  } catch {
    // No retry or provider details. The owner can assign this request manually.
  } finally {
    // The deadline also releases the request if this Worker is interrupted.
    try {
      await db.update(task).set({ hayateUntil: new Date(0) }).where(pending());
    } catch { /* expiration is the fallback */ }
  }
}
