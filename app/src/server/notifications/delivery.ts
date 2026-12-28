import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { TaskDatabase } from "../db/queries.ts";
import { user } from "../db/schema/auth.ts";
import { board, project } from "../db/schema/board.ts";
import {
  announcement,
  notificationDelivery as delivery,
  notificationPreference,
  userRestriction,
} from "../db/schema/operations.ts";
import {
  type memberDeliveryTopics,
  memberNotificationDelivery,
  projectMember,
} from "../db/schema/sharing.ts";
import { task, taskEvent, taskState } from "../db/schema/task.ts";
import { mentionEmailDelivery, taskMemo } from "../db/schema/memo.ts";
import { scheduleEmail } from "../db/schema/schedule-email.ts";
import { acceptedQuery, isAccepted } from "../legal.ts";
import { DAY } from "../schedules/clock.ts";
import { channelEnabled, defaults, mentionChannelEnabled, projectChannelEnabled } from "./preferences.ts";
import { overdueOccurrences } from "./schedule-push.ts";

type Queue =
  | typeof delivery
  | typeof scheduleEmail
  | typeof memberNotificationDelivery
  | typeof mentionEmailDelivery;
type Job = Queue["$inferSelect"];
type MemberEmailTopic = (typeof memberDeliveryTopics)[number];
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
  mention: "共有プロジェクトのチームメモでメンションされました",
};
const minute = 60_000;
const batchSize = 5;
const maxAttempts = 6;
const maxAge = 23 * 60 * minute;

// No task event is written when a scheduled run is left unclaimed. Discover
// eligible slots independently of device registration, including on late ticks.
async function enqueueOverdue(db: TaskDatabase, now: number) {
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
      or(eq(slot.assignedToOwner, false), isNull(slot.assignedUserId)),
      channelEnabled(db, slot.userId, "email", "schedule_overdue", slot.dueAt),
      projectChannelEnabled(db, slot.userId, slot.projectId, "email", slot.dueAt),
    ))
    .orderBy(asc(slot.scheduledAt), asc(slot.taskId))
    .limit(batchSize);
  await db.batch([
    db.delete(scheduleEmail).where(lte(scheduleEmail.dueAt, now - DAY)),
    db.insert(scheduleEmail).select(unseen).onConflictDoNothing(),
  ]);
}

