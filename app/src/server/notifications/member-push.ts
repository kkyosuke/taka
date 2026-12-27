import {
  and,
  asc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { TaskDatabase } from "../db/queries.ts";
import { board, project } from "../db/schema/board.ts";
import { pushSubscription as sub, userRestriction } from "../db/schema/operations.ts";
import {
  type memberDeliveryTopics,
  memberPushDelivery as queue,
  projectMember,
  userTaskSnooze,
} from "../db/schema/sharing.ts";
import { task, taskEvent, taskState } from "../db/schema/task.ts";
import { accepted } from "../legal.ts";
import { DAY } from "../schedules/clock.ts";
import type { Actor } from "../tasks/identity.ts";
import { fields, forbidden, value, type Input } from "../tasks/validation.ts";
import { channelEnabled, projectChannelEnabled } from "./preferences.ts";
import { overdueOccurrences, pushTtlSeconds } from "./schedule-push.ts";

type MemberPushTopic = (typeof memberDeliveryTopics)[number];

function unseenEventPush(
  db: TaskDatabase,
  now: number,
  topic: "question" | "completion" | "schedule_start",
) {
  const ownerRestriction = alias(userRestriction, `mp_${topic}_owner_restriction`);
  const memberRestriction = alias(userRestriction, `mp_${topic}_member_restriction`);
  const base = db
    .select({
      id: sql<string>`lower(hex(randomblob(16)))`.as("id"),
      userId: projectMember.userId,
      endpoint: sub.endpoint,
      boardId: task.boardId,
      projectId: projectMember.projectId,
      topic: sql<MemberPushTopic>`${topic}`.as("topic"),
      eventId: taskEvent.id,
      taskId: sql<string | null>`NULL`.as("task_id"),
      dueAt: sql<number>`${taskEvent.occurredAt}`.as("due_at"),
      nextAt: sql<number>`${taskEvent.occurredAt}`.as("next_at"),
      attempts: sql<number>`0`.as("attempts"),
      signalAt: sql<number | null>`NULL`.as("signal_at"),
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
    .innerJoin(sub, eq(sub.userId, projectMember.userId))
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(memberRestriction, eq(memberRestriction.userId, projectMember.userId))
    .leftJoin(queue, and(eq(queue.eventId, taskEvent.id), eq(queue.endpoint, sub.endpoint)))
    .where(
      and(
        isNull(queue.id),
        ne(projectMember.userId, board.ownerId),
        isNull(project.archivedAt),
        isNull(ownerRestriction.userId),
        isNull(memberRestriction.userId),
        isNull(task.cancelledAt),
        gt(taskEvent.occurredAt, new Date(now - DAY)),
        lte(taskEvent.occurredAt, new Date(now)),
        lte(projectMember.joinedAt, taskEvent.occurredAt),
        sql`${sub.registeredAt} <= ${taskEvent.occurredAt}`,
        channelEnabled(db, projectMember.userId, "push", topic, taskEvent.occurredAt),
        projectChannelEnabled(db, projectMember.userId, projectMember.projectId, "push", taskEvent.occurredAt),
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
    .orderBy(asc(taskEvent.occurredAt), asc(taskEvent.sequence), asc(sub.endpoint))
    .limit(20);
}

function unseenOverduePush(db: TaskDatabase, now: number) {
  const slot = overdueOccurrences(db, now);
  const memberRestriction = alias(userRestriction, "mp_overdue_member_restriction");
  return db
    .select({
      id: sql<string>`lower(hex(randomblob(16)))`.as("id"),
      userId: projectMember.userId,
      endpoint: sub.endpoint,
      boardId: slot.boardId,
      projectId: projectMember.projectId,
      topic: sql<MemberPushTopic>`'schedule_overdue'`.as("topic"),
      eventId: sql<string | null>`NULL`.as("event_id"),
      taskId: slot.taskId,
      dueAt: slot.dueAt,
      nextAt: slot.dueAt,
      attempts: sql<number>`0`.as("attempts"),
      signalAt: sql<number | null>`NULL`.as("signal_at"),
    })
    .from(slot)
    .innerJoin(project, and(eq(project.id, slot.projectId), eq(project.boardId, slot.boardId)))
    .innerJoin(
      projectMember,
      and(eq(projectMember.projectId, project.id), eq(projectMember.boardId, project.boardId)),
    )
    .innerJoin(sub, eq(sub.userId, projectMember.userId))
    .leftJoin(memberRestriction, eq(memberRestriction.userId, projectMember.userId))
    .leftJoin(queue, and(eq(queue.taskId, slot.taskId), eq(queue.endpoint, sub.endpoint)))
    .where(
      and(
        isNull(queue.id),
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
        lte(sub.registeredAt, slot.dueAt),
        channelEnabled(db, projectMember.userId, "push", "schedule_overdue", slot.dueAt),
        projectChannelEnabled(db, projectMember.userId, projectMember.projectId, "push", slot.dueAt),
      ),
    )
    .orderBy(asc(slot.dueAt), asc(slot.taskId), asc(sub.endpoint))
    .limit(20);
}

export async function pendingMemberPush(db: TaskDatabase, now: number) {
  const [, , , , , rows] = await db.batch([
    db.delete(queue).where(lte(queue.dueAt, now - DAY - pushTtlSeconds * 1000)),
    db.insert(queue).select(unseenEventPush(db, now, "question")).onConflictDoNothing(),
    db.insert(queue).select(unseenEventPush(db, now, "completion")).onConflictDoNothing(),
    db.insert(queue).select(unseenEventPush(db, now, "schedule_start")).onConflictDoNothing(),
    db.insert(queue).select(unseenOverduePush(db, now)).onConflictDoNothing(),
    db
      .select({ job: queue })
      .from(queue)
      .leftJoin(
        userTaskSnooze,
        and(eq(userTaskSnooze.userId, queue.userId), eq(userTaskSnooze.questionId, queue.eventId)),
      )
      .leftJoin(taskEvent, eq(taskEvent.id, queue.eventId))
      .where(
        and(
          lte(queue.nextAt, now),
          or(
            ne(queue.topic, "question"),
            isNull(userTaskSnooze.until),
            lte(userTaskSnooze.until, new Date(now)),
          ),
        ),
      )
      .orderBy(asc(queue.nextAt), asc(queue.dueAt), asc(taskEvent.sequence), asc(queue.id))
      .limit(5),
  ]);
  return rows.map((row) => ({ job: row.job, userId: row.job.userId }));
}

type Pending = Awaited<ReturnType<typeof pendingMemberPush>>[number];

function eligibleMemberPush(
  db: TaskDatabase,
  scope: SQL | undefined,
  topic: MemberPushTopic,
  now: number,
  taskId?: string | null,
) {
  const ownerRestriction = alias(userRestriction, "mp_elig_owner_restriction");
  const memberRestriction = alias(userRestriction, "mp_elig_member_restriction");
  if (topic === "schedule_overdue") {
    const slot = overdueOccurrences(db, now, taskId ?? undefined);
    return db
      .select({ id: queue.id })
      .from(queue)
      .innerJoin(sub, and(eq(sub.endpoint, queue.endpoint), eq(sub.userId, queue.userId)))
      .innerJoin(slot, and(eq(slot.taskId, queue.taskId), eq(slot.boardId, queue.boardId)))
      .innerJoin(
        project,
        and(eq(project.id, queue.projectId), eq(project.boardId, queue.boardId)),
      )
      .innerJoin(
        projectMember,
        and(
          eq(projectMember.projectId, project.id),
          eq(projectMember.boardId, project.boardId),
          eq(projectMember.userId, queue.userId),
        ),
      )
      .leftJoin(memberRestriction, eq(memberRestriction.userId, queue.userId))
      .where(
        and(
          scope,
          or(
            eq(slot.assignedToOwner, false),
            and(
              eq(slot.assignedUserId, projectMember.userId),
              inArray(projectMember.role, ["admin", "editor"]),
            ),
          ),
          eq(slot.projectId, queue.projectId),
          ne(queue.userId, slot.userId),
          isNull(project.archivedAt),
          isNull(memberRestriction.userId),
          sql`${projectMember.joinedAt} <= ${queue.dueAt}`,
          lte(sub.registeredAt, queue.dueAt),
          channelEnabled(db, queue.userId, "push", "schedule_overdue", queue.dueAt),
          projectChannelEnabled(db, queue.userId, project.id, "push", queue.dueAt),
        ),
      );
  }
  const notSnoozed = notExists(
    db
      .select({ id: userTaskSnooze.questionId })
      .from(userTaskSnooze)
      .where(
        and(
          eq(userTaskSnooze.userId, queue.userId),
          eq(userTaskSnooze.questionId, queue.eventId),
          gt(userTaskSnooze.until, new Date(now)),
        ),
      ),
  );
  return db
    .select({ id: queue.id })
    .from(queue)
    .innerJoin(sub, and(eq(sub.endpoint, queue.endpoint), eq(sub.userId, queue.userId)))
    .innerJoin(board, eq(board.id, queue.boardId))
    .innerJoin(project, and(eq(project.id, queue.projectId), eq(project.boardId, queue.boardId)))
    .innerJoin(
      projectMember,
      and(
        eq(projectMember.projectId, project.id),
        eq(projectMember.boardId, project.boardId),
        eq(projectMember.userId, queue.userId),
      ),
    )
    .innerJoin(taskEvent, eq(taskEvent.id, queue.eventId))
    .innerJoin(task, and(eq(task.id, taskEvent.taskId), eq(task.boardId, queue.boardId)))
    .innerJoin(taskState, eq(taskState.taskId, task.id))
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(memberRestriction, eq(memberRestriction.userId, queue.userId))
    .where(
      and(
        scope,
        eq(task.projectId, queue.projectId),
        ne(queue.userId, board.ownerId),
        isNull(project.archivedAt),
        isNull(ownerRestriction.userId),
        isNull(memberRestriction.userId),
        isNull(task.cancelledAt),
        sql`${projectMember.joinedAt} <= ${queue.dueAt}`,
        lte(sub.registeredAt, queue.dueAt),
        channelEnabled(db, queue.userId, "push", topic, queue.dueAt),
        projectChannelEnabled(db, queue.userId, project.id, "push", queue.dueAt),
        topic === "question"
          ? and(
              eq(taskEvent.kind, "question"),
              eq(taskState.latestEventId, queue.eventId),
              eq(taskState.status, "waiting_for_input"),
              inArray(projectMember.role, ["admin", "editor"]),
              notSnoozed,
            )
          : topic === "completion"
            ? eq(taskEvent.kind, "complete")
            : and(eq(taskEvent.kind, "claim"), isNotNull(task.scheduleId)),
      ),
    );
}

export async function claimMemberPush(
  db: TaskDatabase,
  { job, userId }: Pending,
  now: number,
  onSkip?: () => void,
) {
  const same = and(eq(queue.id, job.id), eq(queue.endpoint, job.endpoint), eq(queue.userId, userId));
  const due = and(same, eq(queue.attempts, job.attempts), lte(queue.nextAt, now));
  const valid = eligibleMemberPush(
    db,
    and(same, gt(queue.dueAt, now - DAY), lte(queue.dueAt, now)),
    job.topic,
    now,
    job.taskId,
  );
  if (await accepted(db, { userId })) {
    // Question pushes use the generic Todo fallback in push-sw.js (same as own-board questions).
    const signalAt = job.topic === "question" ? null : now;
    const [claimed] = await db
      .update(queue)
      .set({ nextAt: null, attempts: job.attempts + 1, signalAt })
      .where(and(due, exists(valid)))
      .returning({ id: queue.id });
    if (claimed) return and(same, eq(queue.attempts, job.attempts + 1));
  }
  const notSnoozed =
    job.topic === "question" && job.eventId
      ? notExists(
          db
            .select({ id: userTaskSnooze.questionId })
            .from(userTaskSnooze)
            .where(
              and(
                eq(userTaskSnooze.userId, userId),
                eq(userTaskSnooze.questionId, job.eventId),
                gt(userTaskSnooze.until, new Date(now)),
              ),
            ),
        )
      : undefined;
  const [cleared] = await db.update(queue).set({ nextAt: null }).where(and(due, notSnoozed)).returning({ id: queue.id });
  if (cleared) onSkip?.();
}

export async function takeMemberPushNotice(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  now = Date.now(),
) {
  if (!actor.userId) forbidden();
  fields(input, "endpoint");
  const endpoint = value(input.endpoint, 2048);
  const ownerRestriction = alias(userRestriction, "mp_take_owner_restriction");
  const memberRestriction = alias(userRestriction, "mp_take_member_restriction");
  const slot = overdueOccurrences(db, now);
  const pending = db
    .select({ id: queue.id })
    .from(queue)
    .innerJoin(sub, and(eq(sub.endpoint, queue.endpoint), eq(sub.userId, queue.userId)))
    .innerJoin(board, eq(board.id, queue.boardId))
    .innerJoin(project, and(eq(project.id, queue.projectId), eq(project.boardId, queue.boardId)))
    .innerJoin(
      projectMember,
      and(
        eq(projectMember.projectId, project.id),
        eq(projectMember.boardId, project.boardId),
        eq(projectMember.userId, queue.userId),
      ),
    )
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(memberRestriction, eq(memberRestriction.userId, queue.userId))
    .leftJoin(taskEvent, eq(taskEvent.id, queue.eventId))
    .leftJoin(task, and(eq(task.id, taskEvent.taskId), eq(task.boardId, queue.boardId)))
    .leftJoin(slot, and(eq(slot.taskId, queue.taskId), eq(slot.boardId, queue.boardId)))
    .where(
      and(
        eq(queue.userId, actor.userId),
        eq(queue.endpoint, endpoint),
        ne(queue.topic, "question"),
        gte(queue.signalAt, now - pushTtlSeconds * 1000),
        lte(queue.signalAt, now),
        ne(queue.userId, board.ownerId),
        isNull(project.archivedAt),
        isNull(ownerRestriction.userId),
        isNull(memberRestriction.userId),
        sql`${projectMember.joinedAt} <= ${queue.dueAt}`,
        lte(sub.registeredAt, queue.dueAt),
        projectChannelEnabled(db, queue.userId, project.id, "push", queue.dueAt),
        or(
          and(
            eq(queue.topic, "schedule_overdue"),
            isNotNull(slot.taskId),
            or(
              eq(slot.assignedToOwner, false),
              and(
                eq(slot.assignedUserId, projectMember.userId),
                inArray(projectMember.role, ["admin", "editor"]),
              ),
            ),
            eq(slot.projectId, queue.projectId),
            channelEnabled(db, queue.userId, "push", "schedule_overdue", queue.dueAt),
          ),
          and(
            eq(queue.topic, "completion"),
            eq(task.projectId, queue.projectId),
            isNull(task.cancelledAt),
            eq(taskEvent.kind, "complete"),
            channelEnabled(db, queue.userId, "push", "completion", queue.dueAt),
          ),
          and(
            eq(queue.topic, "schedule_start"),
            eq(task.projectId, queue.projectId),
            isNull(task.cancelledAt),
            eq(taskEvent.kind, "claim"),
            isNotNull(task.scheduleId),
            channelEnabled(db, queue.userId, "push", "schedule_start", queue.dueAt),
          ),
        ),
      ),
    )
    .orderBy(asc(queue.signalAt), asc(queue.dueAt), asc(taskEvent.sequence), asc(queue.id))
    .limit(1);

  const [taken] = await db
    .update(queue)
    .set({ signalAt: null })
    .where(eq(queue.id, pending))
    .returning({
      topic: queue.topic,
      taskId: queue.taskId,
      eventTaskId: sql<string | null>`(SELECT task_id FROM task_event WHERE id = ${queue.eventId})`,
    });
  if (!taken) return null;
  if (taken.topic === "schedule_overdue" && taken.taskId) {
    const [row] = await db
      .select({ assignedToOwner: task.assignedToOwner, scheduleId: task.scheduleId })
      .from(task)
      .where(eq(task.id, taken.taskId));
    return {
      kind: "overdue" as const,
      taskId: taken.taskId,
      ...(row?.assignedToOwner ? { assignedToOwner: true as const } : {}),
      ...(row && row.scheduleId === null ? { oneOff: true as const } : {}),
    };
  }
  if ((taken.topic === "completion" || taken.topic === "schedule_start") && taken.eventTaskId) {
    return { kind: "event" as const, topic: taken.topic, taskId: taken.eventTaskId };
  }
  return null;
}
