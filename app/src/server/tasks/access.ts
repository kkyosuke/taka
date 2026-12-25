import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { memberDisplayName, type ProjectAccessRole, type ProjectMemberRole } from "../../shared/sharing.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { user } from "../db/schema/auth.ts";
import { board, project } from "../db/schema/board.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { projectMember, projectMemberPreference } from "../db/schema/sharing.ts";
import { task } from "../db/schema/task.ts";
import type { Actor } from "./identity.ts";

export type SharedProjectAccess = Readonly<{
  projectId: string;
  boardId: string;
  role: ProjectMemberRole;
  ownerId: string;
  showInTodo: boolean;
  emailEnabled: boolean;
  pushEnabled: boolean;
}>;

export type ProjectAccess = Readonly<{
  projectId: string;
  boardId: string;
  ownerId: string;
  role: ProjectAccessRole;
}>;

export type TaskAccess = Readonly<{
  taskId: string;
  boardId: string;
  projectId: string | null;
  ownerId: string;
  role: ProjectAccessRole;
}>;

// Batchable query listing active shared projects the user has joined
// (excluding archived projects and restricted owners).
export function listUserSharedProjectsQuery(db: TaskDatabase, userId: string) {
  return db
    .select({
      projectId: projectMember.projectId,
      boardId: projectMember.boardId,
      role: projectMember.role,
      ownerId: board.ownerId,
      showInTodo: projectMemberPreference.showInTodo,
      emailEnabled: projectMemberPreference.emailEnabled,
      pushEnabled: projectMemberPreference.pushEnabled,
    })
    .from(projectMember)
    .innerJoin(
      project,
      and(
        eq(project.id, projectMember.projectId),
        eq(project.boardId, projectMember.boardId),
      ),
    )
    .innerJoin(board, eq(board.id, project.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .leftJoin(
      projectMemberPreference,
      and(
        eq(projectMemberPreference.projectId, projectMember.projectId),
        eq(projectMemberPreference.userId, projectMember.userId),
      ),
    )
    .where(
      and(
        eq(projectMember.userId, userId),
        ne(board.ownerId, userId),
        isNull(project.archivedAt),
        isNull(userRestriction.userId),
      ),
    )
    .orderBy(asc(projectMember.joinedAt), asc(projectMember.projectId));
}

type SharedProjectRow = Awaited<ReturnType<typeof listUserSharedProjectsQuery>>[number];

export function hydrateSharedProjects(
  rows: readonly SharedProjectRow[],
): SharedProjectAccess[] {
  return rows.map((row) => ({
    projectId: row.projectId,
    boardId: row.boardId,
    role: row.role,
    ownerId: row.ownerId,
    showInTodo: row.role !== "viewer" && (row.showInTodo ?? true),
    emailEnabled: row.emailEnabled ?? true,
    pushEnabled: row.pushEnabled ?? true,
  }));
}

export async function listUserSharedProjects(
  db: TaskDatabase,
  userId: string,
): Promise<SharedProjectAccess[]> {
  return hydrateSharedProjects(await listUserSharedProjectsQuery(db, userId));
}

// Resolves the actor's live access role for a single non-archived project.
export async function resolveProjectAccess(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
): Promise<ProjectAccess | null> {
  if (!actor.userId) {
    const [row] = await db
      .select({
        projectId: project.id,
        boardId: project.boardId,
        ownerId: board.ownerId,
      })
      .from(project)
      .innerJoin(board, eq(board.id, project.boardId))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .where(
        and(
          eq(project.id, projectId),
          eq(project.boardId, actor.boardId),
          isNull(project.archivedAt),
          isNull(userRestriction.userId),
        ),
      )
      .limit(1);
    return row ? { ...row, role: "owner" } : null;
  }

  const [row] = await db
    .select({
      projectId: project.id,
      boardId: project.boardId,
      ownerId: board.ownerId,
      memberRole: projectMember.role,
    })
    .from(project)
    .innerJoin(board, eq(board.id, project.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .leftJoin(
      projectMember,
      and(
        eq(projectMember.projectId, project.id),
        eq(projectMember.boardId, project.boardId),
        eq(projectMember.userId, actor.userId),
      ),
    )
    .where(
      and(
        eq(project.id, projectId),
        isNull(project.archivedAt),
        isNull(userRestriction.userId),
      ),
    )
    .limit(1);

  if (!row) return null;
  if (row.boardId === actor.boardId && row.ownerId === actor.userId) {
    return {
      projectId: row.projectId,
      boardId: row.boardId,
      ownerId: row.ownerId,
      role: "owner",
    };
  }
  if (!row.memberRole) return null;
  return {
    projectId: row.projectId,
    boardId: row.boardId,
    ownerId: row.ownerId,
    role: row.memberRole,
  };
}

// Resolves the actor's live access role for a single task (own board or joined active project).
export async function resolveTaskAccess(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
): Promise<TaskAccess | null> {
  if (!actor.userId) {
    const [row] = await db
      .select({
        taskId: task.id,
        boardId: task.boardId,
        projectId: task.projectId,
        ownerId: board.ownerId,
      })
      .from(task)
      .innerJoin(board, eq(board.id, task.boardId))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .where(
        and(
          eq(task.id, taskId),
          eq(task.boardId, actor.boardId),
          isNull(userRestriction.userId),
        ),
      )
      .limit(1);
    return row ? { ...row, role: "owner" } : null;
  }

  const [row] = await db
    .select({
      taskId: task.id,
      boardId: task.boardId,
      projectId: task.projectId,
      ownerId: board.ownerId,
      projectFound: project.id,
      projectArchivedAt: project.archivedAt,
      memberRole: projectMember.role,
    })
    .from(task)
    .innerJoin(board, eq(board.id, task.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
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
    .where(and(eq(task.id, taskId), isNull(userRestriction.userId)))
    .limit(1);

  if (!row) return null;
  if (row.boardId === actor.boardId && row.ownerId === actor.userId) {
    return {
      taskId: row.taskId,
      boardId: row.boardId,
      projectId: row.projectId,
      ownerId: row.ownerId,
      role: "owner",
    };
  }
  if (!row.projectId || !row.projectFound || row.projectArchivedAt || !row.memberRole) {
    return null;
  }
  return {
    taskId: row.taskId,
    boardId: row.boardId,
    projectId: row.projectId,
    ownerId: row.ownerId,
    role: row.memberRole,
  };
}

// Preserves the exact single-board indexed SQL predicate when no shared projects exist,
// and keeps SQLite index usage (task_board_* / task_project_idx) when shared projects are present.
export function accessibleTaskPredicate(
  actor: Actor,
  shared: readonly SharedProjectAccess[],
): SQL {
  if (!shared.length) return eq(task.boardId, actor.boardId);
  const boardIds = [...new Set([actor.boardId, ...shared.map((s) => s.boardId)])];
  const projectIds = shared.map((s) => s.projectId);
  return and(
    inArray(task.boardId, boardIds),
    or(eq(task.boardId, actor.boardId), inArray(task.projectId, projectIds)),
  )!;
}

export function accessibleBoardIds(
  boardId: string,
  shared: readonly SharedProjectAccess[],
): string[] {
  if (!shared.length) return [boardId];
  return [...new Set([boardId, ...shared.map((s) => s.boardId)])];
}

// SQL guard re-verifying inside a write statement that actor.userId is either the
// project's board owner or an active admin member, and neither owner nor actor is restricted.
export function projectManageGuardSql(userId: string): SQL {
  return sql`${project.archivedAt} IS NULL
    AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${board.ownerId})
    AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${userId})
    AND (
      ${board.ownerId} = ${userId}
      OR EXISTS (
        SELECT 1 FROM project_member pm
        WHERE pm.project_id = ${project.id}
          AND pm.board_id = ${project.boardId}
          AND pm.user_id = ${userId}
          AND pm.role = 'admin'
      )
    )`;
}

// SQL guard re-verifying inside a write statement that actor.userId can edit tasks in the project.
export function projectEditGuardSql(userId: string): SQL {
  return sql`${project.archivedAt} IS NULL
    AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${board.ownerId})
    AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${userId})
    AND (
      ${board.ownerId} = ${userId}
      OR EXISTS (
        SELECT 1 FROM project_member pm
        WHERE pm.project_id = ${project.id}
          AND pm.board_id = ${project.boardId}
          AND pm.user_id = ${userId}
          AND pm.role IN ('admin', 'editor')
      )
    )`;
}

// Standalone EXISTS guard for atomic write statements targeting a specific shared project.
export function projectAccessExistsSql(
  userId: string,
  boardId: string,
  projectId: string,
  level: "read" | "edit" | "manage",
): SQL {
  const roleCheck =
    level === "manage"
      ? sql`AND pm.role = 'admin'`
      : level === "edit"
        ? sql`AND pm.role IN ('admin', 'editor')`
        : sql``;
  return sql`EXISTS (
    SELECT 1 FROM project p
    JOIN board b ON b.id = p.board_id
    WHERE p.id = ${projectId}
      AND p.board_id = ${boardId}
      AND p.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = b.owner_id)
      AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${userId})
      AND (
        b.owner_id = ${userId}
        OR EXISTS (
          SELECT 1 FROM project_member pm
          WHERE pm.project_id = p.id
            AND pm.board_id = p.board_id
            AND pm.user_id = ${userId}
            ${roleCheck}
        )
      )
  )`;
}

export type AssignableProjectMember = Readonly<{
  userId: string;
  name: string;
  role: ProjectAccessRole;
  isSelf: boolean;
}>;

export type ResolvedAssignableUser = Readonly<{
  userId: string;
  isBoardOwner: boolean;
}>;

// Resolves whether `targetUserId` can be assigned a human task/schedule in `(targetBoardId, projectId)`.
// Valid targets: the board owner (for any task on the board) or an active admin/editor member of `projectId`.
// Viewers, outsiders, archived projects, and restricted users are rejected (returns null).
export async function resolveAssignableUser(
  db: TaskDatabase,
  targetBoardId: string,
  projectId: string | null,
  targetUserId: string,
): Promise<ResolvedAssignableUser | null> {
  const ownerRestriction = alias(userRestriction, "assign_owner_restriction");
  const targetRestriction = alias(userRestriction, "assign_target_restriction");
  const [row] = await db
    .select({
      ownerId: board.ownerId,
      ownerRestricted: ownerRestriction.userId,
      targetRestricted: targetRestriction.userId,
      projectFound: project.id,
      projectArchivedAt: project.archivedAt,
      memberRole: projectMember.role,
    })
    .from(board)
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(targetRestriction, eq(targetRestriction.userId, targetUserId))
    .leftJoin(
      project,
      projectId
        ? and(eq(project.id, projectId), eq(project.boardId, board.id))
        : sql`0 = 1`,
    )
    .leftJoin(
      projectMember,
      projectId
        ? and(
            eq(projectMember.projectId, projectId),
            eq(projectMember.boardId, board.id),
            eq(projectMember.userId, targetUserId),
          )
        : sql`0 = 1`,
    )
    .where(eq(board.id, targetBoardId))
    .limit(1);

  if (!row || row.ownerRestricted || row.targetRestricted) return null;
  if (projectId && (!row.projectFound || row.projectArchivedAt)) return null;
  if (row.ownerId === targetUserId) {
    return { userId: targetUserId, isBoardOwner: true };
  }
  if (!projectId) return null;
  if (row.memberRole === "admin" || row.memberRole === "editor") {
    return { userId: targetUserId, isBoardOwner: false };
  }
  return null;
}

// Atomic SQL guard mirroring `resolveAssignableUser` inside INSERT/UPDATE statements.
export function assignableMemberExistsSql(
  targetUserId: string | SQL,
  boardId: string | SQL,
  projectId: string | null | SQL,
): SQL {
  const projectClause =
    projectId === null
      ? sql`0 = 1`
      : sql`(${projectId} IS NOT NULL AND EXISTS (
          SELECT 1 FROM project p
          JOIN project_member pm ON pm.project_id = p.id AND pm.board_id = p.board_id
          WHERE p.id = ${projectId}
            AND p.board_id = b.id
            AND p.archived_at IS NULL
            AND pm.user_id = ${targetUserId}
            AND pm.role IN ('admin', 'editor')
        ))`;
  return sql`EXISTS (
    SELECT 1 FROM board b
    WHERE b.id = ${boardId}
      AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = b.owner_id)
      AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${targetUserId})
      AND (
        b.owner_id = ${targetUserId}
        OR ${projectClause}
      )
  )`;
}

// Batch-loads assignable human members (owner + active admin/editor) for collaborative projects.
export async function listAssignableMembersByProject(
  db: TaskDatabase,
  projects: readonly { projectId: string; boardId: string; ownerId: string }[],
  currentUserId: string,
): Promise<Map<string, AssignableProjectMember[]>> {
  const result = new Map<string, AssignableProjectMember[]>();
  if (!projects.length) return result;
  const projectIds = [...new Set(projects.map((p) => p.projectId))];
  const boardIds = [...new Set(projects.map((p) => p.boardId))];
  const ownerIds = [...new Set(projects.map((p) => p.ownerId))];
  const [ownerRows, memberRows] = await db.batch([
    db
      .select({
        userId: user.id,
        name: user.name,
        email: user.email,
      })
      .from(user)
      .leftJoin(userRestriction, eq(userRestriction.userId, user.id))
      .where(and(inArray(user.id, ownerIds), isNull(userRestriction.userId))),
    db
      .select({
        projectId: projectMember.projectId,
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
          inArray(projectMember.boardId, boardIds),
          inArray(projectMember.projectId, projectIds),
          inArray(projectMember.role, ["admin", "editor"]),
          isNull(userRestriction.userId),
        ),
      )
      .orderBy(asc(projectMember.joinedAt), asc(projectMember.userId)),
  ]);
  const ownerMap = new Map(
    ownerRows.map((o) => [o.userId, memberDisplayName(o.name, o.email, "所有者")]),
  );
  const membersByProj = new Map<string, typeof memberRows>();
  for (const row of memberRows) {
    const list = membersByProj.get(row.projectId) ?? [];
    list.push(row);
    membersByProj.set(row.projectId, list);
  }
  for (const spec of projects) {
    const list: AssignableProjectMember[] = [];
    const ownerName = ownerMap.get(spec.ownerId);
    if (ownerName !== undefined) {
      list.push({
        userId: spec.ownerId,
        name: ownerName,
        role: "owner",
        isSelf: spec.ownerId === currentUserId,
      });
    }
    for (const m of membersByProj.get(spec.projectId) ?? []) {
      if (m.userId === spec.ownerId) continue;
      list.push({
        userId: m.userId,
        name: memberDisplayName(m.name, m.email, "メンバー"),
        role: m.role,
        isSelf: m.userId === currentUserId,
      });
    }
    result.set(spec.projectId, list);
  }
  return result;
}

export async function resolveUserDisplayNames(
  db: TaskDatabase,
  userIds: Iterable<string | null | undefined>,
): Promise<Map<string, string>> {
  const unique = [...new Set([...userIds].filter((id): id is string => Boolean(id)))];
  if (!unique.length) return new Map();
  const rows = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(inArray(user.id, unique));
  return new Map(rows.map((r) => [r.id, memberDisplayName(r.name, r.email, "メンバー")]));
}
