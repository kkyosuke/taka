import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { memberDisplayName, type ProjectAccessRole } from "../../shared/sharing.ts";
import { inJsonArray, type TaskDatabase } from "../db/queries.ts";
import { user } from "../db/schema/auth.ts";
import { board, project } from "../db/schema/board.ts";
import {
  mentionEmailDelivery,
  mentionPushDelivery,
  taskMemo,
  taskMemoRead,
} from "../db/schema/memo.ts";
import { pushSubscription, userRestriction } from "../db/schema/operations.ts";
import { projectMember } from "../db/schema/sharing.ts";
import { task } from "../db/schema/task.ts";
import { mentionChannelEnabled, projectChannelEnabled } from "../notifications/preferences.ts";
import { resolveUserDisplayNames } from "./access.ts";
import type { Actor } from "./identity.ts";
import { bad, fields, forbidden, missing, TaskError, value, type Input } from "./validation.ts";

const MAX_MEMO_LENGTH = 2000;
const MAX_MEMO_LIST = 200;
const MAX_EXPLICIT_MENTIONS = 50;

export type TaskMemoMember = Readonly<{
  userId: string;
  name: string;
  role: ProjectAccessRole;
  isSelf: boolean;
}>;

export type TaskMemoItem = Readonly<{
  id: string;
  taskId: string;
  authorUserId: string;
  authorName: string;
  authorRole: ProjectAccessRole | null;
  isMine: boolean;
  body: string;
  mentionUserIds: string[];
  mentionAll: boolean;
  mentionsMe: boolean;
  createdAt: string;
}>;

type MemoContext = Readonly<{
  taskId: string;
  boardId: string;
  projectId: string | null;
  ownerId: string;
  role: ProjectAccessRole;
  isShared: boolean;
  archived: boolean;
  cancelled: boolean;
  canPost: boolean;
}>;

async function resolveTaskMemoContext(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
): Promise<MemoContext> {
  if (!actor.userId) forbidden();
  const ownerRestriction = alias(userRestriction, "memo_owner_restriction");
  const [row] = await db
    .select({
      taskId: task.id,
      boardId: task.boardId,
      projectId: task.projectId,
      cancelledAt: task.cancelledAt,
      ownerId: board.ownerId,
      ownerRestricted: ownerRestriction.userId,
      projectFound: project.id,
      projectArchivedAt: project.archivedAt,
      memberRole: projectMember.role,
      memberCount: sql<number>`CASE WHEN ${task.projectId} IS NULL THEN 0 ELSE (SELECT count(*) FROM project_member pm WHERE pm.project_id = ${task.projectId} AND pm.board_id = ${task.boardId}) END`.as("member_count"),
    })
    .from(task)
    .innerJoin(board, eq(board.id, task.boardId))
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(
      project,
      and(eq(project.id, task.projectId), eq(project.boardId, task.boardId)),
    )
    .leftJoin(
      projectMember,
      and(
        eq(projectMember.projectId, task.projectId),
        eq(projectMember.boardId, task.boardId),
        eq(projectMember.userId, actor.userId),
      ),
    )
    .where(eq(task.id, taskId))
    .limit(1);

  if (!row || row.ownerRestricted) missing();
  if (row.boardId === actor.boardId && row.ownerId === actor.userId) {
    const archived = Boolean(row.projectArchivedAt);
    const isShared = Boolean(row.projectId && row.projectFound && Number(row.memberCount) > 0);
    return {
      taskId: row.taskId,
      boardId: row.boardId,
      projectId: row.projectId,
      ownerId: row.ownerId,
      role: "owner",
      isShared,
      archived,
      cancelled: Boolean(row.cancelledAt),
      canPost: isShared && !archived,
    };
  }
  if (!row.projectId || !row.projectFound || row.projectArchivedAt || !row.memberRole) {
    missing();
  }
  return {
    taskId: row.taskId,
    boardId: row.boardId,
    projectId: row.projectId,
    ownerId: row.ownerId,
    role: row.memberRole,
    isShared: true,
    archived: false,
    cancelled: Boolean(row.cancelledAt),
    // Owner, admin, editor, and viewer can all post memos on active shared projects.
    canPost: true,
  };
}

