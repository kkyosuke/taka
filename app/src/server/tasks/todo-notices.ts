import { and, desc, eq, gte, isNotNull, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { agent } from "../db/schema/board.ts";
import { task, taskCandidate, taskState } from "../db/schema/task.ts";
import { dependencyNotice, todoNoticeRead } from "../db/schema/todo-notice.ts";
import type { TaskDatabase } from "../db/queries.ts";
import type { Actor } from "./identity.ts";
import { bad, fields, forbidden, value, type Input } from "./validation.ts";
import { dependencyEligibility } from "../../shared/dependency-eligibility.ts";
import { HOUR } from "../schedules/clock.ts";
import { stalledWork } from "./activity.ts";

const expiry = 7 * 24 * HOUR;
const maxNotices = 30;
type Key = { kind: "stalled" | "dependency"; taskId: string; eventId: string };

export function todoNoticeQueries(db: TaskDatabase, boardId: string, now: Date, key?: Key) {
  const from = new Date(now.getTime() - expiry);
  const noAck = (taskId: typeof task.id | typeof dependencyNotice.taskId, eventId: typeof taskState.latestEventId | typeof dependencyNotice.eventId, kind: Key["kind"]) =>
    notExists(db.select({ id: todoNoticeRead.taskId }).from(todoNoticeRead).where(and(
      eq(todoNoticeRead.boardId, boardId), eq(todoNoticeRead.kind, kind),
      eq(todoNoticeRead.taskId, taskId), eq(todoNoticeRead.eventId, eventId),
    )));
  const stalled = db.select({
    taskId: task.id, eventId: taskState.latestEventId, title: task.title, at: taskState.stallAt,
    minutes: sql<number>`(${taskState.stallAt} - ${taskState.updatedAt}) / 60000`.as("minutes"),
  }).from(taskState).innerJoin(task, eq(task.id, taskState.taskId))
    .where(and(eq(taskState.boardId, boardId), stalledWork(now), isNotNull(taskState.latestEventId),
      gte(taskState.stallAt, from),
      key ? and(eq(task.id, key.taskId), eq(taskState.latestEventId, key.eventId)) : noAck(task.id, taskState.latestEventId, "stalled")))
    .orderBy(desc(taskState.stallAt), task.id).limit(key ? 1 : maxNotices);
  const reservation = alias(agent, "todo_reservation");
  const noticeBlockerScope = key
    ? sql`b.task_id = ${key.taskId}`
    : sql`b.task_id = ${task.id} AND b.task_id IN (SELECT task_id FROM todo_dependency_notice WHERE board_id = ${boardId} AND at >= ${from.getTime()} AND at <= ${now.getTime()})`;
  const dependencies = db.select({
    taskId: task.id, eventId: dependencyNotice.eventId, title: task.title, at: dependencyNotice.at,
    scheduledAt: task.scheduledAt, intake: task.intake, assignedAgentId: task.assignedAgentId,
    assignedToOwner: task.assignedToOwner,
    activeReservation: sql<string | null>`${reservation.id}`.as("active_reservation"),
    assignee: reservation.name,
    hasAgent: sql<number>`EXISTS (SELECT 1 FROM agent a WHERE a.board_id = ${task.boardId} AND a.disabled_at IS NULL)`.as("has_agent"),
    candidate: taskCandidate.taskId,
  }).from(dependencyNotice).innerJoin(task, and(eq(task.id, dependencyNotice.taskId), eq(task.boardId, dependencyNotice.boardId)))
    .innerJoin(taskState, eq(taskState.taskId, task.id))
    .leftJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
    .leftJoin(reservation, and(eq(reservation.id, task.assignedAgentId), eq(reservation.boardId, task.boardId), isNull(reservation.disabledAt)))
    .where(and(eq(dependencyNotice.boardId, boardId), eq(taskState.status, "pending"),
      isNull(task.ownerCompletedAt),
      gte(dependencyNotice.at, from), lte(dependencyNotice.at, now),
      sql`(${task.dependencyIds} = '[]' AND ${task.scheduleId} IS NULL OR NOT EXISTS (SELECT 1 FROM task_blocker b LEFT JOIN task pt ON pt.id = b.prerequisite WHERE ${noticeBlockerScope} AND pt.owner_completed_at IS NULL))`,
      // Withdrawn scheduled occurrences aren't visible in the task list.
      or(isNull(task.scheduleId), isNotNull(taskCandidate.taskId)),
      key ? and(eq(task.id, key.taskId), eq(dependencyNotice.eventId, key.eventId)) : noAck(dependencyNotice.taskId, dependencyNotice.eventId, "dependency")))
    .orderBy(desc(dependencyNotice.at), task.id).limit(key ? 1 : maxNotices);
  return { stalled, dependencies };
}

type StalledNoticeRow = Awaited<ReturnType<typeof todoNoticeQueries>["stalled"]>[number];
type DependencyNoticeRow = Awaited<ReturnType<typeof todoNoticeQueries>["dependencies"]>[number];

export function formatTodoNotices(stalls: StalledNoticeRow[], releases: DependencyNoticeRow[], now: Date) {
  return [
    ...stalls.flatMap(({ eventId, at, ...item }) => eventId && at ? [{
      ...item, eventId, kind: "stalled" as const, at,
    }] : []),
    ...releases.map(({ taskId, eventId, title, at, scheduledAt, intake, assignedAgentId, assignedToOwner, activeReservation, hasAgent, assignee, candidate }) => ({
      taskId, eventId, title, at, kind: "dependency" as const, assignee: assignedToOwner ? "自分" : assignee,
      eligibility: dependencyEligibility({ scheduledAt, intake, assignedAgentId, assignedToOwner, activeReservation, hasAgent, candidate }, now),
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime() || a.taskId.localeCompare(b.taskId)).slice(0, maxNotices);
}

export async function listTodoNotices(db: TaskDatabase, actor: Actor, now: Date) {
  if (!actor.userId) forbidden();
  const { stalled, dependencies } = todoNoticeQueries(db, actor.boardId, now);
  const [stalls, releases] = await db.batch([stalled, dependencies]);
  return formatTodoNotices(stalls, releases, now);
}

export async function markTodoNoticeRead(db: TaskDatabase, actor: Actor, input: Input, now = new Date()) {
  if (!actor.userId) forbidden();
  fields(input, "kind", "taskId", "eventId", "read");
  if (input.read !== undefined && typeof input.read !== "boolean") bad();
  const { kind } = input;
  if (kind !== "dependency" && kind !== "stalled") bad();
  const taskId = value(input.taskId, 128);
  const eventId = value(input.eventId, 128);
  const { dependencies, stalled } = todoNoticeQueries(db, actor.boardId, now, { taskId, eventId, kind });
  const current = kind === "dependency" ? await dependencies : await stalled;
  // A notice may be stale or already resolved by the time the owner clicks.
  // Treat that as an idempotent dismissal; no cross-board information leaks.
  if (current.length) {
    if (input.read === false) {
      await db.delete(todoNoticeRead).where(and(
        eq(todoNoticeRead.boardId,actor.boardId), eq(todoNoticeRead.kind,kind),
        eq(todoNoticeRead.taskId,taskId), eq(todoNoticeRead.eventId,eventId),
      ));
    } else {
      await db.insert(todoNoticeRead).values({ boardId: actor.boardId, kind, taskId, eventId }).onConflictDoNothing();
    }
  }
  return { read: input.read !== false };
}
