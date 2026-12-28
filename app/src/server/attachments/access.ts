import { and, eq, sql } from "drizzle-orm";
import { taskAttachment as files, taskDocument as documents } from "../db/schema/attachment.ts";
import type { Actor } from "../tasks/identity.ts";
import { forbidden } from "../tasks/validation.ts";

// Recheck assignment inside each file operation so handoffs take effect even
// between the task lookup and the read/insert. The HTTP route remains owner-only.
export function access(actor: Actor, taskId: string, version?: number) {
  if (actor.userId) return undefined;
  if (!actor.agentId) forbidden();
  return sql`EXISTS (SELECT 1 FROM task_state s WHERE s.task_id=${taskId} AND s.board_id=${actor.boardId}
    AND s.assignee_id=${actor.agentId} AND s.status IN ('in_progress','waiting_for_input') AND s.paused=0
    ${version === undefined ? sql`` : sql`AND s.version=${version} AND s.status='in_progress'`})`;
}
export function attachmentScope(actor: Actor, taskId: string) {
  return and(eq(files.boardId, actor.boardId), eq(files.taskId, taskId),
    actor.agentId ? eq(files.shared, true) : undefined, access(actor, taskId));
}
export function documentScope(actor: Actor, taskId: string) {
  return and(eq(documents.boardId, actor.boardId), eq(documents.taskId, taskId),
    actor.agentId ? eq(documents.shared, true) : undefined, access(actor, taskId));
}
