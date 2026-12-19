import { and, eq, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { task, taskCandidate, taskState } from "../db/schema/task.ts";
import { agent } from "../db/schema/board.ts";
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

export async function hasPendingReplies(db: TaskDatabase, actor: Actor) {
  if (!actor.agentId) return false;
  const [reply] = await db
    .select({ present: sql<number>`1` })
    .from(taskState)
    .where(ownPendingReply(actor))
    .limit(1);
  return reply !== undefined;
}

// Counts only. No task titles, replies or other agents' activity in the signal.
export async function agentInbox(db: TaskDatabase, actor: Actor) {
  const { agentId, boardId } = actor;
  if (!agentId) return {has_pending_replies:false};
  const [counts] = await db.select({
    pending_replies: sql<number>`count(*) filter (where ${ownPendingReply(actor)})`,
    assigned_ready: sql<number>`count(*) filter (where ${taskCandidate.taskId} is not null
      and ${task.assignedAgentId} = ${agentId}
      and (${task.scheduledAt} is null or ${task.scheduledAt} <= ${Date.now()})
      and not exists (select 1 from task_blocker where task_id=${task.id}))`,
    in_progress: sql<number>`count(*) filter (where ${taskState.status}='in_progress'
      and ${taskState.assigneeId}=${agentId} and not ${taskState.paused})`,
    paused: sql<number>`count(*) filter (where ${taskState.status}='in_progress'
      and ${taskState.assigneeId}=${agentId} and ${taskState.paused})`,
  }).from(task).innerJoin(taskState,eq(taskState.taskId,task.id))
    .leftJoin(taskCandidate,eq(taskCandidate.taskId,task.id))
    .where(and(eq(task.boardId,boardId),sql`(${taskState.assigneeId}=${agentId} or ${task.assignedAgentId}=${agentId})`));
  return {has_pending_replies: counts.pending_replies > 0,
    ...Object.fromEntries(Object.entries(counts).filter(([,count])=>count>0))};
}

export async function recordPatrol(db:TaskDatabase, actor:Actor, params:URLSearchParams) {
  if (!actor.agentId || !["assigned_only","awaiting_agent_only","mine_only"].some(k => params.get(k) === "true")) return;
  await db.update(agent).set({lastPatrolAt:new Date()}).where(and(
    eq(agent.boardId,actor.boardId),eq(agent.id,actor.agentId),
  ));
}