async function loadProjectMemoMembers(
  db: TaskDatabase,
  boardId: string,
  projectId: string,
  ownerId: string,
  currentUserId: string,
): Promise<TaskMemoMember[]> {
  const [ownerRows, memberRows] = await db.batch([
    db
      .select({
        userId: user.id,
        name: user.name,
        email: user.email,
      })
      .from(user)
      .leftJoin(userRestriction, eq(userRestriction.userId, user.id))
      .where(and(eq(user.id, ownerId), isNull(userRestriction.userId)))
      .limit(1),
    db
      .select({
        userId: projectMember.userId,
        role: projectMember.role,
        name: user.name,
        email: user.email,
      })
      .from(projectMember)
      .innerJoin(user, eq(user.id, projectMember.userId))
      .leftJoin(userRestriction, eq(userRestriction.userId, projectMember.userId))
      .where(
        and(
          eq(projectMember.boardId, boardId),
          eq(projectMember.projectId, projectId),
          isNull(userRestriction.userId),
        ),
      )
      .orderBy(asc(projectMember.joinedAt), asc(projectMember.userId)),
  ]);
  const members: TaskMemoMember[] = [];
  const owner = ownerRows[0];
  if (owner) {
    members.push({
      userId: owner.userId,
      name: memberDisplayName(owner.name, owner.email, "所有者"),
      role: "owner",
      isSelf: owner.userId === currentUserId,
    });
  }
  for (const row of memberRows) {
    if (row.userId === ownerId) continue;
    members.push({
      userId: row.userId,
      name: memberDisplayName(row.name, row.email, "メンバー"),
      role: row.role,
      isSelf: row.userId === currentUserId,
    });
  }
  return members;
}

const asciiIdentChar = /[0-9A-Za-z_-]/;
const emailLocalChar = /[0-9A-Za-z_.-]/;

function matchesTokenAt(text: string, atIndex: number, token: string): boolean {
  if (atIndex > 0 && emailLocalChar.test(text[atIndex - 1]!)) return false;
  const start = atIndex + 1;
  const end = start + token.length;
  if (end > text.length || text.slice(start, end) !== token) return false;
  if (end < text.length && asciiIdentChar.test(token[token.length - 1]!) && asciiIdentChar.test(text[end]!)) {
    return false;
  }
  return true;
}

// Resolves valid project member mention targets from explicit IDs/flags plus `@name` / `@全員` tokens.
// Strictly excludes the author so self-mentions never enqueue notifications.
export function resolveMemoMentions(
  body: string,
  members: readonly Pick<TaskMemoMember, "userId" | "name">[],
  authorUserId: string,
  explicitMentionUserIds?: readonly string[],
  explicitMentionAll = false,
): { mentionAll: boolean; mentionUserIds: string[]; notifyUserIds: string[] } {
  const memberIds = new Set(members.map((m) => m.userId));
  const mentioned = new Set<string>();
  for (const id of explicitMentionUserIds ?? []) {
    if (memberIds.has(id) && id !== authorUserId) mentioned.add(id);
  }
  let mentionAll = Boolean(explicitMentionAll);
  const sortedMembers = [...members]
    .filter((m) => m.name.length > 0)
    .sort((a, b) => b.name.length - a.name.length || a.userId.localeCompare(b.userId));

  let cursor = 0;
  while (cursor < body.length) {
    const atIndex = body.indexOf("@", cursor);
    if (atIndex < 0) break;
    if (matchesTokenAt(body, atIndex, "全員")) {
      mentionAll = true;
      cursor = atIndex + 1 + "全員".length;
      continue;
    }
    let matchedLen = 0;
    for (const member of sortedMembers) {
      if (matchesTokenAt(body, atIndex, member.name)) {
        if (member.userId !== authorUserId) mentioned.add(member.userId);
        matchedLen = member.name.length;
        break;
      }
    }
    cursor = atIndex + 1 + matchedLen;
  }

  const mentionUserIds = [...mentioned].sort();
  const notifyUserIds = mentionAll
    ? members.map((m) => m.userId).filter((id) => id !== authorUserId).sort()
    : mentionUserIds;
  return { mentionAll, mentionUserIds, notifyUserIds };
}

