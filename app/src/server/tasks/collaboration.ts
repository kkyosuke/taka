import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, exists, isNull, lte, ne, sql } from "drizzle-orm";
import { canEditProjectTasks } from "../../shared/sharing.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, project } from "../db/schema/board.ts";
import { proposal, template, workChange } from "../db/schema/collaboration.ts";
import { priorities } from "@taka/mcp/task-values";
import { userTodoNoticeRead } from "../db/schema/sharing.ts";
import { task, taskState } from "../db/schema/task.ts";
import {
  projectAccessExistsSql,
  proxyAgentActiveSql,
  proxyRowValidSql,
  resolveAgentTaskAccess,
  resolveAssignableProjectAgent,
  resolveTaskAccess,
} from "./access.ts";
import type { Actor } from "./identity.ts";
import { bad, conflict, fields, forbidden, missing, value, type Input } from "./validation.ts";

type Snapshot = {
  id: string;
  version: number;
  agentId: string | null;
  status: string;
  latestKind: string | null;
  paused: boolean;
};

function canTransfer(item: Pick<Snapshot, "status" | "latestKind">) {
  return (
    item.status === "in_progress" || (item.status === "waiting_for_input" && item.latestKind === "reply")
  );
}

export function workDetailQueries(
  db: TaskDatabase,
  actor: Actor,
  item: Snapshot,
  allowHandoffCandidates = true,
  targetBoardId = actor.boardId,
) {
  const candidates =
    allowHandoffCandidates &&
    canTransfer(item) &&
    (actor.userId || actor.agentId === item.agentId);
  return {
    controls: db
      .select({
        kind: workChange.kind,
        sequence: workChange.sequence,
        note: workChange.note,
        fromId: workChange.fromId,
        agentId: workChange.agentId,
        occurredAt: workChange.occurredAt,
      })
      .from(workChange)
      .where(and(eq(workChange.taskId, item.id), lte(workChange.sequence, item.version)))
      .orderBy(asc(workChange.sequence)),
    proposals: db
      .select({
        id: proposal.id,
        reason: proposal.reason,
        steps: proposal.steps,
        targetId: proposal.targetId,
        decision: proposal.decision,
        agentId: proposal.agentId,
        createdAt: proposal.createdAt,
        decidedAt: proposal.decidedAt,
      })
      .from(proposal)
      .where(eq(proposal.taskId, item.id))
      .orderBy(desc(proposal.createdAt)),
    handoffCandidates: candidates
      ? db
          .select({ id: agent.id, name: agent.name })
          .from(agent)
          .where(
            and(
              eq(agent.boardId, targetBoardId),
              ne(agent.id, item.agentId!),
              isNull(agent.disabledAt),
              isNull(agent.sourceAgentId),
            ),
          )
          .orderBy(asc(agent.name))
      : undefined,
  };
}

export async function workDetail(db: TaskDatabase, actor: Actor, item: Snapshot) {
  const queries = workDetailQueries(db, actor, item);
  if (queries.handoffCandidates) {
    const [controls, proposals, handoffCandidates] = await db.batch([
      queries.controls,
      queries.proposals,
      queries.handoffCandidates,
    ]);
    return { controls, proposals, handoffCandidates };
  }
  const [controls, proposals] = await db.batch([queries.controls, queries.proposals]);
  return { controls, proposals, handoffCandidates: [] };
}

function current(boardId: string, id: string, version: unknown) {
  if (typeof version !== "number" || !Number.isSafeInteger(version)) bad();
  return and(
    eq(taskState.boardId, boardId),
    eq(taskState.taskId, id),
    eq(taskState.version, version),
  );
}

