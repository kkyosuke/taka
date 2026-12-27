import { and, asc, eq, isNotNull, isNull, lte, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { priorities } from "@taka/mcp/task-values";
import type { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import { agent, board } from "./schema/board.ts";
import { userRestriction } from "./schema/operations.ts";
import { task, taskCandidate, taskEvent, taskState } from "./schema/task.ts";

export type TaskDatabase = Pick<
  SqliteRemoteDatabase,
  "select" | "update" | "insert" | "delete" | "batch"
>;

// Keeps D1 bind-parameter counts O(1) regardless of dynamic ID list length.
export function inJsonArray(col: SQLWrapper, values: readonly string[]): SQL {
  if (!values.length) return sql`1 = 0`;
  return sql`${col} IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;
}

export function activeAgentsOnBoard(boardId: string) {
  return and(eq(agent.boardId, boardId), isNull(agent.disabledAt), isNull(agent.sourceAgentId));
}

export function activeAgentOnBoard(boardId: string, id: string) {
  return and(activeAgentsOnBoard(boardId), eq(agent.id, id));
}

// Only accept identities resolved on the server from a session or an MCP credential.
export function unansweredQuestions(db: TaskDatabase, ownerId: string) {
  return db
    .select({
      questionId: taskEvent.id,
      taskId: task.id,
      title: task.title,
      agentId: taskState.assigneeId,
      question: taskEvent.body,
      askedAt: taskEvent.occurredAt,
      version: taskState.version,
    })
    .from(board)
    .innerJoin(taskState, eq(taskState.boardId, board.id))
    .innerJoin(task, eq(task.id, taskState.taskId))
    .innerJoin(taskEvent, eq(taskEvent.id, taskState.latestEventId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        eq(board.ownerId, ownerId),
        isNull(userRestriction.userId),
        eq(taskState.latestKind, "question"),
        eq(taskState.status, "waiting_for_input"),
      ),
    )
    .orderBy(asc(taskEvent.occurredAt), asc(taskEvent.id));
}

// Only static enum values go into this expression. Keep the D1 bind budget for filters.
export const priorityOrder = sql`CASE ${task.priority} ${sql.join(
  priorities.map((priority, index) => sql`WHEN ${priority} THEN ${index}`),
  sql` `,
)} ELSE ${priorities.length} END`.inlineParams();

export function unblockedTaskSql(blockerScope: SQL): SQL {
  return sql`(${task.dependencyIds} = '[]' AND ${task.scheduleId} IS NULL OR NOT EXISTS (SELECT 1 FROM task_blocker b LEFT JOIN task pt ON pt.id = b.prerequisite WHERE ${blockerScope} AND pt.owner_completed_at IS NULL))`;
}

// The caller joins task_candidate and scopes the board and assignee.
// Keep the time boundary identical for lists and the agent inbox.
export function readyCandidate(now: Date, taskScope?: SQL) {
  // SQLite can otherwise build task_blocker's UNION over the whole history.
  // Apply the same task-only predicate outside and inside so no blocker is lost.
  const bound = taskScope
    ? sql` AND b.task_id IN (SELECT id FROM task WHERE ${taskScope} AND (dependency_ids <> '[]' OR schedule_id IS NOT NULL))`
    : sql``;
  return and(
    taskScope,
    isNotNull(taskCandidate.taskId),
    isNull(task.ownerCompletedAt),
    or(eq(task.intake, false), isNotNull(task.assignedAgentId)),
    unblockedTaskSql(sql`b.task_id = ${task.id}${bound}`),
    or(isNull(task.scheduledAt), lte(task.scheduledAt, now)),
    or(isNull(task.stepStartAt), lte(task.stepStartAt, now)),
    or(isNull(task.startAt), lte(task.startAt, now)),
  );
}

export function claimableTasks(db: TaskDatabase, agentId: string, now: Date) {
  const scope = and(
    eq(task.boardId, sql`(SELECT board_id FROM agent WHERE id = ${agentId})`),
    or(isNull(task.assignedAgentId), eq(task.assignedAgentId, agentId)),
  );
  return db
    .select({
      taskId: taskCandidate.taskId,
      scheduledAt: taskCandidate.scheduledAt,
    })
    .from(agent)
    .innerJoin(board, eq(board.id, agent.boardId))
    .innerJoin(taskCandidate, eq(taskCandidate.boardId, board.id))
    .innerJoin(task, eq(task.id, taskCandidate.taskId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        eq(agent.id, agentId),
        isNull(agent.disabledAt),
        isNull(agent.sourceAgentId),
        isNull(userRestriction.userId),
        readyCandidate(now, scope),
      ),
    )
    .orderBy(asc(taskCandidate.scheduledAt), asc(taskCandidate.taskId));
}
