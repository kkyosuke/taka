import {
  and,
  asc,
  eq,
  exists,
  gt,
  gte,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { TaskDatabase } from "../db/queries.ts";
import { board, project } from "../db/schema/board.ts";
import { mentionPushDelivery as queue, taskMemo } from "../db/schema/memo.ts";
import { pushSubscription as sub, userRestriction } from "../db/schema/operations.ts";
import { projectMember } from "../db/schema/sharing.ts";
import { task } from "../db/schema/task.ts";
import { accepted } from "../legal.ts";
import { DAY } from "../schedules/clock.ts";
import type { Actor } from "../tasks/identity.ts";
import { fields, forbidden, value, type Input } from "../tasks/validation.ts";
import { mentionChannelEnabled, projectChannelEnabled } from "./preferences.ts";
import { pushTtlSeconds } from "./schedule-push.ts";

export async function pendingMentionPush(db: TaskDatabase, now: number) {
  const [, rows] = await db.batch([
    db.delete(queue).where(lte(queue.dueAt, now - DAY - pushTtlSeconds * 1000)),
    db
      .select({ job: queue })
      .from(queue)
      .where(lte(queue.nextAt, now))
      .orderBy(asc(queue.nextAt), asc(queue.dueAt), asc(queue.id))
      .limit(5),
  ]);
  return rows.map((row) => ({ job: row.job, userId: row.job.userId }));
}

type Pending = Awaited<ReturnType<typeof pendingMentionPush>>[number];

function eligibleMentionPush(db: TaskDatabase, scope: SQL | undefined) {
  const ownerRestriction = alias(userRestriction, "mnp_elig_owner_restriction");
  const recipientRestriction = alias(userRestriction, "mnp_elig_recipient_restriction");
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
    eq(board.ownerId, queue.userId),
    exists(
      db
        .select({ one: sql`1` })
        .from(projectMember)
        .where(
          and(
            eq(projectMember.projectId, project.id),
            eq(projectMember.boardId, project.boardId),
            eq(projectMember.userId, queue.userId),
            sql`${projectMember.joinedAt} <= ${queue.dueAt}`,
          ),
        ),
    ),
  );
  return db
    .select({ id: queue.id })
    .from(queue)
    .innerJoin(sub, and(eq(sub.endpoint, queue.endpoint), eq(sub.userId, queue.userId)))
    .innerJoin(board, eq(board.id, queue.boardId))
    .innerJoin(project, and(eq(project.id, queue.projectId), eq(project.boardId, queue.boardId)))
    .innerJoin(taskMemo, eq(taskMemo.id, queue.memoId))
    .innerJoin(task, and(eq(task.id, queue.taskId), eq(task.boardId, queue.boardId)))
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(recipientRestriction, eq(recipientRestriction.userId, queue.userId))
    .where(
      and(
        scope,
        eq(taskMemo.boardId, queue.boardId),
        eq(taskMemo.projectId, queue.projectId),
        eq(taskMemo.taskId, queue.taskId),
        ne(taskMemo.authorUserId, queue.userId),
        eq(task.projectId, queue.projectId),
        isNull(project.archivedAt),
        isNull(task.cancelledAt),
        isNull(ownerRestriction.userId),
        isNull(recipientRestriction.userId),
        hasSharedMember,
        recipientInProject,
        lte(sub.registeredAt, queue.dueAt),
        mentionChannelEnabled(db, queue.userId, "push", queue.dueAt),
        projectChannelEnabled(db, queue.userId, project.id, "push", queue.dueAt),
      ),
    );
}

export async function claimMentionPush(
  db: TaskDatabase,
  { job, userId }: Pending,
  now: number,
  onSkip?: () => void,
) {
  const same = and(eq(queue.id, job.id), eq(queue.endpoint, job.endpoint), eq(queue.userId, userId));
  const due = and(same, eq(queue.attempts, job.attempts), lte(queue.nextAt, now));
  const valid = eligibleMentionPush(db, and(same, gt(queue.dueAt, now - DAY), lte(queue.dueAt, now)));
  if (await accepted(db, { userId })) {
    const [claimed] = await db
      .update(queue)
      .set({ nextAt: null, attempts: job.attempts + 1, signalAt: now })
      .where(and(due, exists(valid)))
      .returning({ id: queue.id });
    if (claimed) return and(same, eq(queue.attempts, job.attempts + 1));
  }
  const [cleared] = await db
    .update(queue)
    .set({ nextAt: null })
    .where(due)
    .returning({ id: queue.id });
  if (cleared) onSkip?.();
}

export async function takeMentionPushNotice(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  now = Date.now(),
) {
  if (!actor.userId) forbidden();
  fields(input, "endpoint");
  const endpoint = value(input.endpoint, 2048);
  const pending = eligibleMentionPush(
    db,
    and(
      eq(queue.userId, actor.userId),
      eq(queue.endpoint, endpoint),
      gte(queue.signalAt, now - pushTtlSeconds * 1000),
      lte(queue.signalAt, now),
    ),
  )
    .orderBy(asc(queue.signalAt), asc(queue.dueAt), asc(queue.id))
    .limit(1);

  const [taken] = await db
    .update(queue)
    .set({ signalAt: null })
    .where(eq(queue.id, pending))
    .returning({ taskId: queue.taskId });
  if (!taken) return null;
  return { topic: "mention" as const, taskId: taken.taskId };
}