export async function changeWork(db: TaskDatabase, actor: Actor, id: string, input: Input) {
  if (!actor.userId) forbidden();
  const { kind, version } = input;
  if (kind !== "pause" && kind !== "restart" && kind !== "handoff") bad();
  fields(input, "version", "kind", ...(kind === "handoff" ? ["targetId", "note"] : []));
  if (typeof version !== "number" || !Number.isSafeInteger(version)) bad();
  const taskAccess = await resolveTaskAccess(db, actor, id);
  if (!taskAccess) conflict();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const shared = taskAccess.boardId !== actor.boardId;
  const rawTargetId = kind === "handoff" ? value(input.targetId, 128) : "";
  const note = kind === "handoff" ? value(input.note, 5000) : "";
  const [state] = await db
    .select()
    .from(taskState)
    .where(current(taskAccess.boardId, id, version));
  if (
    !state?.assigneeId ||
    (kind === "handoff" ? !canTransfer(state) : state.status !== "in_progress") ||
    state.paused !== (kind === "restart")
  )
    conflict();
  let resolvedTarget: Awaited<ReturnType<typeof resolveAssignableProjectAgent>> | undefined;
  if (kind === "handoff") {
    resolvedTarget = await resolveAssignableProjectAgent(
      db,
      taskAccess.boardId,
      taskAccess.projectId,
      rawTargetId,
    );
    if (!resolvedTarget || resolvedTarget.agentId === state.assigneeId) conflict();
  }
  const nextAgentId = kind === "handoff" ? resolvedTarget!.agentId : state.assigneeId;
  const clearStalledRead = db
    .delete(userTodoNoticeRead)
    .where(
      and(
        eq(userTodoNoticeRead.taskId, id),
        eq(userTodoNoticeRead.kind, "stalled"),
        sql`changes() = 1`,
      ),
    );
  if (shared || resolvedTarget?.isProxy) {
    const changeId = randomUUID();
    const insertChange = db
      .insert(workChange)
      .select(
        db
          .select({
            id: sql<string>`${changeId}`.as("id"),
            taskId: taskState.taskId,
            sequence: sql<number>`${state.version + 1}`.as("sequence"),
            kind: sql<typeof kind>`${kind}`.as("kind"),
            fromId: sql<string>`${state.assigneeId}`.as("from_id"),
            agentId: sql<string>`${nextAgentId}`.as("agent_id"),
            note: sql<string>`${note}`.as("note"),
            ownerId: sql<string>`${taskAccess.ownerId}`.as("owner_id"),
            actedByUserId: sql<string | null>`${shared ? actor.userId : null}`.as("acted_by_user_id"),
            occurredAt: sql<Date>`${Date.now()}`.as("occurred_at"),
          })
          .from(taskState)
          .where(
            and(
              current(taskAccess.boardId, id, version),
              shared
                ? and(
                    sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${taskAccess.boardId} AND t.project_id = ${taskAccess.projectId!})`,
                    projectAccessExistsSql(actor.userId, taskAccess.boardId, taskAccess.projectId!, "edit"),
                  )
                : undefined,
              resolvedTarget?.guardSql,
              !shared && resolvedTarget?.isProxy
                ? sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${taskAccess.boardId} AND t.project_id = ${taskAccess.projectId!})`
                : undefined,
            ),
          ),
      )
      .returning({ id: workChange.id });
    const [[inserted]] = await db.batch([insertChange, clearStalledRead]);
    if (!inserted) {
      if (shared) {
        const fresh = await resolveTaskAccess(db, actor, id);
        if (!fresh || !canEditProjectTasks(fresh.role)) forbidden();
      }
      conflict();
    }
  } else {
    const insertChange = db.insert(workChange).values({
      id: randomUUID(),
      taskId: id,
      sequence: state.version + 1,
      ownerId: actor.userId,
      kind,
      fromId: state.assigneeId,
      agentId: nextAgentId,
      note,
      occurredAt: new Date(),
    });
    await db.batch([insertChange, clearStalledRead]);
  }
  return { kind, version: state.version + 1 };
}