function parseExplicitMentions(input: Input): {
  mentionUserIds: string[] | undefined;
  mentionAll: boolean;
} {
  let mentionUserIds: string[] | undefined;
  if (input.mentionUserIds !== undefined) {
    if (
      !Array.isArray(input.mentionUserIds) ||
      input.mentionUserIds.length > MAX_EXPLICIT_MENTIONS ||
      input.mentionUserIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 128)
    ) {
      bad("メンション対象の指定を確認してください。");
    }
    mentionUserIds = input.mentionUserIds.map((id) => (id as string).trim());
  }
  if (input.mentionAll !== undefined && typeof input.mentionAll !== "boolean") {
    bad("全員メンションの指定を確認してください。");
  }
  return {
    mentionUserIds,
    mentionAll: input.mentionAll === true,
  };
}

export async function listTaskMemos(db: TaskDatabase, actor: Actor, taskId: string) {
  const ctx = await resolveTaskMemoContext(db, actor, taskId);
  if (!ctx.projectId || (!ctx.isShared && !ctx.archived)) {
    return {
      isShared: false,
      canPost: false,
      archived: ctx.archived,
      unreadCount: 0,
      unreadMentionCount: 0,
      lastReadAt: null as string | null,
      members: [] as TaskMemoMember[],
      memos: [] as TaskMemoItem[],
    };
  }
  const [members, memoRows, readRows] = await Promise.all([
    loadProjectMemoMembers(db, ctx.boardId, ctx.projectId, ctx.ownerId, actor.userId!),
    db
      .select()
      .from(taskMemo)
      .where(and(eq(taskMemo.boardId, ctx.boardId), eq(taskMemo.taskId, ctx.taskId)))
      .orderBy(asc(taskMemo.createdAt), asc(taskMemo.id))
      .limit(MAX_MEMO_LIST),
    db
      .select({ readAt: taskMemoRead.readAt })
      .from(taskMemoRead)
      .where(and(eq(taskMemoRead.userId, actor.userId!), eq(taskMemoRead.taskId, ctx.taskId)))
      .limit(1),
  ]);
  const memberById = new Map(members.map((m) => [m.userId, m]));
  const missingAuthors = memoRows
    .map((m) => m.authorUserId)
    .filter((id) => !memberById.has(id));
  const fallbackNames = missingAuthors.length
    ? await resolveUserDisplayNames(db, missingAuthors)
    : new Map<string, string>();
  const lastReadMs = readRows[0]?.readAt ? readRows[0].readAt.getTime() : 0;
  let unreadCount = 0;
  let unreadMentionCount = 0;
  const memos: TaskMemoItem[] = memoRows.map((row) => {
    const member = memberById.get(row.authorUserId);
    const mentionUserIds = Array.isArray(row.mentionUserIds) ? row.mentionUserIds : [];
    const isMine = row.authorUserId === actor.userId;
    const mentionsMe =
      !isMine && (row.mentionAll || mentionUserIds.includes(actor.userId!));
    const createdMs = row.createdAt.getTime();
    if (!isMine && createdMs > lastReadMs) {
      unreadCount++;
      if (mentionsMe) unreadMentionCount++;
    }
    return {
      id: row.id,
      taskId: row.taskId,
      authorUserId: row.authorUserId,
      authorName: member?.name ?? fallbackNames.get(row.authorUserId) ?? "メンバー",
      authorRole: member?.role ?? null,
      isMine,
      body: row.body,
      mentionUserIds,
      mentionAll: row.mentionAll,
      mentionsMe,
      createdAt: row.createdAt.toISOString(),
    };
  });
  return {
    isShared: ctx.isShared || memos.length > 0,
    canPost: ctx.canPost,
    archived: ctx.archived,
    unreadCount,
    unreadMentionCount,
    lastReadAt: readRows[0]?.readAt ? readRows[0].readAt.toISOString() : null,
    members,
    memos,
  };
}

