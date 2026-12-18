import { and, eq, isNull, lte, sql } from "drizzle-orm";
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
import { defaults } from "./preferences.ts";

type Job = typeof delivery.$inferSelect;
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
  announcement: "運営からのお知らせ",
};
const minute = 60_000;
const maxAttempts = 6;
const maxAge = 23 * 60 * minute;

// Claim one row atomically. Its next attempt doubles as a lease if this process stops.
async function claim(db: TaskDatabase, now: number) {
  const [job] = await db
    .update(delivery)
    .set({
      attempts: sql`attempts + 1`,
      firstAttemptAt: sql`coalesce(first_attempt_at, ${now})`,
      nextAttemptAt: new Date(now + minute),
    })
    .where(
      sql`id = (SELECT id FROM notification_delivery WHERE status='pending' AND next_attempt_at <= ${now} ORDER BY next_attempt_at,id LIMIT 1)`,
    )
    .returning();
  return job;
}

async function message(
  db: TaskDatabase,
  job: Job,
  options: Options,
  now: number,
): Promise<Mail | undefined> {
  const { topic, userId } = job;
  // Node's Better Auth adapter uses camelCase, D1's Drizzle adapter uses snake_case.
  const verified =
    options.authSchema === "local"
      ? sql`"user"."emailVerified" = 1`
      : eq(user.emailVerified, true);
  const [recipient] = await db
    .select({ email: user.email, enabled: notificationPreference.enabled })
    .from(user)
    .leftJoin(userRestriction, eq(userRestriction.userId, user.id))
    .leftJoin(
      notificationPreference,
      and(
        eq(notificationPreference.userId, user.id),
        eq(notificationPreference.topic, topic),
      ),
    )
    .where(and(eq(user.id, userId), verified, isNull(userRestriction.userId)));
  if (!recipient || !(recipient.enabled ?? defaults[topic])) return;
  const subject = "鷹 | " + subjects[topic];
  let body: string;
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
    body = item.title + "\n\n" + item.body;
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
    // Keep task contents and AI-supplied links out of mail and lock-screen previews.
    body =
      subjects[topic] +
      "。\n鷹で詳細を確認する\n" +
      options.origin +
      "/#tasks/" +
      encodeURIComponent(source.id);
  }
  return {
    id: job.id,
    to: recipient.email,
    subject,
    text:
      body + "\n\n通知設定を変更する\n" + options.origin + "/#notifications",
  };
}

export async function deliverPending(db: TaskDatabase, options: Options) {
  const clock = options.now ?? Date.now;
  const counts = { sent: 0, skipped: 0, retry: 0, failed: 0 };
  for (let i = 0; i < 5; i++) {
    const now = clock();
    const job = await claim(db, now);
    if (!job) break;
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
            .update(delivery)
            .set({ nextAttemptAt: new Date(expiresAt) })
            .where(
              and(
                eq(delivery.id, job.id),
                eq(delivery.attempts, job.attempts),
                eq(delivery.status, "pending"),
              ),
            )
            .returning({ id: delivery.id });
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
      .update(delivery)
      .set(
        outcome === "retry"
          ? {
              nextAttemptAt: new Date(
                clock() + minute * 2 ** (job.attempts - 1),
              ),
            }
          : { status: outcome },
      )
      .where(and(eq(delivery.id, job.id), eq(delivery.attempts, job.attempts)));
    counts[outcome]++;
  }
  return counts;
}