export type Draft = { version: number; reason: string } & (
  { steps: { title: string; description: string }[] } | { targetId: string }
);
export async function proposeWork(db: TaskDatabase, actor: Actor, id: string, draft: Draft) {
  if (!actor.agentId) forbidden();
  const reason = value(draft.reason, 5000);
  const steps =
    "steps" in draft
      ? draft.steps.map((step) => ({
          id: randomUUID(),
          title: value(step.title, 160),
          description: value(step.description, 2000),
        }))
      : [];
  if ("steps" in draft && (steps.length < 2 || steps.length > 10)) bad();
  const rawTarget = "targetId" in draft ? value(draft.targetId, 128) : null;
  let targetBoardId = actor.boardId;
  let effectiveAgentId = actor.agentId;
  let targetProjectId: string | null = null;
  let proxyGuard: ReturnType<typeof proxyAgentActiveSql> | undefined;

  const [ownState] = await db
    .select({ taskId: taskState.taskId, projectId: task.projectId })
    .from(taskState)
    .innerJoin(task, eq(task.id, taskState.taskId))
    .where(and(eq(taskState.boardId, actor.boardId), eq(taskState.taskId, id)))
    .limit(1);
  if (ownState) {
    targetProjectId = ownState.projectId;
  } else {
    const sharedAccess = await resolveAgentTaskAccess(db, actor, id);
    if (!sharedAccess) conflict();
    if (!canEditProjectTasks(sharedAccess.role)) forbidden();
    targetBoardId = sharedAccess.boardId;
    effectiveAgentId = sharedAccess.effectiveAgentId;
    targetProjectId = sharedAccess.projectId;
    proxyGuard = proxyAgentActiveSql(
      effectiveAgentId,
      targetBoardId,
      sharedAccess.projectId!,
      sharedAccess.memberUserId,
      actor.agentId,
      "edit",
    );
  }

  let target = rawTarget;
  let targetGuard: ReturnType<typeof proxyAgentActiveSql> | undefined;
  if (rawTarget) {
    const resolvedTarget = await resolveAssignableProjectAgent(
      db,
      targetBoardId,
      targetProjectId,
      rawTarget,
    );
    if (!resolvedTarget || resolvedTarget.agentId === effectiveAgentId) conflict();
    target = resolvedTarget.agentId;
    if (resolvedTarget.isProxy) targetGuard = resolvedTarget.guardSql;
  }

  const proposalId = randomUUID();
  const [saved] = await db
    .insert(proposal)
    .select(
      db
        .select({
          id: sql<string>`${proposalId}`.as("id"),
          taskId: taskState.taskId,
          agentId: sql<string>`${effectiveAgentId}`.as("agent_id"),
          reason: sql<string>`${reason}`.as("reason"),
          targetId: sql`${target}`.as("target_id"),
          steps: sql`${JSON.stringify(steps)}`.as("steps"),
          createdAt: sql`${Date.now()}`.as("created_at"),
          decision: sql`NULL`.as("decision"),
          decidedBy: sql`NULL`.as("decided_by"),
          decidedByUserId: sql`NULL`.as("decided_by_user_id"),
          decidedAt: sql`NULL`.as("decided_at"),
        })
        .from(taskState)
        .where(
          and(
            current(targetBoardId, id, draft.version),
            eq(taskState.assigneeId, effectiveAgentId),
            proxyGuard
              ? sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${targetBoardId} AND t.project_id = ${targetProjectId!})`
              : undefined,
            proxyGuard,
            targetGuard,
          ),
        ),
    )
    .returning({ id: proposal.id });
  if (!saved) {
    if (proxyGuard) {
      const fresh = await resolveAgentTaskAccess(db, actor, id);
      if (!fresh || !canEditProjectTasks(fresh.role)) forbidden();
    }
    conflict();
  }
  return { id: saved.id, status: "pending" };
}

export async function decideWork(
  db: TaskDatabase,
  actor: Actor,
  id: string,
  proposalId: string,
  input: Input,
) {
  if (!actor.userId) forbidden();
  fields(input, "version", "decision");
  const { decision } = input;
  if (decision !== "approve" && decision !== "reject") bad();
  const taskAccess = await resolveTaskAccess(db, actor, id);
  if (!taskAccess) conflict();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const shared = taskAccess.boardId !== actor.boardId;
  const scope = and(eq(proposal.taskId, id), eq(proposal.id, proposalId));
  const projection = { id: proposal.id, decision: proposal.decision };
  const updateProposal = db
    .update(proposal)
    .set({
      decision,
      decidedAt: new Date(),
      decidedBy: taskAccess.ownerId,
      decidedByUserId: shared ? actor.userId : null,
    })
    .where(
      and(
        scope,
        isNull(proposal.decision),
        exists(
          db
            .select()
            .from(taskState)
            .where(current(taskAccess.boardId, id, input.version)),
        ),
        shared
          ? and(
              sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${id} AND t.board_id = ${taskAccess.boardId} AND t.project_id = ${taskAccess.projectId!})`,
              projectAccessExistsSql(actor.userId, taskAccess.boardId, taskAccess.projectId!, "edit"),
            )
          : undefined,
        decision === "approve"
          ? sql`(${proposal.targetId} IS NULL OR EXISTS (
              SELECT 1 FROM agent a
              JOIN task t ON t.id = ${proposal.taskId} AND t.board_id = ${taskAccess.boardId}
              WHERE a.id = ${proposal.targetId}
                AND a.board_id = ${taskAccess.boardId}
                AND a.disabled_at IS NULL
                AND ${proxyRowValidSql("a", sql`t.board_id`, sql`t.project_id`)}
            ))`
          : undefined,
      ),
    )
    .returning(projection);
  const clearStalledRead = db
    .delete(userTodoNoticeRead)
    .where(
      and(
        eq(userTodoNoticeRead.taskId, id),
        eq(userTodoNoticeRead.kind, "stalled"),
        sql`changes() = 1`,
      ),
    );
  const [[result]] = await db.batch([updateProposal, clearStalledRead]);
  if (result) return result;
  if (shared) {
    const fresh = await resolveTaskAccess(db, actor, id);
    if (!fresh || !canEditProjectTasks(fresh.role)) forbidden();
  }
  const [prior] = await db
    .select(projection)
    .from(proposal)
    .innerJoin(taskState, eq(taskState.taskId, proposal.taskId))
    .where(and(scope, eq(taskState.boardId, taskAccess.boardId)));
  if (!prior || prior.decision !== decision) conflict();
  return prior;
}

