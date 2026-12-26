import { and, asc, eq, exists, gt, gte, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { board } from "../db/schema/board.ts";
import { eventPush as queue } from "../db/schema/event-push.ts";
import { announcement } from "../db/schema/operations.ts";
import { task, taskEvent } from "../db/schema/task.ts";
import { accepted } from "../legal.ts";
import { DAY } from "../schedules/clock.ts";
import type { Actor } from "../tasks/identity.ts";
import { fields, forbidden, value, type Input } from "../tasks/validation.ts";
import { projectChannelEnabled } from "./preferences.ts";
import { pushTtlSeconds } from "./schedule-push.ts";

// Use the same view as the enqueue triggers to recheck the device, account,
// opt-in date and restrictions at both reservation and signal consumption.
function eligible(db: TaskDatabase, scope: SQL | undefined) {
  return db.select({ id: queue.id }).from(queue)
    .innerJoin(sql`event_push_recipient d`, sql`
      d.endpoint = ${queue.endpoint} AND d.user_id = ${queue.userId}
      AND d.topic = ${queue.topic} AND d.enabled_since <= ${queue.dueAt}`)
    .innerJoin(board, eq(board.ownerId, queue.userId))
    .leftJoin(taskEvent, eq(taskEvent.id, queue.eventId))
    .leftJoin(task, eq(task.id, taskEvent.taskId))
    .leftJoin(announcement, eq(announcement.id, queue.announcementId))
    .where(and(scope, or(
      and(
        eq(task.boardId, board.id),
        isNull(task.cancelledAt),
        projectChannelEnabled(db, queue.userId, task.projectId, "push", queue.dueAt),
        or(
          and(eq(queue.topic, "completion"), eq(taskEvent.kind, "complete")),
          and(eq(queue.topic, "schedule_start"), eq(taskEvent.kind, "claim"), isNotNull(task.scheduleId)),
        ),
      ),
      and(eq(queue.topic, "announcement"), isNull(announcement.endedAt),
        sql`${announcement.publishedAt} = ${queue.dueAt}`),
    )));
}

export async function pendingEventPush(db: TaskDatabase, now: number) {
  // Publication receipts prevent duplicate delivery after republishing. Task
  // events cannot repeat, so only retain those for the delivery and signal TTL.
  const [, rows] = await db.batch([
    db.delete(queue).where(and(
      isNotNull(queue.eventId), lte(queue.dueAt, now - DAY - pushTtlSeconds * 1000),
    )),
    db.select({ job: queue }).from(queue)
      .leftJoin(taskEvent, eq(taskEvent.id, queue.eventId))
      .where(lte(queue.nextAt, now))
      .orderBy(asc(queue.nextAt), asc(queue.dueAt), asc(taskEvent.sequence), asc(queue.id))
      .limit(5),
  ]);
  return rows.map((row) => ({ job: row.job, userId: row.job.userId }));
}

type Pending = Awaited<ReturnType<typeof pendingEventPush>>[number];

export async function claimEventPush(
  db: TaskDatabase,
  { job, userId }: Pending,
  now: number,
  onSkip?: () => void,
) {
  const same = and(eq(queue.id, job.id), eq(queue.endpoint, job.endpoint), eq(queue.userId, userId));
  const due = and(same, eq(queue.attempts, job.attempts), lte(queue.nextAt, now));
  const valid = eligible(db, and(same, gt(queue.dueAt, now - DAY), lte(queue.dueAt, now)));
  if (await accepted(db, { userId })) {
    const [claimed] = await db.update(queue)
      .set({ nextAt: null, attempts: job.attempts + 1, signalAt: now })
      .where(and(due, exists(valid)))
      .returning({ id: queue.id });
    if (claimed) return and(same, eq(queue.attempts, job.attempts + 1));
  }
  const [cleared] = await db.update(queue).set({ nextAt: null }).where(due).returning({ id: queue.id });
  if (cleared) onSkip?.();
}

export async function takeEventNotice(db: TaskDatabase, actor: Actor, input: Input, now = Date.now()) {
  if (!actor.userId) forbidden();
  fields(input, "endpoint");
  const endpoint = value(input.endpoint, 2048);
  const pending = eligible(db, and(
    eq(queue.userId, actor.userId), eq(board.id, actor.boardId), eq(queue.endpoint, endpoint),
    gte(queue.signalAt, now - pushTtlSeconds * 1000), lte(queue.signalAt, now),
  // Signals share a batch timestamp. Keep a fast run's start before its completion.
  )).orderBy(asc(queue.signalAt), asc(queue.dueAt), asc(taskEvent.sequence), asc(queue.id)).limit(1);
  // Consume one signal atomically even when several pushes reach a device at once.
  const [taken] = await db.update(queue).set({ signalAt: null })
    .where(eq(queue.id, pending))
    .returning({
      topic: queue.topic,
      taskId: sql<string | null>`(SELECT task_id FROM task_event WHERE id = ${queue.eventId})`,
    });
  return taken ?? null;
}