// Merge all queues in delivery order, sharing the five-email budget.
function pending(db: TaskDatabase, now: number) {
  const due = (table: Queue, kind: "delivery" | "overdue" | "member" | "mention") => db.select({
    id: table.id,
    nextAttemptAt: table.nextAttemptAt,
    kind: sql<string>`${kind}`.as("kind"),
  }).from(table).where(and(eq(table.status, "pending"), lte(table.nextAttemptAt, new Date(now))));
  return due(delivery, "delivery")
    .unionAll(due(scheduleEmail, "overdue"))
    .unionAll(due(memberNotificationDelivery, "member"))
    .unionAll(due(mentionEmailDelivery, "mention"))
    .orderBy(sql`next_attempt_at, id`)
    .limit(batchSize);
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
): Promise<{ mail: Mail; eligible: SQL } | undefined> {
  const { userId } = job;
  const topic = "memoId" in job
    ? "mention"
    : "projectId" in job
      ? job.topic
      : "taskId" in job
        ? "schedule_overdue"
        : job.topic;
  const notice = (to: string, body: string, eligible: SQL, subject = subjects[topic]) => ({
    eligible,
    mail: {
      id: job.id,
      to,
      subject: "鷹 | " + subject,
      text: body + "\n\n通知設定を変更する\n" + options.origin + "/app#notifications",
    },
  });
  // Keep task contents and AI-supplied links out of mail and lock-screen previews.
  const taskBody = (id: string, headline = subjects[topic]) =>
    headline + "。\n鷹で詳細を確認する\n" + options.origin + "/app#tasks/" + encodeURIComponent(id);
  // Node's Better Auth adapter uses camelCase, D1's Drizzle adapter uses snake_case.
  const verified =
    options.authSchema === "local"
      ? sql`"user"."emailVerified" = 1`
      : eq(user.emailVerified, true);
  if ("memoId" in job) {
    return mentionMessage(db, job, verified, notice, taskBody);
  }
  if ("projectId" in job) {
    return memberMessage(db, job, now, verified, notice, taskBody);
  }
  if ("taskId" in job) {
    const slot = overdueOccurrences(db, now, job.taskId);
    const recipients = db.select({
      email: user.email,
      assignedToOwner: sql<boolean>`${slot.assignedToOwner}`.mapWith(Boolean).as("assigned_to_owner"),
      scheduleId: slot.scheduleId,
    }).from(slot)
      .innerJoin(user, eq(user.id, slot.userId))
      .where(and(
        eq(slot.userId, userId), verified,
        or(eq(slot.assignedToOwner, false), isNull(slot.assignedUserId)),
        channelEnabled(db, userId, "email", "schedule_overdue", job.dueAt),
        projectChannelEnabled(db, userId, slot.projectId, "email", job.dueAt),
      ));
    const [consentRows, [recipient]] = await db.batch([
      acceptedQuery(db, { userId }),
      recipients,
    ]);
    if (!isAccepted(consentRows) || !recipient) return;
    if (recipient.scheduleId === null) {
      const oneOffHeadline = recipient.assignedToOwner
        ? "開始時刻から1時間以上、自分担当のタスクが未完了です"
        : "開始時刻から1時間以上、タスクが引き受けられていません";
      return notice(recipient.email, taskBody(job.taskId, oneOffHeadline), exists(recipients), oneOffHeadline);
    }
    const headline = recipient.assignedToOwner
      ? "予定時刻から1時間以上、自分担当の定期タスクが未完了です"
      : subjects.schedule_overdue;
    return notice(recipient.email, taskBody(job.taskId, headline), exists(recipients), headline);
  }
  const recipients = db
    .select({ email: user.email })
    .from(user)
    .leftJoin(userRestriction, eq(userRestriction.userId, user.id))
    .leftJoin(
      notificationPreference,
      and(
        eq(notificationPreference.userId, user.id),
        eq(notificationPreference.topic, job.topic),
      ),
    )
    .where(and(
      eq(user.id, userId), verified, isNull(userRestriction.userId),
      sql`coalesce(${notificationPreference.enabled}, ${Number(defaults[job.topic])}) = 1`,
    ));
  const ownerTopicBefore = (
    at: typeof announcement.publishedAt | typeof taskEvent.occurredAt,
  ) =>
    sql`coalesce((
      SELECT ${notificationPreference.enabled} AND ${notificationPreference.updatedAt} <= ${at}
      FROM ${notificationPreference}
      WHERE ${notificationPreference.userId} = ${userId}
        AND ${notificationPreference.topic} = ${job.topic}
    ), ${Number(defaults[job.topic])}) = 1`;
  if (job.announcementId !== null) {
    const items = db
      .select()
      .from(announcement)
      .where(
        and(
          eq(announcement.id, job.announcementId),
          isNull(announcement.endedAt),
          lte(announcement.publishedAt, new Date(now)),
          ownerTopicBefore(announcement.publishedAt),
          channelEnabled(db, userId, "email", "all", announcement.publishedAt),
        ),
      );
    const [[recipient], [item]] = await db.batch([recipients, items]);
    if (!recipient || !item) return;
    return notice(recipient.email, item.title + "\n\n" + item.body,
      sql`${exists(recipients)} AND ${exists(items)}`);
  } else {
    const sources = db
      .select({ id: task.id })
      .from(taskEvent)
      .innerJoin(task, eq(task.id, taskEvent.taskId))
      .innerJoin(board, eq(board.id, task.boardId))
      .innerJoin(taskState, eq(taskState.taskId, task.id))
      .where(
        and(
          eq(taskEvent.id, job.eventId!),
          eq(board.ownerId, userId),
          isNull(task.cancelledAt),
          topic === "question" ? eq(taskState.latestEventId, job.eventId!) : undefined,
          ownerTopicBefore(taskEvent.occurredAt),
          channelEnabled(db, userId, "email", "all", taskEvent.occurredAt),
          projectChannelEnabled(db, userId, task.projectId, "email", taskEvent.occurredAt),
        ),
      );
    const [[recipient], [source]] = await db.batch([recipients, sources]);
    if (!recipient || !source) return;
    return notice(recipient.email, taskBody(source.id),
      sql`${exists(recipients)} AND ${exists(sources)}`);
  }
}

