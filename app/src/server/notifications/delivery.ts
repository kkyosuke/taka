import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { user } from "../db/schema/auth.ts";
import { board } from "../db/schema/board.ts";
import {
  announcement,
  notificationDelivery as delivery,
  notificationPreference,
  userRestriction,
} from "../db/schema/operations.ts";
import { task, taskEvent, taskState } from "../db/schema/task.ts";
import { scheduleEmail } from "../db/schema/schedule-email.ts";
import { accepted } from "../legal.ts";
import { DAY } from "../schedules/clock.ts";
import { channelEnabled, defaults } from "./preferences.ts";
import { overdueOccurrences } from "./schedule-push.ts";

type Queue = typeof delivery | typeof scheduleEmail;
type Job = Queue["$inferSelect"];
export type Mail = { id: string; to: string; subject: string; text: string };
type Options = {
  origin: string;
  authSchema: "local" | "d1";
  send: (mail: Mail) => Promise<void>;
  now?: () => number;
};
const subjects = {
  question: "AI から質問が届きました",
  completion: "タスクが完了しました",
  schedule_start: "定期タスクが始まりました",
  schedule_overdue: "予定時刻から1時間以上、定期タスクが引き受けられていません",
  announcement: "運営からのお知らせ",
};
const minute = 60_000;
const batchSize = 5;
const maxAttempts = 6;
const maxAge = 23 * 60 * minute;

// No task event is written when a scheduled run is left unclaimed. Discover
// eligible slots independently of device registration, including on late ticks.
async function enqueueOverdue(db: TaskDatabase, now: number) {
  await db.delete(scheduleEmail).where(lte(scheduleEmail.dueAt, now - DAY));
  const slot = overdueOccurrences(db, now);
  const unseen = db.select({
    id: sql`lower(hex(randomblob(16)))`.as("id"),
    taskId: slot.taskId,
    userId: slot.userId,
    dueAt: slot.dueAt,
    status: sql`'pending'`.as("status"),
    attempts: sql`0`.as("attempts"),
    firstAttemptAt: sql`NULL`.as("first_attempt_at"),
    nextAttemptAt: sql`${slot.dueAt}`.as("next_attempt_at"),
  }).from(slot)
    .leftJoin(scheduleEmail, eq(scheduleEmail.taskId, slot.taskId))
    .where(and(
      isNull(scheduleEmail.taskId),
      channelEnabled(db, slot.userId, "email", "schedule_overdue", slot.dueAt),
    ))
    .orderBy(asc(slot.scheduledAt), asc(slot.taskId))
    .limit(batchSize);
  await db.insert(scheduleEmail).select(unseen).onConflictDoNothing();
}

// Merge both queues in delivery order, sharing the five-email budget.
function pending(db: TaskDatabase, now: number) {
  const due = (table: Queue) => db.select({
    id: table.id,
    nextAttemptAt: table.nextAttemptAt,
    overdue: sql<number>`${Number(table === scheduleEmail)}`.as("overdue"),
  }).from(table).where(and(eq(table.status, "pending"), lte(table.nextAttemptAt, new Date(now))));
  return due(delivery).unionAll(due(scheduleEmail)).orderBy(sql`next_attempt_at, id`).limit(batchSize);
}

// Recheck and claim one row atomically. Its next attempt doubles as a lease.
async function claim(db: TaskDatabase, table: Queue, id: string, now: number) {
  const [job] = await db
    .update(table)
    .set({
      attempts: sql`attempts + 1`,
      firstAttemptAt: sql`coalesce(first_attempt_at, ${now})`,
      nextAttemptAt: new Date(now + minute),
    })
    .where(and(eq(table.id, id), eq(table.status, "pending"), lte(table.nextAttemptAt, new Date(now))))
    .returning();
  return job;
}