export async function createTaskMemo(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  input: Input,
  now = Date.now(),
) {
  if (!actor.userId) forbidden();
  fields(input, "body", "mentionUserIds", "mentionAll");
  const body = value(input.body, MAX_MEMO_LENGTH);
  const explicit = parseExplicitMentions(input);
  const ctx = await resolveTaskMemoContext(db, actor, taskId);
  if (!ctx.isShared) {
    throw new TaskError(403, "共有プロジェクトのタスクでのみチームメモを投稿できます。");
  }
  if (ctx.archived || !ctx.canPost || !ctx.projectId) {
    throw new TaskError(403, "アーカイブされたプロジェクトにはチームメモを投稿できません。");
  }

  const members = await loadProjectMemoMembers(
    db,
    ctx.boardId,
    ctx.projectId,
    ctx.ownerId,
    actor.userId,
  );
  const { mentionAll, mentionUserIds, notifyUserIds } = resolveMemoMentions(
    body,
    members,
    actor.userId,
    explicit.mentionUserIds,
    explicit.mentionAll,
  );

  const memoId = randomUUID();
  const mentionsJson = JSON.stringify(mentionUserIds);
  // Atomically re-verify task/project membership, active sharing, and unarchived status inside INSERT.
  const [inserted] = await db
    .insert(taskMemo)
    .select(
      db
        .select({
          id: sql<string>`${memoId}`.as("id"),
          boardId: task.boardId,
          taskId: task.id,
          projectId: project.id,
          authorUserId: sql<string>`${actor.userId}`.as("author_user_id"),
          body: sql<string>`${body}`.as("body"),
          mentionUserIds: sql<string[]>`${mentionsJson}`.as("mention_user_ids"),
          mentionAll: sql<boolean>`${mentionAll ? 1 : 0}`.as("mention_all"),
          createdAt: sql<Date>`${now}`.as("created_at"),
        })
        .from(task)
        .innerJoin(board, eq(board.id, task.boardId))
        .innerJoin(
          project,
          and(eq(project.id, task.projectId), eq(project.boardId, task.boardId)),
        )
        .where(
          and(
            eq(task.id, ctx.taskId),
            eq(task.boardId, ctx.boardId),
            eq(task.projectId, ctx.projectId),
            isNull(project.archivedAt),
            sql`NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${board.ownerId})`,
            sql`NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${actor.userId})`,
            sql`EXISTS (
              SELECT 1 FROM project_member pm
              WHERE pm.project_id = ${project.id} AND pm.board_id = ${project.boardId}
            )`,
            sql`(
              ${board.ownerId} = ${actor.userId}
              OR EXISTS (
                SELECT 1 FROM project_member pm
                WHERE pm.project_id = ${project.id}
                  AND pm.board_id = ${project.boardId}
                  AND pm.user_id = ${actor.userId}
              )
            )`,
          ),
        ),
    )
    .returning({ id: taskMemo.id });

  if (!inserted) {
    throw new TaskError(403, "共有プロジェクトのアクティブなメンバーのみチームメモを投稿できます。");
  }

  const readUpsert = db
    .insert(taskMemoRead)
    .values({ userId: actor.userId, taskId: ctx.taskId, readAt: new Date(now) })
    .onConflictDoUpdate({
      target: [taskMemoRead.userId, taskMemoRead.taskId],
      set: { readAt: sql`MAX(${taskMemoRead.readAt}, ${now})` },
    });

  if (!ctx.cancelled && notifyUserIds.length > 0) {
    const emailSelect = db
      .select({
        id: sql<string>`lower(hex(randomblob(16)))`.as("id"),
        memoId: sql<string>`${memoId}`.as("memo_id"),
        userId: user.id,
        boardId: sql<string>`${ctx.boardId}`.as("board_id"),
        projectId: sql<string>`${ctx.projectId}`.as("project_id"),
        taskId: sql<string>`${ctx.taskId}`.as("task_id"),
        dueAt: sql<number>`${now}`.as("due_at"),
        status: sql<"pending">`'pending'`.as("status"),
        attempts: sql<number>`0`.as("attempts"),
        firstAttemptAt: sql<Date | null>`NULL`.as("first_attempt_at"),
        nextAttemptAt: sql<Date>`${now}`.as("next_attempt_at"),
      })
      .from(user)
      .leftJoin(userRestriction, eq(userRestriction.userId, user.id))
      .where(
        and(
          inJsonArray(user.id, notifyUserIds),
          isNull(userRestriction.userId),
          mentionChannelEnabled(db, user.id, "email", now),
          projectChannelEnabled(db, user.id, sql`${ctx.projectId}`, "email", now),
        ),
      );

    const pushSelect = db
      .select({
        id: sql<string>`lower(hex(randomblob(16)))`.as("id"),
        memoId: sql<string>`${memoId}`.as("memo_id"),
        userId: pushSubscription.userId,
        endpoint: pushSubscription.endpoint,
        boardId: sql<string>`${ctx.boardId}`.as("board_id"),
        projectId: sql<string>`${ctx.projectId}`.as("project_id"),
        taskId: sql<string>`${ctx.taskId}`.as("task_id"),
        dueAt: sql<number>`${now}`.as("due_at"),
        nextAt: sql<number | null>`${now}`.as("next_at"),
        attempts: sql<number>`0`.as("attempts"),
        signalAt: sql<number | null>`NULL`.as("signal_at"),
      })
      .from(pushSubscription)
      .leftJoin(userRestriction, eq(userRestriction.userId, pushSubscription.userId))
      .where(
        and(
          inJsonArray(pushSubscription.userId, notifyUserIds),
          isNull(userRestriction.userId),
          lte(pushSubscription.registeredAt, now),
          mentionChannelEnabled(db, pushSubscription.userId, "push", now),
          projectChannelEnabled(db, pushSubscription.userId, sql`${ctx.projectId}`, "push", now),
        ),
      );

    await db.batch([
      readUpsert,
      db.insert(mentionEmailDelivery).select(emailSelect).onConflictDoNothing(),
      db.insert(mentionPushDelivery).select(pushSelect).onConflictDoNothing(),
    ]);
  } else {
    await readUpsert;
  }

  const author = members.find((m) => m.userId === actor.userId);
  const memo: TaskMemoItem = {
    id: memoId,
    taskId: ctx.taskId,
    authorUserId: actor.userId,
    authorName: author?.name ?? "あなた",
    authorRole: author?.role ?? ctx.role,
    isMine: true,
    body,
    mentionUserIds,
    mentionAll,
    mentionsMe: false,
    createdAt: new Date(now).toISOString(),
  };
  return { memo, members };
}

export async function markTaskMemosRead(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  now = Date.now(),
) {
  const ctx = await resolveTaskMemoContext(db, actor, taskId);
  await db
    .insert(taskMemoRead)
    .values({ userId: actor.userId!, taskId: ctx.taskId, readAt: new Date(now) })
    .onConflictDoUpdate({
      target: [taskMemoRead.userId, taskMemoRead.taskId],
      set: { readAt: sql`MAX(${taskMemoRead.readAt}, ${now})` },
    });
  return { ok: true, readAt: new Date(now).toISOString() };
}
