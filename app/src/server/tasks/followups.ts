import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { canEditProjectTasks } from "../../shared/sharing.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { agent } from "../db/schema/board.ts";
import { followupProposal as proposal } from "../db/schema/followup.ts";
import { task, taskState } from "../db/schema/task.ts";
import {
  projectAccessExistsSql,
  proxyAgentActiveSql,
  resolveAgentTaskAccess,
  resolveTaskAccess,
} from "./access.ts";
import type { Actor } from "./identity.ts";
import { bad, conflict, fields, forbidden, missing, value, type Input } from "./validation.ts";

export async function proposeFollowup(db: TaskDatabase, actor: Actor, sourceId: string, input: Input) {
  if (!actor.agentId) forbidden();
  fields(input, "title", "description", "reason");
  const title = value(input.title, 160);
  const description = value(input.description, 10000);
  const reason = value(input.reason, 5000);
  let targetBoardId = actor.boardId;
  let effectiveAgentId = actor.agentId;
  let sharedProjectId: string | undefined;
  let proxyGuard: ReturnType<typeof proxyAgentActiveSql> | undefined;
  let [source] = await db.select({ agentId: taskState.assigneeId, status: taskState.status })
    .from(taskState).where(and(eq(taskState.taskId, sourceId), eq(taskState.boardId, actor.boardId)));
  if (!source) {
    const sharedAccess = await resolveAgentTaskAccess(db, actor, sourceId);
    if (!sharedAccess) missing();
    if (!canEditProjectTasks(sharedAccess.role)) forbidden();
    targetBoardId = sharedAccess.boardId;
    effectiveAgentId = sharedAccess.effectiveAgentId;
    sharedProjectId = sharedAccess.projectId!;
    proxyGuard = proxyAgentActiveSql(
      effectiveAgentId,
      targetBoardId,
      sharedProjectId,
      sharedAccess.memberUserId,
      actor.agentId,
      "edit",
    );
    [source] = await db.select({ agentId: taskState.assigneeId, status: taskState.status })
      .from(taskState).where(and(eq(taskState.taskId, sourceId), eq(taskState.boardId, targetBoardId)));
  }
  if (!source) missing();
  if (source.agentId !== effectiveAgentId) forbidden();
  if (!["in_progress", "waiting_for_input"].includes(source.status)) conflict();
  if (proxyGuard) {
    const proposalId = randomUUID();
    const [created] = await db
      .insert(proposal)
      .select(
        db
          .select({
            id: sql<string>`${proposalId}`.as("id"),
            boardId: taskState.boardId,
            sourceId: taskState.taskId,
            agentId: sql<string>`${effectiveAgentId}`.as("agent_id"),
            title: sql<string>`${title}`.as("title"),
            description: sql<string>`${description}`.as("description"),
            reason: sql<string>`${reason}`.as("reason"),
            createdAt: sql<Date>`${Date.now()}`.as("created_at"),
            decision: sql<null>`NULL`.as("decision"),
            decidedBy: sql<null>`NULL`.as("decided_by"),
            decidedByUserId: sql<null>`NULL`.as("decided_by_user_id"),
            decidedAt: sql<null>`NULL`.as("decided_at"),
            createdTaskId: sql<null>`NULL`.as("created_task_id"),
          })
          .from(taskState)
          .where(
            and(
              eq(taskState.taskId, sourceId),
              eq(taskState.boardId, targetBoardId),
              eq(taskState.assigneeId, effectiveAgentId),
              inArray(taskState.status, ["in_progress", "waiting_for_input"]),
              sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${sourceId} AND t.board_id = ${targetBoardId} AND t.project_id = ${sharedProjectId!})`,
              proxyGuard,
            ),
          ),
      )
      .returning({ id: proposal.id, sourceId: proposal.sourceId });
    if (!created) {
      const fresh = await resolveAgentTaskAccess(db, actor, sourceId);
      if (!fresh || !canEditProjectTasks(fresh.role)) forbidden();
      const [activeProxy] = await db
        .select({ id: agent.id })
        .from(agent)
        .where(and(eq(agent.id, effectiveAgentId), eq(agent.boardId, targetBoardId), proxyGuard))
        .limit(1);
      if (!activeProxy) forbidden();
      conflict();
    }
    return { ...created, status: "pending" };
  }
  const [created] = await db.insert(proposal).values({
    id: randomUUID(), sourceId, boardId: targetBoardId, agentId: effectiveAgentId,
    title, description, reason, createdAt: new Date(),
  }).returning({ id: proposal.id, sourceId: proposal.sourceId });
  return { ...created, status: "pending" };
}

export async function decideFollowup(db: TaskDatabase, actor: Actor, sourceId: string, proposalId: string, input: Input) {
  if (!actor.userId) forbidden();
  fields(input, "decision");
  const { decision } = input;
  if (decision !== "approve" && decision !== "reject") bad();
  const taskAccess = await resolveTaskAccess(db, actor, sourceId);
  if (!taskAccess) missing();
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  const shared = taskAccess.boardId !== actor.boardId;
  const scope = and(
    eq(proposal.boardId, taskAccess.boardId),
    eq(proposal.sourceId, sourceId),
    eq(proposal.id, proposalId),
  );
  const result = { id: proposal.id, decision: proposal.decision, createdTaskId: proposal.createdTaskId };
  const createdTaskId = decision === "approve" ? randomUUID() : null;
  const updateProposal = db.update(proposal).set({
    decision,
    decidedBy: taskAccess.ownerId,
    decidedByUserId: shared ? actor.userId : null,
    decidedAt: new Date(),
    createdTaskId,
  }).where(and(
    scope,
    isNull(proposal.decision),
    shared
      ? and(
          sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${sourceId} AND t.board_id = ${taskAccess.boardId} AND t.project_id = ${taskAccess.projectId!})`,
          projectAccessExistsSql(actor.userId, taskAccess.boardId, taskAccess.projectId!, "edit"),
        )
      : undefined,
  )).returning(result);
  let decided: { id: string; decision: string | null; createdTaskId: string | null } | undefined;
  if (createdTaskId) {
    const patchCreatedTask = db
      .update(task)
      .set({
        projectId: sql`(SELECT CASE WHEN EXISTS (SELECT 1 FROM project p WHERE p.id = s.project_id AND p.board_id = s.board_id AND p.archived_at IS NULL) THEN s.project_id END FROM task s WHERE s.id = ${sourceId} AND s.board_id = ${taskAccess.boardId})`,
        requestedByUserId: shared ? actor.userId : null,
      })
      .where(and(eq(task.id, createdTaskId), eq(task.boardId, taskAccess.boardId), sql`changes() = 1`));
    const [[updated]] = await db.batch([updateProposal, patchCreatedTask]);
    decided = updated;
  } else {
    [decided] = await updateProposal;
  }
  if (decided) return decided;
  if (shared) {
    const fresh = await resolveTaskAccess(db, actor, sourceId);
    if (!fresh) missing();
    if (!canEditProjectTasks(fresh.role)) forbidden();
  }
  const [existing] = await db.select(result).from(proposal).where(scope);
  if (!existing) missing();
  if (existing.decision !== decision) conflict();
  return existing;
}