export async function deliverPending(db: TaskDatabase, options: Options) {
  const clock = options.now ?? Date.now;
  const counts = { sent: 0, skipped: 0, retry: 0, failed: 0 };
  const started = clock();
  await enqueueOverdue(db, started);
  await enqueueSharedMemberEmails(db, started);
  for (const item of await pending(db, started)) {
    const now = clock();
    const table =
      item.kind === "overdue"
        ? scheduleEmail
        : item.kind === "member"
          ? memberNotificationDelivery
          : item.kind === "mention"
            ? mentionEmailDelivery
            : delivery;
    const job = await claim(db, table, item.id, now);
    if (!job) continue;
    let outcome: keyof typeof counts = "failed";
    // Expire stale notifications after an outage.
    const expiresAt = job.firstAttemptAt!.getTime() + maxAge;
    if (job.attempts <= maxAttempts && now < expiresAt) {
      const prepared = await message(db, job, options, now);
      if (!prepared) outcome = "skipped";
      else {
        if (options.authSchema === "d1") {
          // Cloudflare Email Sending has no idempotency key. Before handing
          // off, recheck the same recipient and source queries atomically with
          // the lease extension. A crash after acceptance must not resend.
          const [reserved] = await db
            .update(table)
            .set({
              nextAttemptAt: new Date(expiresAt),
              status: sql`CASE WHEN ${prepared.eligible} THEN 'pending' ELSE 'skipped' END`,
            })
            .where(
              and(
                eq(table.id, job.id),
                eq(table.attempts, job.attempts),
                eq(table.status, "pending"),
              ),
            )
            .returning({ status: table.status });
          if (!reserved) continue;
          if (reserved.status === "skipped") {
            counts.skipped++;
            continue;
          }
        }
        try {
          await options.send(prepared.mail);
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

function unseenMemberEventEmail(
  db: TaskDatabase,
  now: number,
  topic: "question" | "completion" | "schedule_start",
) {
  const ownerRestriction = alias(userRestriction, `me_${topic}_owner_restriction`);
  const memberRestriction = alias(userRestriction, `me_${topic}_member_restriction`);
  const base = db
    .select({
      id: sql<string>`lower(hex(randomblob(16)))`.as("id"),
      userId: projectMember.userId,
      boardId: task.boardId,
      projectId: projectMember.projectId,
      topic: sql<MemberEmailTopic>`${topic}`.as("topic"),
      eventId: taskEvent.id,
      taskId: sql<string | null>`NULL`.as("task_id"),
      dueAt: sql<number>`${taskEvent.occurredAt}`.as("due_at"),
      status: sql<"pending">`'pending'`.as("status"),
      attempts: sql<number>`0`.as("attempts"),
      firstAttemptAt: sql<Date | null>`NULL`.as("first_attempt_at"),
      nextAttemptAt: sql<Date>`${taskEvent.occurredAt}`.as("next_attempt_at"),
    })
    .from(taskEvent)
    .innerJoin(task, eq(task.id, taskEvent.taskId))
    .$dynamic();
  const withState = topic === "question"
    ? base.innerJoin(taskState, eq(taskState.taskId, task.id))
    : base;
  return withState
    .innerJoin(board, eq(board.id, task.boardId))
    .innerJoin(project, and(eq(project.id, task.projectId), eq(project.boardId, task.boardId)))
    .innerJoin(
      projectMember,
      and(eq(projectMember.projectId, project.id), eq(projectMember.boardId, project.boardId)),
    )
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(memberRestriction, eq(memberRestriction.userId, projectMember.userId))
    .leftJoin(
      notificationPreference,
      and(
        eq(notificationPreference.userId, projectMember.userId),
        eq(notificationPreference.topic, topic),
      ),
    )
    .leftJoin(
      memberNotificationDelivery,
      and(
        eq(memberNotificationDelivery.eventId, taskEvent.id),
        eq(memberNotificationDelivery.userId, projectMember.userId),
      ),
    )
    .where(
      and(
        isNull(memberNotificationDelivery.id),
        ne(projectMember.userId, board.ownerId),
        isNull(project.archivedAt),
        isNull(ownerRestriction.userId),
        isNull(memberRestriction.userId),
        isNull(task.cancelledAt),
        gt(taskEvent.occurredAt, new Date(now - DAY)),
        lte(taskEvent.occurredAt, new Date(now)),
        lte(projectMember.joinedAt, taskEvent.occurredAt),
        sql`coalesce(${notificationPreference.enabled}, ${Number(defaults[topic])}) = 1 AND coalesce(${notificationPreference.updatedAt}, 0) <= ${taskEvent.occurredAt}`,
        channelEnabled(db, projectMember.userId, "email", "all", taskEvent.occurredAt),
        projectChannelEnabled(db, projectMember.userId, projectMember.projectId, "email", taskEvent.occurredAt),
        sql`${taskEvent.kind} IN ('question','complete','claim')`,
        topic === "question"
          ? and(
              eq(taskEvent.kind, "question"),
              eq(taskState.latestEventId, taskEvent.id),
              eq(taskState.status, "waiting_for_input"),
              inArray(projectMember.role, ["admin", "editor"]),
            )
          : topic === "completion"
            ? eq(taskEvent.kind, "complete")
            : and(eq(taskEvent.kind, "claim"), isNotNull(task.scheduleId)),
      ),
    )
    .orderBy(asc(taskEvent.occurredAt), asc(taskEvent.sequence), asc(projectMember.userId))
    .limit(20);
}

function unseenMemberOverdueEmail(db: TaskDatabase, now: number) {
  const slot = overdueOccurrences(db, now);
  const memberRestriction = alias(userRestriction, "me_overdue_member_restriction");
  return db
    .select({
      id: sql<string>`lower(hex(randomblob(16)))`.as("id"),
      userId: projectMember.userId,
      boardId: slot.boardId,
      projectId: projectMember.projectId,
      topic: sql<MemberEmailTopic>`'schedule_overdue'`.as("topic"),
      eventId: sql<string | null>`NULL`.as("event_id"),
      taskId: slot.taskId,
      dueAt: slot.dueAt,
      status: sql<"pending">`'pending'`.as("status"),
      attempts: sql<number>`0`.as("attempts"),
      firstAttemptAt: sql<Date | null>`NULL`.as("first_attempt_at"),
      nextAttemptAt: sql<Date>`${slot.dueAt}`.as("next_attempt_at"),
    })
    .from(slot)
    .innerJoin(project, and(eq(project.id, slot.projectId), eq(project.boardId, slot.boardId)))
    .innerJoin(
      projectMember,
      and(eq(projectMember.projectId, project.id), eq(projectMember.boardId, project.boardId)),
    )
    .leftJoin(memberRestriction, eq(memberRestriction.userId, projectMember.userId))
    .leftJoin(
      memberNotificationDelivery,
      and(
        eq(memberNotificationDelivery.taskId, slot.taskId),
        eq(memberNotificationDelivery.userId, projectMember.userId),
      ),
    )
    .where(
      and(
        isNull(memberNotificationDelivery.id),
        or(
          eq(slot.assignedToOwner, false),
          and(
            eq(slot.assignedUserId, projectMember.userId),
            inArray(projectMember.role, ["admin", "editor"]),
          ),
        ),
        isNotNull(slot.projectId),
        ne(projectMember.userId, slot.userId),
        isNull(project.archivedAt),
        isNull(memberRestriction.userId),
        sql`${projectMember.joinedAt} <= ${slot.dueAt}`,
        channelEnabled(db, projectMember.userId, "email", "schedule_overdue", slot.dueAt),
        projectChannelEnabled(db, projectMember.userId, projectMember.projectId, "email", slot.dueAt),
      ),
    )
    .orderBy(asc(slot.scheduledAt), asc(slot.taskId), asc(projectMember.userId))
    .limit(20);
}

async function enqueueSharedMemberEmails(db: TaskDatabase, now: number) {
  await db.batch([
    db.delete(memberNotificationDelivery).where(lte(memberNotificationDelivery.dueAt, now - DAY)),
    db.delete(mentionEmailDelivery).where(lte(mentionEmailDelivery.dueAt, now - DAY)),
    db
      .insert(memberNotificationDelivery)
      .select(unseenMemberEventEmail(db, now, "question"))
      .onConflictDoNothing(),
    db
      .insert(memberNotificationDelivery)
      .select(unseenMemberEventEmail(db, now, "completion"))
      .onConflictDoNothing(),
    db
      .insert(memberNotificationDelivery)
      .select(unseenMemberEventEmail(db, now, "schedule_start"))
      .onConflictDoNothing(),
    db
      .insert(memberNotificationDelivery)
      .select(unseenMemberOverdueEmail(db, now))
      .onConflictDoNothing(),
  ]);
}

type MemberJob = typeof memberNotificationDelivery.$inferSelect;
type MentionJob = typeof mentionEmailDelivery.$inferSelect;
type NoticeBuilder = (
  to: string,
  body: string,
  eligible: SQL,
  subject?: string,
) => { eligible: SQL; mail: Mail };
type TaskBodyBuilder = (id: string, headline?: string) => string;

async function mentionMessage(
  db: TaskDatabase,
  job: MentionJob,
  verified: SQL,
  notice: NoticeBuilder,
  taskBody: TaskBodyBuilder,
): Promise<{ mail: Mail; eligible: SQL } | undefined> {
  const { userId } = job;
  const ownerRestriction = alias(userRestriction, "mn_msg_owner_restriction");
  const recipientRestriction = alias(userRestriction, "mn_msg_recipient_restriction");
  const hasSharedMember = exists(
    db
      .select({ one: sql`1` })
      .from(projectMember)
      .where(
        and(
          eq(projectMember.projectId, project.id),
          eq(projectMember.boardId, project.boardId),
        ),
      ),
  );
  const recipientInProject = or(
    eq(board.ownerId, user.id),
    exists(
      db
        .select({ one: sql`1` })
        .from(projectMember)
        .where(
          and(
            eq(projectMember.projectId, project.id),
            eq(projectMember.boardId, project.boardId),
            eq(projectMember.userId, user.id),
            sql`${projectMember.joinedAt} <= ${job.dueAt}`,
          ),
        ),
    ),
  );
  const recipients = db
    .select({ email: user.email })
    .from(user)
    .innerJoin(board, eq(board.id, job.boardId))
    .innerJoin(project, and(eq(project.id, job.projectId), eq(project.boardId, board.id)))
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(recipientRestriction, eq(recipientRestriction.userId, user.id))
    .where(
      and(
        eq(user.id, userId),
        verified,
        isNull(project.archivedAt),
        isNull(ownerRestriction.userId),
        isNull(recipientRestriction.userId),
        hasSharedMember,
        recipientInProject,
        mentionChannelEnabled(db, userId, "email", job.dueAt),
        projectChannelEnabled(db, userId, project.id, "email", job.dueAt),
      ),
    );
  const sources = db
    .select({ id: task.id })
    .from(taskMemo)
    .innerJoin(task, and(eq(task.id, taskMemo.taskId), eq(task.boardId, taskMemo.boardId)))
    .where(
      and(
        eq(taskMemo.id, job.memoId),
        eq(taskMemo.boardId, job.boardId),
        eq(taskMemo.projectId, job.projectId),
        eq(taskMemo.taskId, job.taskId),
        ne(taskMemo.authorUserId, userId),
        eq(task.projectId, job.projectId),
        isNull(task.cancelledAt),
      ),
    );
  const [consentRows, [recipient], [source]] = await db.batch([
    acceptedQuery(db, { userId }),
    recipients,
    sources,
  ]);
  if (!isAccepted(consentRows) || !recipient || !source) return;
  return notice(
    recipient.email,
    taskBody(source.id),
    sql`${exists(recipients)} AND ${exists(sources)}`,
  );
}

async function memberMessage(
  db: TaskDatabase,
  job: MemberJob,
  now: number,
  verified: SQL,
  notice: NoticeBuilder,
  taskBody: TaskBodyBuilder,
): Promise<{ mail: Mail; eligible: SQL } | undefined> {
  const { userId } = job;
  const ownerRestriction = alias(userRestriction, "me_msg_owner_restriction");
  const memberRestriction = alias(userRestriction, "me_msg_member_restriction");
  if (job.topic === "schedule_overdue") {
    const slot = overdueOccurrences(db, now, job.taskId!);
    const recipients = db
      .select({
        email: user.email,
        assignedToOwner: sql<boolean>`${slot.assignedToOwner}`.mapWith(Boolean).as("assigned_to_owner"),
        scheduleId: slot.scheduleId,
      })
      .from(slot)
      .innerJoin(project, and(eq(project.id, job.projectId), eq(project.boardId, job.boardId)))
      .innerJoin(
        projectMember,
        and(
          eq(projectMember.projectId, project.id),
          eq(projectMember.boardId, project.boardId),
          eq(projectMember.userId, userId),
        ),
      )
      .innerJoin(user, eq(user.id, userId))
      .leftJoin(memberRestriction, eq(memberRestriction.userId, userId))
      .where(
        and(
          eq(slot.boardId, job.boardId),
          eq(slot.projectId, job.projectId),
          or(
            eq(slot.assignedToOwner, false),
            and(
              eq(slot.assignedUserId, projectMember.userId),
              inArray(projectMember.role, ["admin", "editor"]),
            ),
          ),
          ne(slot.userId, userId),
          verified,
          isNull(project.archivedAt),
          isNull(memberRestriction.userId),
          sql`${projectMember.joinedAt} <= ${job.dueAt}`,
          channelEnabled(db, userId, "email", "schedule_overdue", job.dueAt),
          projectChannelEnabled(db, userId, project.id, "email", job.dueAt),
        ),
      );
    const [consentRows, [recipient]] = await db.batch([
      acceptedQuery(db, { userId }),
      recipients,
    ]);
    if (!isAccepted(consentRows) || !recipient) return;
    if (recipient.scheduleId === null) {
      const oneOffHeadline = recipient.assignedToOwner
        ? "開始時刻から1時間以上、自分担当のタスクが未完了です"
        : "開始時刻から1時間以上、タスクが引き受けられていません";
      return notice(
        recipient.email,
        taskBody(job.taskId!, oneOffHeadline),
        exists(recipients),
        oneOffHeadline,
      );
    }
    const headline = recipient.assignedToOwner
      ? "予定時刻から1時間以上、自分担当の定期タスクが未完了です"
      : subjects.schedule_overdue;
    return notice(
      recipient.email,
      taskBody(job.taskId!, headline),
      exists(recipients),
      headline,
    );
  }
  const recipients = db
    .select({ email: user.email })
    .from(user)
    .innerJoin(
      projectMember,
      and(
        eq(projectMember.projectId, job.projectId),
        eq(projectMember.boardId, job.boardId),
        eq(projectMember.userId, user.id),
      ),
    )
    .innerJoin(project, and(eq(project.id, projectMember.projectId), eq(project.boardId, projectMember.boardId)))
    .innerJoin(board, eq(board.id, project.boardId))
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(memberRestriction, eq(memberRestriction.userId, user.id))
    .leftJoin(
      notificationPreference,
      and(
        eq(notificationPreference.userId, user.id),
        eq(notificationPreference.topic, job.topic),
      ),
    )
    .where(
      and(
        eq(user.id, userId),
        ne(user.id, board.ownerId),
        verified,
        isNull(project.archivedAt),
        isNull(ownerRestriction.userId),
        isNull(memberRestriction.userId),
        sql`${projectMember.joinedAt} <= ${job.dueAt}`,
        job.topic === "question" ? inArray(projectMember.role, ["admin", "editor"]) : undefined,
        sql`coalesce(${notificationPreference.enabled}, ${Number(defaults[job.topic])}) = 1 AND coalesce(${notificationPreference.updatedAt}, 0) <= ${job.dueAt}`,
        projectChannelEnabled(db, userId, project.id, "email", job.dueAt),
      ),
    );
  const sources = db
    .select({ id: task.id })
    .from(taskEvent)
    .innerJoin(task, eq(task.id, taskEvent.taskId))
    .innerJoin(taskState, eq(taskState.taskId, task.id))
    .where(
      and(
        eq(taskEvent.id, job.eventId!),
        eq(task.boardId, job.boardId),
        eq(task.projectId, job.projectId),
        isNull(task.cancelledAt),
        job.topic === "question"
          ? and(
              eq(taskEvent.kind, "question"),
              eq(taskState.latestEventId, job.eventId!),
              eq(taskState.status, "waiting_for_input"),
            )
          : job.topic === "completion"
            ? eq(taskEvent.kind, "complete")
            : and(eq(taskEvent.kind, "claim"), isNotNull(task.scheduleId)),
        channelEnabled(db, userId, "email", "all", taskEvent.occurredAt),
      ),
    );
  const [consentRows, [recipient], [source]] = await db.batch([
    acceptedQuery(db, { userId }),
    recipients,
    sources,
  ]);
  if (!isAccepted(consentRows) || !recipient || !source) return;
  return notice(recipient.email, taskBody(source.id), sql`${exists(recipients)} AND ${exists(sources)}`);
}
