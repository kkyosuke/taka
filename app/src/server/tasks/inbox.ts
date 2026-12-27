import { and, count, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { priorities } from "@taka/mcp/task-values";
import { canEditProjectTasks } from "../../shared/sharing.ts";
import { instructionVersion } from "./instructions.ts";
import { isPatrol } from "./filters.ts";
import { priorityOrder, readyCandidate, type TaskDatabase } from "../db/queries.ts";
import { task, taskCandidate, taskState } from "../db/schema/task.ts";
import { agent } from "../db/schema/board.ts";
import { HOUR } from "../schedules/clock.ts";
import {
  hydrateAgentSharedProjects,
  listAgentSharedProjectsQuery,
  sharedAgentProjectExistsSql,
  type AgentSharedProjectAccess,
} from "./access.ts";
import { pendingProposal, stalledWork } from "./activity.ts";
import { forbidden } from "./validation.ts";
import type { Actor } from "./identity.ts";

// Only the authenticated assignee's latest, still-unacknowledged human reply.
export function ownPendingReply(actor: Actor) {
  return actor.agentId
    ? and(
        eq(taskState.boardId, actor.boardId),
        eq(taskState.assigneeId, actor.agentId),
        eq(taskState.status, "waiting_for_input"),
        eq(taskState.latestKind, "reply"),
      )
    : sql`0`;
}

type EditableSharedScope = {
  ownerUserId: string;
  projects: AgentSharedProjectAccess[];
};

function hydrateEditableSharedScopes(
  rows: Awaited<ReturnType<typeof listAgentSharedProjectsQuery>>,
  sourceAgentId: string,
): EditableSharedScope | null {
  const hydrated = hydrateAgentSharedProjects(rows, sourceAgentId);
  if (!hydrated) return null;
  const projects = hydrated.projects.filter((p) => canEditProjectTasks(p.role));
  return projects.length ? { ownerUserId: hydrated.ownerUserId, projects } : null;
}

export async function hasPendingReplies(db: TaskDatabase, actor: Actor) {
  if (!actor.agentId) return false;
  const [[ownReply], sharedRows] = await db.batch([
    db
      .select({ present: sql<number>`1` })
      .from(taskState)
      .where(ownPendingReply(actor))
      .limit(1),
    listAgentSharedProjectsQuery(db, actor),
  ]);
  if (ownReply !== undefined) return true;
  const shared = hydrateEditableSharedScopes(sharedRows, actor.agentId);
  if (!shared) return false;
  const sharedBoardIds = [...new Set(shared.projects.map((p) => p.boardId))];
  const sharedProjectIds = shared.projects.map((p) => p.projectId);
  const [reply] = await db
    .select({ present: sql<number>`1` })
    .from(taskState)
    .innerJoin(task, eq(task.id, taskState.taskId))
    .where(
      and(
        sql`${task.boardId} IN (SELECT value FROM json_each(${JSON.stringify(sharedBoardIds)}))`,
        sql`${task.projectId} IN (SELECT value FROM json_each(${JSON.stringify(sharedProjectIds)}))`,
        eq(taskState.boardId, task.boardId),
        eq(taskState.status, "waiting_for_input"),
        eq(taskState.latestKind, "reply"),
        sharedAgentProjectExistsSql(
          shared.ownerUserId,
          actor.agentId,
          task.boardId,
          task.projectId,
          sql`${taskState.assigneeId}`,
        ),
      ),
    )
    .limit(1);
  return reply !== undefined;
}

// The order is also the priority of a patrol. Each task has exactly one reason.
const actions = [
  "pending_reply",
  "handoff",
  "restarted",
  "stalled",
  "scheduled_overdue",
  "assigned_overdue",
  "assigned_ready",
] as const;
type Bucket = typeof actions[number] | "in_progress" | "paused";

function inboxQueries(
  db: TaskDatabase,
  actor: Actor,
  now: Date,
  shared?: EditableSharedScope | null,
) {
  const { agentId, boardId } = actor;
  if (!agentId) forbidden();
  const reservation = and(eq(task.boardId, boardId), eq(task.assignedAgentId, agentId));
  const cutoff = now.getTime() - HOUR;
  const assignedAt = sql`max(coalesce(${task.assignedAt}, ${task.createdAt}), coalesce(${task.stepStartAt}, 0), coalesce(${task.startAt}, 0))`;
  // A run may have been generated days before its slot. Only the slot counts.
  const reason = sql<Bucket>`CASE
    WHEN ${taskState.status} = 'waiting_for_input' THEN 'pending_reply'
    WHEN ${taskState.paused} THEN 'paused'
    WHEN ${taskState.status} = 'in_progress' AND ${taskState.controlKind} = 'handoff' AND NOT ${pendingProposal} THEN 'handoff'
    WHEN ${taskState.status} = 'in_progress' AND ${taskState.controlKind} = 'restart' AND NOT ${pendingProposal} THEN 'restarted'
    WHEN ${stalledWork(now)} THEN 'stalled'
    WHEN ${taskState.status} = 'in_progress' THEN 'in_progress'
    WHEN ${task.scheduledAt} <= ${cutoff} THEN 'scheduled_overdue'
    WHEN ${task.scheduledAt} IS NULL AND ${assignedAt} <= ${cutoff} THEN 'assigned_overdue'
    ELSE 'assigned_ready' END`;
  const since = sql<Date>`CASE
    WHEN ${taskState.status} = 'waiting_for_input' THEN ${taskState.updatedAt}
    WHEN ${taskState.status} = 'in_progress' AND ${taskState.controlKind} IN ('handoff', 'restart') AND NOT ${pendingProposal} THEN ${taskState.updatedAt}
    WHEN ${taskState.status} = 'in_progress' THEN ${taskState.stallAt}
    ELSE coalesce(${task.scheduledAt}, ${assignedAt}) END`.mapWith(task.createdAt);

  const ownMatch = and(
    eq(task.boardId, boardId),
    or(
      ownPendingReply(actor),
      and(eq(taskState.assigneeId, agentId), eq(taskState.status, "in_progress")),
      readyCandidate(now, reservation),
    ),
  );
  const sharedBoardIds = shared?.projects.length
    ? [...new Set(shared.projects.map((p) => p.boardId))]
    : [];
  const sharedProjectIds = shared?.projects.length
    ? shared.projects.map((p) => p.projectId)
    : [];
  const sharedMatch = shared?.projects.length
    ? and(
        sql`${task.boardId} IN (SELECT value FROM json_each(${JSON.stringify(sharedBoardIds)}))`,
        sql`${task.projectId} IN (SELECT value FROM json_each(${JSON.stringify(sharedProjectIds)}))`,
        or(
          and(
            eq(taskState.boardId, task.boardId),
            eq(taskState.status, "waiting_for_input"),
            eq(taskState.latestKind, "reply"),
            sharedAgentProjectExistsSql(
              shared.ownerUserId,
              agentId,
              task.boardId,
              task.projectId,
              sql`${taskState.assigneeId}`,
            ),
          ),
          and(
            eq(taskState.status, "in_progress"),
            sharedAgentProjectExistsSql(
              shared.ownerUserId,
              agentId,
              task.boardId,
              task.projectId,
              sql`${taskState.assigneeId}`,
            ),
          ),
          and(
            readyCandidate(
              now,
              and(
                sql`${task.boardId} IN (SELECT value FROM json_each(${JSON.stringify(sharedBoardIds)}))`,
                sql`${task.projectId} IN (SELECT value FROM json_each(${JSON.stringify(sharedProjectIds)}))`,
                isNotNull(task.assignedAgentId),
              ),
            ),
            sharedAgentProjectExistsSql(
              shared.ownerUserId,
              agentId,
              task.boardId,
              task.projectId,
              task.assignedAgentId,
            ),
          ),
        ),
      )
    : undefined;
  const boardScope = shared?.projects.length
    ? and(
        sql`${task.boardId} IN (SELECT value FROM json_each(${JSON.stringify(sharedBoardIds)}))`,
        sql`${task.projectId} IN (SELECT value FROM json_each(${JSON.stringify(sharedProjectIds)}))`,
      )
    : eq(task.boardId, boardId);

  const work = db.select({
    id: task.id, title: task.title, priority: task.priority, version: taskState.version,
    scheduleId: task.scheduleId, scheduledAt: task.scheduledAt, stepStartAt: task.stepStartAt, startAt: task.startAt,
    reason: reason.as("reason"), since: since.as("since"), rank: priorityOrder.as("priority_rank"),
  }).from(task)
    .innerJoin(taskState, eq(taskState.taskId, task.id))
    .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
    .where(and(
      boardScope,
      isNull(task.cancelledAt),
      isNull(task.ownerCompletedAt),
      sql`NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${task.id} AND e.kind = 'complete')`,
      sharedMatch ?? ownMatch,
    )).as("work");
  const counts = db.select({ reason: work.reason, n: count() }).from(work).groupBy(({ reason }) => reason);
  return { work, counts };
}

function mergeGroupCounts(
  own: readonly { reason: Bucket; n: number }[],
  shared: readonly { reason: Bucket; n: number }[],
): { reason: Bucket; n: number }[] {
  const totals = new Map<Bucket, number>();
  for (const g of own) totals.set(g.reason, (totals.get(g.reason) ?? 0) + g.n);
  for (const g of shared) totals.set(g.reason, (totals.get(g.reason) ?? 0) + g.n);
  return [...totals.entries()].map(([reason, n]) => ({ reason, n }));
}

const actionRank = new Map<string, number>(actions.map((action, index) => [action, index]));
const priorityRank = new Map<string, number>(priorities.map((priority, index) => [priority, index]));

function sinceSortKey(value: Date | number | null | undefined): number {
  if (value == null) return Number.NEGATIVE_INFINITY;
  return value instanceof Date ? value.getTime() : Number(value);
}

function compareActionRows(
  a: { reason: Bucket; priority: string; since: Date | null; id: string },
  b: { reason: Bucket; priority: string; since: Date | null; id: string },
) {
  return (
    (actionRank.get(a.reason) ?? actions.length) - (actionRank.get(b.reason) ?? actions.length) ||
    (priorityRank.get(a.priority) ?? priorities.length) - (priorityRank.get(b.priority) ?? priorities.length) ||
    sinceSortKey(a.since) - sinceSortKey(b.since) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function summarize(groups: { reason: Bucket; n: number }[], version = 0) {
  const n: Partial<Record<Bucket, number>> = {};
  for (const group of groups) n[group.reason] = group.n;
  // Preserve the original totals. The new overdue counts are subsets.
  const ready = (n.assigned_ready ?? 0) + (n.assigned_overdue ?? 0) + (n.scheduled_overdue ?? 0);
  const running = (n.in_progress ?? 0) + (n.stalled ?? 0) + (n.handoff ?? 0) + (n.restarted ?? 0);
  return {
    ...(version > 0 && { instructions_version: version }),
    has_pending_replies: !!n.pending_reply,
    has_pending_actions: !!(n.pending_reply || n.handoff || n.restarted || n.stalled || ready),
    ...(n.pending_reply && { pending_replies: n.pending_reply }),
    ...(n.handoff && { handoffs: n.handoff }),
    ...(n.restarted && { restarted_tasks: n.restarted }),
    ...(n.stalled && { stalled_tasks: n.stalled }),
    ...(n.scheduled_overdue && { scheduled_overdue: n.scheduled_overdue }),
    ...(n.assigned_overdue && { assigned_overdue: n.assigned_overdue }),
    ...(ready && { assigned_ready: ready }),
    ...(running && { in_progress: running }),
    ...(n.paused && { paused: n.paused }),
  };
}

// Routine tool results carry counts only, never titles, IDs or message text.
export async function agentInbox(db: TaskDatabase, actor: Actor, now = new Date()) {
  if (!actor.agentId) return summarize([]);
  const [groups, [rules], sharedRows] = await db.batch([
    inboxQueries(db, actor, now).counts,
    instructionVersion(db, actor.boardId),
    listAgentSharedProjectsQuery(db, actor),
  ]);
  const shared = hydrateEditableSharedScopes(sharedRows, actor.agentId);
  if (!shared) return summarize(groups, rules.version);
  // Shared boards are strictly disjoint from actor.boardId (targetBoard.ownerId !== ownerBoard.ownerId),
  // so query only shared projects via task_project_idx and merge with own-board counts.
  const sharedGroups = await inboxQueries(db, actor, now, shared).counts;
  return summarize(mergeGroupCounts(groups, sharedGroups), rules.version);
}

export async function getPendingActions(
  db: TaskDatabase, actor: Actor, { limit, offset }: { limit: number; offset: number }, now = new Date(),
) {
  const buildPage = (
    shared?: EditableSharedScope | null,
    pageLimit = limit + 1,
    pageOffset = offset,
  ) => {
    const { work, counts } = inboxQueries(db, actor, now, shared);
    const order = sql`CASE ${work.reason} ${sql.join(
      actions.map((action, index) => sql`WHEN ${action} THEN ${index}`), sql` `,
    )} END`.inlineParams();
    const actionFilter = sql`${work.reason} IN (${sql.join(
      actions.map((action) => sql`${action}`), sql`, `,
    )})`.inlineParams();
    const rows = db.select({
      id: work.id, title: work.title, priority: work.priority, version: work.version,
      reason: work.reason, since: work.since, scheduleId: work.scheduleId,
      scheduledAt: work.scheduledAt, stepStartAt: work.stepStartAt, startAt: work.startAt,
    }).from(work).where(actionFilter)
      .orderBy(order, sql`${work.rank}`, sql`${work.since}`, work.id).limit(pageLimit).offset(pageOffset);
    return { counts, rows };
  };
  // One atomic batch for solo boards (preserving index query order); query shared projects only when joined.
  const own = buildPage();
  const [groups, [rules], rows, sharedRows] = await db.batch([
    own.counts,
    instructionVersion(db, actor.boardId),
    own.rows,
    listAgentSharedProjectsQuery(db, actor),
  ]);
  const shared = hydrateEditableSharedScopes(sharedRows, actor.agentId!);
  if (!shared) {
    return {
      actions: rows.slice(0, limit),
      nextOffset: rows.length > limit ? offset + limit : null,
      agent_inbox: summarize(groups, rules.version),
    };
  }
  const sharedPage = buildPage(shared, offset + limit + 1, 0);
  let ownRows = rows;
  let sharedGroups: { reason: Bucket; n: number }[];
  let sharedActionRows: typeof rows;
  if (offset === 0) {
    [sharedGroups, sharedActionRows] = await db.batch([
      sharedPage.counts,
      sharedPage.rows,
    ]);
  } else {
    const ownTop = buildPage(undefined, offset + limit + 1, 0);
    [sharedGroups, ownRows, sharedActionRows] = await db.batch([
      sharedPage.counts,
      ownTop.rows,
      sharedPage.rows,
    ]);
  }
  const merged = [...ownRows, ...sharedActionRows].sort(compareActionRows);
  const sliced = merged.slice(offset, offset + limit + 1);
  return {
    actions: sliced.slice(0, limit),
    nextOffset: sliced.length > limit ? offset + limit : null,
    agent_inbox: summarize(mergeGroupCounts(groups, sharedGroups), rules.version),
  };
}

export async function recordPatrol(db: TaskDatabase, actor: Actor, params: URLSearchParams | "get_pending_actions") {
  if (!actor.agentId || (params !== "get_pending_actions" && !isPatrol(params))) return;
  await db.update(agent).set({ lastPatrolAt: new Date() }).where(and(
    eq(agent.boardId, actor.boardId), eq(agent.id, actor.agentId),
  ));
}