async function message(
  db: TaskDatabase,
  job: Job,
  options: Options,
  now: number,
): Promise<Mail | undefined> {
  const { userId } = job;
  const topic = "taskId" in job ? "schedule_overdue" : job.topic;
  const notice = (to: string, body: string): Mail => ({
    id: job.id,
    to,
    subject: "鷹 | " + subjects[topic],
    text: body + "\n\n通知設定を変更する\n" + options.origin + "/#notifications",
  });
  // Keep task contents and AI-supplied links out of mail and lock-screen previews.
  const taskBody = (id: string) =>
    subjects[topic] + "。\n鷹で詳細を確認する\n" + options.origin + "/#tasks/" + encodeURIComponent(id);
  // Node's Better Auth adapter uses camelCase, D1's Drizzle adapter uses snake_case.
  const verified =
    options.authSchema === "local"
      ? sql`"user"."emailVerified" = 1`
      : eq(user.emailVerified, true);
  if ("taskId" in job) {
    if (!(await accepted(db, { userId }))) return;
    const slot = overdueOccurrences(db, now, job.taskId);
    const [recipient] = await db.select({ email: user.email }).from(slot)
      .innerJoin(user, eq(user.id, slot.userId))
      .where(and(
        eq(slot.userId, userId), verified,
        channelEnabled(db, userId, "email", "schedule_overdue", job.dueAt),
      ));
    return recipient && notice(recipient.email, taskBody(job.taskId));
  }
  const [recipient] = await db
    .select({ email: user.email, enabled: notificationPreference.enabled })
    .from(user)
    .leftJoin(userRestriction, eq(userRestriction.userId, user.id))
    .leftJoin(
      notificationPreference,
      and(
        eq(notificationPreference.userId, user.id),
        eq(notificationPreference.topic, job.topic),
      ),
    )
    .where(and(eq(user.id, userId), verified, isNull(userRestriction.userId)));
  if (!recipient || !(recipient.enabled ?? defaults[job.topic])) return;
  if (job.announcementId !== null) {
    const [item] = await db
      .select()
      .from(announcement)
      .where(
        and(
          eq(announcement.id, job.announcementId),
          lte(announcement.publishedAt, new Date(now)),
        ),
      );
    if (!item) return;
    return notice(recipient.email, item.title + "\n\n" + item.body);
  } else {
    const [source] = await db
      .select({ id: task.id, latest: taskState.latestEventId })
      .from(taskEvent)
      .innerJoin(task, eq(task.id, taskEvent.taskId))
      .innerJoin(board, eq(board.id, task.boardId))
      .innerJoin(taskState, eq(taskState.taskId, task.id))
      .where(
        and(
          eq(taskEvent.id, job.eventId!),
          eq(board.ownerId, userId),
          isNull(task.cancelledAt),
        ),
      );
    if (!source || (topic === "question" && source.latest !== job.eventId))
      return;
    return notice(recipient.email, taskBody(source.id));
  }
}

export async function deliverPending(db: TaskDatabase, options: Options) {
  const clock = options.now ?? Date.now;
  const counts = { sent: 0, skipped: 0, retry: 0, failed: 0 };
  const started = clock();
  await enqueueOverdue(db, started);
  for (const item of await pending(db, started)) {
    const now = clock();
    const table = item.overdue ? scheduleEmail : delivery;
    const job = await claim(db, table, item.id, now);
    if (!job) continue;
    let outcome: keyof typeof counts = "failed";
    // Expire stale notifications after an outage.
    const expiresAt = job.firstAttemptAt!.getTime() + maxAge;
    if (job.attempts <= maxAttempts && now < expiresAt) {
      const mail = await message(db, job, options, now);
      if (!mail) outcome = "skipped";
      else {
        if (options.authSchema === "d1") {
          // Cloudflare Email Sending has no idempotency key. Before handing
          // off, extend our lease to expiry. A crash after acceptance must
          // not trigger another send. A rejected send schedules a retry below.
          const [reserved] = await db
            .update(table)
            .set({ nextAttemptAt: new Date(expiresAt) })
            .where(
              and(
                eq(table.id, job.id),
                eq(table.attempts, job.attempts),
                eq(table.status, "pending"),
              ),
            )
            .returning({ id: table.id });
          if (!reserved) continue;
        }
        try {
          await options.send(mail);
          outcome = "sent";
        } catch {
          if (job.attempts < maxAttempts) outcome = "retry";
        }
      }
    }
    await db
      .update(table)
      .set(
        outcome === "retry"
          ? {
              nextAttemptAt: new Date(
                clock() + minute * 2 ** (job.attempts - 1),
              ),
            }
          : { status: outcome },
      )
      .where(and(eq(table.id, job.id), eq(table.attempts, job.attempts)));
    counts[outcome]++;
  }
  return counts;
}
