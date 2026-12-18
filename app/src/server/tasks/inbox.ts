import { and, eq, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { taskState } from "../db/schema/task.ts";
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