export async function templates(db: TaskDatabase, actor: Actor, input?: Input, removeId?: string) {
  if (!actor.userId) forbidden();
  const scoped = eq(template.boardId, actor.boardId);
  if (removeId) {
    const [saved] = await db
      .delete(template)
      .where(and(scoped, eq(template.id, removeId)))
      .returning({ id: template.id });
    if (!saved) missing();
  } else if (input) {
    fields(input, "name", "quick", "title", "description", "priority", "projectId");
    const { quick, priority } = input;
    if (typeof quick !== "boolean" || !priorities.some((p) => p === priority)) bad();
    const projectId = input.projectId ? value(input.projectId, 128) : null;
    if (
      projectId &&
      !(
        await db
          .select()
          .from(project)
          .where(
            and(
              eq(project.boardId, actor.boardId),
              eq(project.id, projectId),
              isNull(project.archivedAt),
            ),
          )
      ).length
    )
      missing();
    await db
      .insert(template)
      .values({
        id: randomUUID(),
        boardId: actor.boardId,
        name: value(input.name, 60),
        quick,
        title: quick ? "" : value(input.title, 160),
        description: value(input.description, 10000, !quick),
        priority: String(priority),
        projectId,
      });
  }
  return { templates: await db.select().from(template).where(scoped).orderBy(asc(template.name)) };
}