export function followupDetailQueries(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  projectId?: string,
) {
  if (!actor.userId) forbidden();
  return {
    entries: db.select({
      id: proposal.id, title: proposal.title, description: proposal.description, reason: proposal.reason,
      agentId: proposal.agentId, agentName: agent.name, decision: proposal.decision, decidedAt: proposal.decidedAt,
      createdTaskId: proposal.createdTaskId, agentDisabledAt: agent.disabledAt,
    }).from(proposal).innerJoin(agent, eq(agent.id, proposal.agentId))
      .where(and(eq(proposal.boardId, actor.boardId), eq(proposal.sourceId, taskId)))
      .orderBy(desc(proposal.createdAt), desc(proposal.id)),
    origin: db.select({ id: task.id, title: task.title }).from(proposal)
      .innerJoin(
        task,
        and(
          eq(task.id, proposal.sourceId),
          eq(task.boardId, proposal.boardId),
          projectId ? eq(task.projectId, projectId) : undefined,
        ),
      )
      .where(and(eq(proposal.boardId, actor.boardId), eq(proposal.createdTaskId, taskId))),
  };
}

type FollowupEntryRow = Awaited<ReturnType<typeof followupDetailQueries>["entries"]>[number];
type FollowupOriginRow = Awaited<ReturnType<typeof followupDetailQueries>["origin"]>[number];

export function formatFollowupDetail(
  entries: FollowupEntryRow[],
  origin: FollowupOriginRow | undefined,
  sourceStatus: string,
  canDecide = true,
  sourceAssigneeId?: string | null,
) {
  return {
    followupProposals: entries.map(({ agentDisabledAt, agentId, ...entry }) => ({
      ...entry,
      canApprove:
        canDecide &&
        !entry.decision &&
        !agentDisabledAt &&
        sourceStatus !== "cancelled" &&
        (sourceAssigneeId === undefined || sourceAssigneeId === agentId),
    })),
    followupSource: origin ?? null,
  };
}

export async function followupDetail(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  sourceStatus: string,
  sourceAssigneeId?: string | null,
) {
  const queries = followupDetailQueries(db, actor, taskId);
  const [entries, [origin]] = await db.batch([queries.entries, queries.origin]);
  return formatFollowupDetail(entries, origin, sourceStatus, true, sourceAssigneeId);
}
