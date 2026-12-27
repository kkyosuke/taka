import { and, asc, eq, exists, gt, gte, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { readyCandidate, type TaskDatabase } from "../db/queries.ts";
import { board } from "../db/schema/board.ts";
import { pushSubscription as sub, schedulePush as queue, userRestriction } from "../db/schema/operations.ts";
import { task, taskCandidate } from "../db/schema/task.ts";
import { accepted } from "../legal.ts";
import { DAY, HOUR } from "../schedules/clock.ts";
import type { Actor } from "../tasks/identity.ts";
import { fields, forbidden, value, type Input } from "../tasks/validation.ts";
import { channelEnabled, projectChannelEnabled } from "./preferences.ts";

export const pushTtlSeconds = 900;

// Use the same revision, cancellation, dependency and serial-run rules as the
// agent inbox. Covers parent occurrences (scheduledAt), delayed workflow
// subtasks (stepStartAt), and one-off tasks with startAt (1h grace from max(start, createdAt)).
export function overdueOccurrences(db: TaskDatabase, now: number, taskId?: string) {
  const effectiveAt = sql<number>`CASE WHEN ${task.scheduleId} IS NOT NULL THEN ${task.scheduledAt} ELSE max(coalesce(${task.stepStartAt}, 0), coalesce(${task.startAt}, 0), ${task.createdAt}) END`;
  const windowStart = new Date(now - HOUR - DAY);
  const windowEnd = new Date(now - HOUR);
  // Keep all branches index-sargable so SQLite uses MULTI-INDEX OR over
  // task_schedule_due_idx (scheduled_at), task_step_start_idx (step_start_at),
  // and task_start_at_idx (start_at).
  // task_source CHECK guarantees (schedule_id IS NULL) <=> (scheduled_at IS NULL).
  const scope = and(
    taskId ? eq(task.id, taskId) : undefined,
    or(
      and(
        isNotNull(task.scheduledAt),
        gt(task.scheduledAt, windowStart),
        lte(task.scheduledAt, windowEnd),
      ),
      and(
        isNull(task.scheduledAt),
        isNotNull(task.stepStartAt),
        lte(task.stepStartAt, windowEnd),
        isNotNull(task.flowStep),
        sql`max(${task.stepStartAt}, ${task.createdAt}) > ${now - HOUR - DAY}`,
        sql`max(${task.stepStartAt}, ${task.createdAt}) <= ${now - HOUR}`,
      ),
      and(
        isNull(task.scheduledAt),
        isNull(task.stepStartAt),
        isNotNull(task.startAt),
        lte(task.startAt, windowEnd),
        sql`max(${task.startAt}, ${task.createdAt}) > ${now - HOUR - DAY}`,
        sql`max(${task.startAt}, ${task.createdAt}) <= ${now - HOUR}`,
      ),
    ),
  );
  return db.select({
    taskId: task.id,
    scheduleId: task.scheduleId,
    scheduledAt: sql<Date>`${effectiveAt}`.mapWith(task.scheduledAt).as("scheduled_at"),
    dueAt: sql<number>`${effectiveAt} + ${HOUR}`.as("remind_at"),
    boardId: task.boardId, userId: board.ownerId,
    projectId: task.projectId,
    assignedToOwner: task.assignedToOwner,
    assignedUserId: task.assignedUserId,
  })
    .from(task)
    .innerJoin(taskCandidate, eq(taskCandidate.taskId, task.id))
    .innerJoin(board, eq(board.id, task.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(and(
      isNull(userRestriction.userId),
      readyCandidate(new Date(now), scope),
    )).as("overdue");
}

function occurrences(db: TaskDatabase, now: number, taskId?: string) {
  const slot = overdueOccurrences(db, now, taskId);
  return db.select({
    taskId: slot.taskId, dueAt: slot.dueAt, endpoint: sub.endpoint,
    boardId: slot.boardId, userId: slot.userId,
    assignedToOwner: slot.assignedToOwner,
  })
    .from(slot)
    .innerJoin(sub, eq(sub.userId, slot.userId))
    .where(and(
      or(eq(slot.assignedToOwner, false), isNull(slot.assignedUserId)),
      lte(sub.registeredAt, slot.dueAt),
      channelEnabled(db, slot.userId, "push", "schedule_overdue", slot.dueAt),
      projectChannelEnabled(db, slot.userId, slot.projectId, "push", slot.dueAt),
    )).as("unclaimed");
}

// Catch up after missed ticks, including across JST midnight. Receipts expire
// only once their slot is outside the discovery window.
export async function pendingSchedulePush(db: TaskDatabase, now: number) {
  // Select and insert in a single statement so unsubscribe cannot race the FK.
  const slot = occurrences(db, now);
  const unseen = db.select({
    taskId: slot.taskId,
    endpoint: slot.endpoint,
    dueAt: slot.dueAt,
    nextAt: slot.dueAt,
    attempts: sql`0`.as("attempts"),
    signalAt: sql`NULL`.as("signal_at"),
  })
    .from(slot)
    .leftJoin(queue, and(eq(queue.taskId, slot.taskId), eq(queue.endpoint, slot.endpoint)))
    .where(isNull(queue.taskId))
    .orderBy(asc(slot.dueAt), asc(slot.taskId), asc(slot.endpoint))
    .limit(10);
  const [, , rows] = await db.batch([
    db.delete(queue).where(lte(queue.dueAt, now - DAY)),
    db.insert(queue).select(unseen).onConflictDoNothing(),
    db.select({ job: queue, userId: sub.userId })
      .from(queue)
      .innerJoin(sub, eq(sub.endpoint, queue.endpoint))
      .where(lte(queue.nextAt, now))
      .orderBy(asc(queue.nextAt), asc(queue.taskId), asc(queue.endpoint))
      .limit(5),
  ]);
  return rows;
}

type Pending = Awaited<ReturnType<typeof pendingSchedulePush>>[number];

export async function claimSchedulePush(
  db: TaskDatabase,
  { job, userId }: Pending,
  now: number,
  onSkip?: () => void,
) {
  const same = and(eq(queue.taskId, job.taskId), eq(queue.endpoint, job.endpoint));
  const due = and(same, eq(queue.attempts, job.attempts), lte(queue.nextAt, now));
  // Recheck the task and current subscription in the reservation itself.
  const slot = occurrences(db, now, job.taskId);
  const valid = db.select({ id: slot.taskId }).from(slot).where(and(
    eq(slot.endpoint, job.endpoint), eq(slot.userId, userId),
  ));
  if (await accepted(db, { userId })) {
    const [claimed] = await db.update(queue)
      .set({ nextAt: null, attempts: job.attempts + 1, signalAt: now })
      .where(and(due, exists(valid)))
      .returning({ id: queue.taskId });
    if (claimed) return and(same, eq(queue.attempts, job.attempts + 1));
  }
  const [cleared] = await db.update(queue).set({ nextAt: null }).where(due).returning({ id: queue.taskId });
  if (cleared) onSkip?.();
}

// Push providers receive an empty signal. Only the signed-in owner on that
// device can resolve a recent reminder, once, to an internal task link.
export async function takeScheduleNotice(db: TaskDatabase, actor: Actor, input: Input, now = Date.now()) {
  if (!actor.userId) forbidden();
  fields(input, "endpoint");
  const endpoint = value(input.endpoint, 2048);
  const slot = occurrences(db, now);
  const pending = db.select({ id: slot.taskId }).from(slot)
    .innerJoin(queue, and(eq(queue.taskId, slot.taskId), eq(queue.endpoint, slot.endpoint)))
    .where(and(
      eq(slot.userId, actor.userId), eq(slot.boardId, actor.boardId),
      eq(slot.endpoint, endpoint), gte(queue.signalAt, now - pushTtlSeconds * 1000),
    ))
    .orderBy(asc(queue.signalAt), asc(queue.taskId)).limit(1);
  // Concurrent push events for two different slots must consume different signals.
  const [taken] = await db.update(queue).set({ signalAt: null })
    .where(and(eq(queue.endpoint, endpoint), eq(queue.taskId, pending)))
    .returning({ taskId: queue.taskId });
  if (!taken) return { taskId: null };
  const [row] = await db
    .select({ assignedToOwner: task.assignedToOwner, scheduleId: task.scheduleId })
    .from(task)
    .where(eq(task.id, taken.taskId));
  if (row && row.scheduleId === null) {
    return row.assignedToOwner
      ? { taskId: taken.taskId, assignedToOwner: true as const, oneOff: true as const }
      : { taskId: taken.taskId, oneOff: true as const };
  }
  return row?.assignedToOwner ? { taskId: taken.taskId, assignedToOwner: true as const } : taken;
}
