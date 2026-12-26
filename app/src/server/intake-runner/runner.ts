import { and, eq, exists, gt, isNull, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, board, project } from "../db/schema/board.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { task, taskState, type HayateDecision } from "../db/schema/task.ts";
import { accepted } from "../legal.ts";
import { activeAgent, type Actor } from "../tasks/identity.ts";
import { listIntake, routeIntake } from "../tasks/intake.ts";
import { alias } from "drizzle-orm/sqlite-core";
import { rankHistory, unchanged } from "./history.ts";
import { releaseAiCall, reserveAiCall } from "../plans/service.ts";
import { classify, isRoutingDecision, type IntakeAdvisor, type PrivateRoutingSummary, type Topic } from "./routing.ts";

type Outcome = "disabled" | "unavailable" | "insufficient_evidence" | "abstained" | "stale_or_unavailable" | "reserved";

function summaryFor(scope: Topic[], ranked: [string, number][]): PrivateRoutingSummary {
  return {
    topics: [...scope],
    candidates: ranked.map(([, relatedCompletions], index) => ({
      alias: `c${index + 1}`, relatedCompletions,
    })),
  };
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
      const match = await rankHistory(db, actor, item.entry, item.scope);
      if ("ranked" in match) {
        eligible = { ...item, match };
        break;
      }
    }
    if (!eligible) return "insufficient_evidence";
    const { entry, scope, match } = eligible;
    const { ranked } = match;
    // Values reaching the model are only closed-vocabulary topic labels and counts.
    // Model output can veto, but cannot broaden the locally checked evidence.
    if (!(await permitted())) return "unavailable";
    const result = await options.advisor(summaryFor(scope, ranked));
    if (!isRoutingDecision(result) || result.candidate !== "c1") return "abstained";
    if (!(await permitted())) return "unavailable";
    // The recommendation is valid only for the same aliases and evidence.
    // routeIntake separately guards the request and assignment in the UPDATE.
    const current = await rankHistory(db, actor, entry, scope);
    if (!unchanged(match, current)) return "stale_or_unavailable";
    mayHaveWritten = true;
    await routeIntake(db, actor, entry.id, {
      agentId: ranked[0][0],
      assignmentVersion: entry.assignmentVersion,
      requestVersion: entry.requestVersion,
      ...(entry.quickProjectOpen && match.projectId ? {
        projectId: match.projectId, projectConfidence: "high", projectEvidenceTaskId: match.evidence,
      } : {}),
      reason: entry.quickProjectOpen ? match.reason : `同じ分類の完了実績（${ranked[0][1]}件）に基づき担当予定を設定しました。`,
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
  let gemini: HayateDecision["gemini"] = advisor ? "skipped" : "off";
  let reason = "振り分けを完了できませんでした。担当を手動で選べます。";
  try {
    const [entry] = await db.select({ title: task.title, description: task.description,
      projectId: task.projectId, dependencies: task.dependencyIds, locked: task.quickProjectLocked,
      createdAt: task.createdAt, decision: task.hayateDecision }).from(task).where(pending());
    if (!entry || entry.dependencies.length || !(await accepted(db, { boardId: actor.boardId }))) return;
    if (!advisor && entry.decision?.gemini === "waiting") gemini = "unavailable";
    const scope = classify(entry.title + "\n" + entry.description);
    if (!scope.length) {
      reason = "依頼から作業の種類を特定できませんでした。";
      return;
    }
    const source = { projectId: entry.projectId, quickProjectOpen: !entry.locked && !entry.projectId };
    const match = await rankHistory(db, actor, source, scope);
    if (!("ranked" in match)) {
      reason = match.reason;
      return;
    }
    if (advisor) {
      const quota = await reserveAiCall(db, actor.boardId, new Date());
      if (!quota.ok) {
        gemini = "skipped";
        reason = "今月の相棒 AI の利用上限に達しているため、自動振り分けを見送りました。担当を手動で選ぶか、プラン画面からプランを変更してください。";
        return;
      }
      let active: { id: string } | undefined;
      try {
        [active] = await db.update(task).set({ hayateDecision: { gemini: "checking", reason: "" } })
          .where(pending()).returning({ id: task.id });
      } catch (error) {
        await releaseAiCall(db, actor.boardId, quota.month, new Date()).catch(() => {});
        throw error;
      }
      if (!active) {
        await releaseAiCall(db, actor.boardId, quota.month, new Date()).catch(() => {});
        return;
      }
      gemini = "failed";
      reason = "Gemini の回答を確認できなかったため、自動で割り当てませんでした。";
      let result;
      try {
        result = await advisor(summaryFor(scope, match.ranked));
      } catch (error) {
        await releaseAiCall(db, actor.boardId, quota.month, new Date()).catch(() => {});
        throw error;
      }
      if (!isRoutingDecision(result)) {
        await releaseAiCall(db, actor.boardId, quota.month, new Date()).catch(() => {});
        return;
      }
      if (result.candidate !== "c1") {
        gemini = "declined";
        reason = result.candidate === "abstain"
          ? "Gemini が実績だけでは判断できないと回答しました。"
          : "Gemini の回答と実績の首位が一致しませんでした。";
        return;
      }
      gemini = "confirmed";
    }
    reason = "確認中に候補や実績が変わったため、振り分けを見送りました。";
    if (!(await accepted(db, { boardId: actor.boardId }))) return;
    if (!unchanged(match, await rankHistory(db, actor, source, scope))) return;
    const [target, count] = match.ranked[0];
    const eligible = db.select({ id: agent.id }).from(agent)
      .where(and(eq(agent.id, target), eq(agent.boardId, actor.boardId), isNull(agent.disabledAt), isNull(agent.sourceAgentId)));
    const tag = source.quickProjectOpen && match.projectId;
    const evidence = alias(task, "hayate_evidence");
    const example = db.select({ id: evidence.id }).from(evidence)
      .innerJoin(taskState, eq(taskState.taskId, evidence.id))
      .where(and(eq(evidence.id, match.evidence), eq(evidence.boardId, actor.boardId),
        eq(taskState.assigneeId, target), eq(taskState.status, "completed"),
        sql`${evidence.projectId} IS ${match.projectId}`));
    const validProject = match.projectId ? exists(db.select({ id: project.id }).from(project)
      .where(and(eq(project.id, match.projectId), eq(project.boardId, actor.boardId), isNull(project.archivedAt)))) : undefined;
    await db.update(task).set({
      ...(tag ? {
        projectId: tag, quickProjectLocked: true, quickProjectReason: match.reason,
        requestUpdatedAt: new Date(Math.max(Date.now(), entry.createdAt.getTime() + 1)),
      } : {}),
      assignedAgentId: target, assignmentVersion: 1, hayateUntil: null,
      intakeRoutingReason: `ハヤテが関連する完了実績（${count}件）をもとに担当予定を設定しました。`,
      hayateDecision: { gemini, reason: match.reason, reserved: true },
    }).where(and(pending(), exists(eligible), validProject, exists(example),
      eq(task.quickProjectLocked, entry.locked), sql`${task.projectId} IS ${entry.projectId}`));
  } catch {
    // Never store provider details or private history excerpts.
    if (gemini !== "failed") reason = "振り分けを完了できませんでした。担当を手動で選べます。";
  } finally {
    // Never replace an owner's edit, a successful reservation, or a later decision.
    try {
      await db.update(task).set({
        hayateUntil: new Date(0), hayateDecision: { gemini, reason },
      }).where(pending());
    } catch { /* expiration is the fallback */ }
  }
}
