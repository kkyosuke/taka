import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { AgentIconPresetId } from "../../shared/agent-icons.ts";
import { memberDisplayName, type ProjectAccessRole, type ProjectMemberRole } from "../../shared/sharing.ts";
import { inJsonArray, type TaskDatabase } from "../db/queries.ts";
import { user } from "../db/schema/auth.ts";
import { agent, board, project } from "../db/schema/board.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { projectMember, projectMemberPreference } from "../db/schema/sharing.ts";
import { task } from "../db/schema/task.ts";
import type { Actor } from "../actor.ts";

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
    inJsonArray(task.boardId, boardIds),
    or(eq(task.boardId, actor.boardId), inJsonArray(task.projectId, projectIds)),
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
      .where(and(inJsonArray(user.id, ownerIds), isNull(userRestriction.userId))),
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
          inJsonArray(projectMember.boardId, boardIds),
          inJsonArray(projectMember.projectId, projectIds),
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
    .where(inJsonArray(user.id, unique));
  return new Map(rows.map((r) => [r.id, memberDisplayName(r.name, r.email, "メンバー")]));
}

// --- Step 5: Shared member AI agent (MCP / Bearer) proxy SSOT ---

export function proxyAgentId(projectId: string, sourceAgentId: string): string {
  const raw = `proxy:${projectId}:${sourceAgentId}`;
  if (raw.length <= 128) return raw;
  return `proxy:${createHash("sha256").update(raw).digest("hex").slice(0, 48)}`;
}

export type AgentOwnerContext = Readonly<{
  userId: string;
  boardId: string;
  agentId: string;
  agentName: string;
  iconPreset: AgentIconPresetId | null;
  manageInstructions: boolean;
  manageProjects: boolean;
}>;

export type AgentSharedProjectAccess = SharedProjectAccess & Readonly<{
  proxyAgentId: string;
}>;

export type AgentProjectAccess = ProjectAccess & Readonly<{
  shared: boolean;
  effectiveAgentId: string;
  memberUserId: string;
  sourceAgent: AgentOwnerContext;
}>;

export type AgentTaskAccess = TaskAccess & Readonly<{
  shared: boolean;
  effectiveAgentId: string;
  memberUserId: string;
  sourceAgent: AgentOwnerContext;
}>;

// Resolves an authenticated native agent's owning user and active permission flags.
// Excludes proxy rows, disabled agents, and restricted owners.
export async function resolveAgentOwner(
  db: TaskDatabase,
  actor: Actor,
): Promise<AgentOwnerContext | null> {
  if (!actor.agentId) return null;
  const [row] = await db
    .select({
      userId: board.ownerId,
      boardId: board.id,
      agentId: agent.id,
      agentName: agent.name,
      iconPreset: agent.iconPreset,
      manageInstructions: agent.manageInstructions,
      manageProjects: agent.manageProjects,
    })
    .from(agent)
    .innerJoin(board, eq(board.id, agent.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        eq(agent.id, actor.agentId),
        eq(agent.boardId, actor.boardId),
        isNull(agent.disabledAt),
        isNull(agent.sourceAgentId),
        isNull(userRestriction.userId),
      ),
    )
    .limit(1);
  return row ?? null;
}

// Batchable single-query version of listAgentSharedProjects for 1-round-trip D1 agent reads.
export function listAgentSharedProjectsQuery(db: TaskDatabase, actor: Actor) {
  const ownerBoard = alias(board, "agent_owner_board");
  const targetBoard = alias(board, "agent_target_board");
  const ownerRestriction = alias(userRestriction, "agent_owner_restriction");
  const targetRestriction = alias(userRestriction, "agent_target_restriction");
  return db
    .select({
      ownerUserId: ownerBoard.ownerId,
      projectId: projectMember.projectId,
      boardId: projectMember.boardId,
      role: projectMember.role,
      ownerId: targetBoard.ownerId,
      showInTodo: projectMemberPreference.showInTodo,
      emailEnabled: projectMemberPreference.emailEnabled,
      pushEnabled: projectMemberPreference.pushEnabled,
    })
    .from(agent)
    .innerJoin(ownerBoard, eq(ownerBoard.id, agent.boardId))
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, ownerBoard.ownerId))
    .innerJoin(projectMember, eq(projectMember.userId, ownerBoard.ownerId))
    .innerJoin(
      project,
      and(
        eq(project.id, projectMember.projectId),
        eq(project.boardId, projectMember.boardId),
      ),
    )
    .innerJoin(targetBoard, eq(targetBoard.id, project.boardId))
    .leftJoin(targetRestriction, eq(targetRestriction.userId, targetBoard.ownerId))
    .leftJoin(
      projectMemberPreference,
      and(
        eq(projectMemberPreference.projectId, projectMember.projectId),
        eq(projectMemberPreference.userId, projectMember.userId),
      ),
    )
    .where(
      and(
        eq(agent.id, actor.agentId!),
        eq(agent.boardId, actor.boardId),
        isNull(agent.disabledAt),
        isNull(agent.sourceAgentId),
        isNull(ownerRestriction.userId),
        ne(targetBoard.ownerId, ownerBoard.ownerId),
        isNull(project.archivedAt),
        isNull(targetRestriction.userId),
      ),
    )
    .orderBy(asc(projectMember.joinedAt), asc(projectMember.projectId));
}

type AgentSharedProjectRow = Awaited<ReturnType<typeof listAgentSharedProjectsQuery>>[number];

export function hydrateAgentSharedProjects(
  rows: readonly AgentSharedProjectRow[],
  sourceAgentId: string,
): { ownerUserId: string; projects: AgentSharedProjectAccess[] } | null {
  if (!rows.length) return null;
  return {
    ownerUserId: rows[0]!.ownerUserId,
    projects: hydrateSharedProjects(rows).map((s) => ({
      ...s,
      proxyAgentId: proxyAgentId(s.projectId, sourceAgentId),
    })),
  };
}

// Lists active shared projects accessible to an authenticated agent's owning user.
export async function listAgentSharedProjects(
  db: TaskDatabase,
  actor: Actor,
): Promise<{ owner: AgentOwnerContext; projects: AgentSharedProjectAccess[] } | null> {
  const owner = await resolveAgentOwner(db, actor);
  if (!owner) return null;
  const shared = await listUserSharedProjects(db, owner.userId);
  return {
    owner,
    projects: shared.map((s) => ({
      ...s,
      proxyAgentId: proxyAgentId(s.projectId, owner.agentId),
    })),
  };
}

// Resolves an agent's live access to a single non-archived project (own board or joined shared project).
export async function resolveAgentProjectAccess(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  ownerCtx?: AgentOwnerContext,
): Promise<AgentProjectAccess | null> {
  const owner = ownerCtx ?? (await resolveAgentOwner(db, actor));
  if (!owner) return null;
  const userAccess = await resolveProjectAccess(
    db,
    { boardId: actor.boardId, userId: owner.userId },
    projectId,
  );
  if (!userAccess) return null;
  const shared = userAccess.boardId !== actor.boardId;
  return {
    ...userAccess,
    shared,
    effectiveAgentId: shared ? proxyAgentId(userAccess.projectId, owner.agentId) : owner.agentId,
    memberUserId: owner.userId,
    sourceAgent: owner,
  };
}

// Resolves an agent's live access to a single task (own board or joined active shared project).
export async function resolveAgentTaskAccess(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
): Promise<AgentTaskAccess | null> {
  const owner = await resolveAgentOwner(db, actor);
  if (!owner) return null;
  const userAccess = await resolveTaskAccess(
    db,
    { boardId: actor.boardId, userId: owner.userId },
    taskId,
  );
  if (!userAccess) return null;
  const shared = userAccess.boardId !== actor.boardId;
  if (shared && !userAccess.projectId) return null;
  return {
    ...userAccess,
    shared,
    effectiveAgentId: shared ? proxyAgentId(userAccess.projectId!, owner.agentId) : owner.agentId,
    memberUserId: owner.userId,
    sourceAgent: owner,
  };
}

// Atomic SQL guard re-verifying inside any shared-project agent write that:
// 1. memberUserId still holds required project access (edit or manage), project unarchived, neither restricted;
// 2. sourceAgentId is still an active native agent owned by memberUserId (with optional flag);
// 3. proxyId is still an active proxy row on targetBoardId for (projectId, sourceAgentId, memberUserId).
export function proxyAgentActiveSql(
  proxyId: string | SQL,
  targetBoardId: string | SQL,
  projectId: string | SQL,
  memberUserId: string | SQL,
  sourceAgentId: string | SQL,
  level: "edit" | "manage" = "edit",
  requiredFlag?: "manage_instructions" | "manage_projects",
): SQL {
  const flagClause =
    requiredFlag === "manage_instructions"
      ? sql`AND sa.manage_instructions = 1`
      : requiredFlag === "manage_projects"
        ? sql`AND sa.manage_projects = 1`
        : sql``;
  const accessCheck =
    typeof memberUserId === "string" &&
    typeof targetBoardId === "string" &&
    typeof projectId === "string"
      ? projectAccessExistsSql(memberUserId, targetBoardId, projectId, level)
      : sql`EXISTS (
          SELECT 1 FROM project p
          JOIN board b ON b.id = p.board_id
          WHERE p.id = ${projectId}
            AND p.board_id = ${targetBoardId}
            AND p.archived_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = b.owner_id)
            AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${memberUserId})
            AND EXISTS (
              SELECT 1 FROM project_member pm
              WHERE pm.project_id = p.id
                AND pm.board_id = p.board_id
                AND pm.user_id = ${memberUserId}
                AND pm.role IN (${level === "manage" ? sql`'admin'` : sql`'admin', 'editor'`})
            )
        )`;
  return sql`(${accessCheck}
    AND EXISTS (
      SELECT 1 FROM agent sa
      JOIN board sb ON sb.id = sa.board_id
      WHERE sa.id = ${sourceAgentId}
        AND sb.owner_id = ${memberUserId}
        AND sa.source_agent_id IS NULL
        AND sa.disabled_at IS NULL
        ${flagClause}
    )
    AND EXISTS (
      SELECT 1 FROM agent pa
      WHERE pa.id = ${proxyId}
        AND pa.board_id = ${targetBoardId}
        AND pa.source_agent_id = ${sourceAgentId}
        AND pa.proxy_project_id = ${projectId}
        AND pa.proxy_user_id = ${memberUserId}
        AND pa.disabled_at IS NULL
    ))`;
}

// Atomically creates or reactivates the proxy agent row on `targetBoardId` for an editable member's
// active native agent. Returns null if the member/agent/project is no longer eligible.
export async function ensureProxyAgent(
  db: TaskDatabase,
  targetBoardId: string,
  projectId: string,
  sourceAgentId: string,
  memberUserId: string,
  now = new Date(),
): Promise<string | null> {
  const id = proxyAgentId(projectId, sourceAgentId);
  const [saved] = await db
    .insert(agent)
    .select(
      db
        .select({
          id: sql<string>`${id}`.as("id"),
          boardId: sql<string>`${targetBoardId}`.as("board_id"),
          name: agent.name,
          createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
          disabledAt: sql<Date | null>`NULL`.as("disabled_at"),
          lastPatrolAt: sql<Date | null>`NULL`.as("last_patrol_at"),
          manageInstructions: sql<boolean>`0`.as("manage_instructions"),
          routeIntake: sql<boolean>`0`.as("route_intake"),
          assignScheduleSteps: sql<boolean>`0`.as("assign_schedule_steps"),
          manageProjects: sql<boolean>`0`.as("manage_projects"),
          iconPreset: agent.iconPreset,
          sourceAgentId: agent.id,
          proxyProjectId: sql<string | null>`${projectId}`.as("proxy_project_id"),
          proxyUserId: sql<string | null>`${memberUserId}`.as("proxy_user_id"),
        })
        .from(agent)
        .innerJoin(board, eq(board.id, agent.boardId))
        .where(
          and(
            eq(agent.id, sourceAgentId),
            eq(board.ownerId, memberUserId),
            isNull(agent.sourceAgentId),
            isNull(agent.disabledAt),
            projectAccessExistsSql(memberUserId, targetBoardId, projectId, "edit"),
          ),
        ),
    )
    .onConflictDoUpdate({
      target: agent.id,
      set: {
        name: sql`excluded.name`,
        iconPreset: sql`excluded.icon_preset`,
        disabledAt: null,
      },
    })
    .returning({ id: agent.id });
  return saved?.id ?? null;
}

export type ResolvedAssignableAgent = Readonly<{
  agentId: string;
  isProxy: boolean;
  sourceAgentId: string | null;
  memberUserId: string | null;
  guardSql: SQL;
}>;

// Resolves whether `candidateAgentId` can be assigned to a task/schedule/project/handoff on
// `(targetBoardId, projectId)`. Accepts:
// 1. An active native agent on `targetBoardId`.
// 2. When `projectId` is set: an active native agent belonging to an active admin/editor member
//    of `projectId` (passed either as its `sourceAgentId` or its deterministic `proxyAgentId`),
//    materializing/syncing the proxy row on demand.
// Rejects viewers, outsiders, wrong-project proxies, disabled agents, restricted users, and archived projects.
export async function resolveAssignableProjectAgent(
  db: TaskDatabase,
  targetBoardId: string,
  projectId: string | null,
  candidateAgentId: string,
): Promise<ResolvedAssignableAgent | null> {
  // 1. Check active native agent on targetBoardId first (fast path for solo boards).
  const [native] = await db
    .select({ id: agent.id })
    .from(agent)
    .where(
      and(
        eq(agent.boardId, targetBoardId),
        eq(agent.id, candidateAgentId),
        isNull(agent.disabledAt),
        isNull(agent.sourceAgentId),
      ),
    )
    .limit(1);
  if (native) {
    return {
      agentId: native.id,
      isProxy: false,
      sourceAgentId: null,
      memberUserId: null,
      guardSql: sql`EXISTS (SELECT 1 FROM agent a WHERE a.board_id = ${targetBoardId} AND a.id = ${native.id} AND a.disabled_at IS NULL AND a.source_agent_id IS NULL)`,
    };
  }
  if (!projectId) return null;

  // 2. Match an active editable member's native agent (by sourceAgentId or deterministic proxyAgentId).
  const sourceBoard = alias(board, "assign_agent_source_board");
  const ownerRestriction = alias(userRestriction, "assign_agent_owner_restriction");
  const memberRestriction = alias(userRestriction, "assign_agent_member_restriction");
  const rows = await db
    .select({
      sourceAgentId: agent.id,
      memberUserId: projectMember.userId,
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
    .innerJoin(sourceBoard, eq(sourceBoard.ownerId, projectMember.userId))
    .innerJoin(
      agent,
      and(
        eq(agent.boardId, sourceBoard.id),
        isNull(agent.sourceAgentId),
        isNull(agent.disabledAt),
      ),
    )
    .leftJoin(ownerRestriction, eq(ownerRestriction.userId, board.ownerId))
    .leftJoin(memberRestriction, eq(memberRestriction.userId, projectMember.userId))
    .where(
      and(
        eq(projectMember.boardId, targetBoardId),
        eq(projectMember.projectId, projectId),
        inArray(projectMember.role, ["admin", "editor"]),
        isNull(project.archivedAt),
        isNull(ownerRestriction.userId),
        isNull(memberRestriction.userId),
      ),
    );
  const matched = rows.find(
    (r) =>
      r.sourceAgentId === candidateAgentId ||
      proxyAgentId(projectId, r.sourceAgentId) === candidateAgentId,
  );
  if (!matched) return null;
  const proxyId = await ensureProxyAgent(
    db,
    targetBoardId,
    projectId,
    matched.sourceAgentId,
    matched.memberUserId,
  );
  if (!proxyId) return null;
  return {
    agentId: proxyId,
    isProxy: true,
    sourceAgentId: matched.sourceAgentId,
    memberUserId: matched.memberUserId,
    guardSql: proxyAgentActiveSql(
      proxyId,
      targetBoardId,
      projectId,
      matched.memberUserId,
      matched.sourceAgentId,
      "edit",
    ),
  };
}

export type AssignableProjectAgent = Readonly<{
  id: string;
  sourceAgentId: string;
  name: string;
  iconPreset: AgentIconPresetId | null;
  ownerUserId: string;
  ownerName: string;
  isOwnAgent: boolean;
}>;

// Batch-loads active native AI agents belonging to active admin/editor members of collaborative projects.
export async function listAssignableAgentsByProject(
  db: TaskDatabase,
  projects: readonly { projectId: string; boardId: string; ownerId: string }[],
  currentUserId: string,
): Promise<Map<string, AssignableProjectAgent[]>> {
  const result = new Map<string, AssignableProjectAgent[]>();
  if (!projects.length) return result;
  const projectIds = [...new Set(projects.map((p) => p.projectId))];
  const boardIds = [...new Set(projects.map((p) => p.boardId))];
  const memberBoard = alias(board, "member_agent_board");
  const rows = await db
    .select({
      projectId: projectMember.projectId,
      memberUserId: projectMember.userId,
      memberName: user.name,
      memberEmail: user.email,
      sourceAgentId: agent.id,
      agentName: agent.name,
      iconPreset: agent.iconPreset,
    })
    .from(projectMember)
    .innerJoin(user, eq(user.id, projectMember.userId))
    .innerJoin(memberBoard, eq(memberBoard.ownerId, projectMember.userId))
    .innerJoin(
      agent,
      and(
        eq(agent.boardId, memberBoard.id),
        isNull(agent.sourceAgentId),
        isNull(agent.disabledAt),
      ),
    )
    .leftJoin(userRestriction, eq(userRestriction.userId, projectMember.userId))
    .where(
      and(
        inJsonArray(projectMember.boardId, boardIds),
        inJsonArray(projectMember.projectId, projectIds),
        inArray(projectMember.role, ["admin", "editor"]),
        isNull(userRestriction.userId),
      ),
    )
    .orderBy(asc(projectMember.joinedAt), asc(agent.createdAt), asc(agent.id));
  for (const spec of projects) result.set(spec.projectId, []);
  for (const row of rows) {
    const spec = projects.find((p) => p.projectId === row.projectId);
    if (!spec || row.memberUserId === spec.ownerId) continue;
    const list = result.get(row.projectId)!;
    list.push({
      id: proxyAgentId(row.projectId, row.sourceAgentId),
      sourceAgentId: row.sourceAgentId,
      name: row.agentName,
      iconPreset: row.iconPreset,
      ownerUserId: row.memberUserId,
      ownerName: memberDisplayName(row.memberName, row.memberEmail, "メンバー"),
      isOwnAgent: row.memberUserId === currentUserId,
    });
  }
  return result;
}

// SQL predicate checking that a proxy agent row on `boardId` still has live edit access and an active source agent.
export function proxyRowValidSql(agentAlias: string, boardIdExpr: SQL, projectIdExpr: SQL): SQL {
  const col = (name: string) => sql.raw(`${agentAlias}.${name}`);
  return sql`(${col("source_agent_id")} IS NULL OR (
    ${col("disabled_at")} IS NULL
    AND ${col("proxy_project_id")} = ${projectIdExpr}
    AND EXISTS (
      SELECT 1 FROM agent sa
      JOIN board sb ON sb.id = sa.board_id
      WHERE sa.id = ${col("source_agent_id")}
        AND sb.owner_id = ${col("proxy_user_id")}
        AND sa.source_agent_id IS NULL
        AND sa.disabled_at IS NULL
    )
    AND EXISTS (
      SELECT 1 FROM project p
      JOIN board b ON b.id = p.board_id
      JOIN project_member pm ON pm.project_id = p.id AND pm.board_id = p.board_id
      WHERE p.id = ${projectIdExpr}
        AND p.board_id = ${boardIdExpr}
        AND p.archived_at IS NULL
        AND pm.user_id = ${col("proxy_user_id")}
        AND pm.role IN ('admin', 'editor')
        AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = b.owner_id)
        AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = pm.user_id)
    )
  ))`;
}

// O(1)-parameter correlated guard checking that `(boardIdExpr, projectIdExpr)` is an active
// editable shared project for `(memberUserId, sourceAgentId)`. When `proxyCol` is provided,
// also checks that `proxyCol` is the active proxy agent row (or NULL when `allowUnassigned` is true).
export function sharedAgentProjectExistsSql(
  memberUserId: string,
  sourceAgentId: string,
  boardIdExpr: SQL | typeof task.boardId,
  projectIdExpr: SQL | typeof task.projectId,
  proxyCol?: SQL | typeof task.assignedAgentId,
  allowUnassigned = false,
): SQL {
  const proxyClause = proxyCol
    ? allowUnassigned
      ? sql`AND (${proxyCol} IS NULL OR EXISTS (
          SELECT 1 FROM agent pa
          WHERE pa.id = ${proxyCol}
            AND pa.board_id = p.board_id
            AND pa.source_agent_id = sa.id
            AND pa.proxy_project_id = p.id
            AND pa.proxy_user_id = pm.user_id
            AND pa.disabled_at IS NULL
        ))`
      : sql`AND EXISTS (
          SELECT 1 FROM agent pa
          WHERE pa.id = ${proxyCol}
            AND pa.board_id = p.board_id
            AND pa.source_agent_id = sa.id
            AND pa.proxy_project_id = p.id
            AND pa.proxy_user_id = pm.user_id
            AND pa.disabled_at IS NULL
        )`
    : sql``;
  return sql`EXISTS (
    SELECT 1 FROM project p
    JOIN board b ON b.id = p.board_id
    JOIN project_member pm ON pm.project_id = p.id AND pm.board_id = p.board_id
    JOIN agent sa ON sa.id = ${sourceAgentId} AND sa.source_agent_id IS NULL AND sa.disabled_at IS NULL
    JOIN board sb ON sb.id = sa.board_id AND sb.owner_id = pm.user_id
    WHERE p.id = ${projectIdExpr}
      AND p.board_id = ${boardIdExpr}
      AND p.archived_at IS NULL
      AND b.owner_id <> pm.user_id
      AND pm.user_id = ${memberUserId}
      AND pm.role IN ('admin', 'editor')
      AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = b.owner_id)
      AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = pm.user_id)
      ${proxyClause}
  )`;
}

// Helper for checking whether a referenced agent row is a proxy agent on `boardId`.
export function proxyAgentsForBoardsQuery(db: TaskDatabase, boardIds: readonly string[]) {
  return db
    .select({
      id: agent.id,
      name: agent.name,
      boardId: agent.boardId,
      iconPreset: agent.iconPreset,
      disabledAt: agent.disabledAt,
      proxyProjectId: agent.proxyProjectId,
      proxyUserId: agent.proxyUserId,
      active: sql<number>`CASE WHEN ${proxyRowValidSql("agent", sql`agent.board_id`, sql`agent.proxy_project_id`)} THEN 1 ELSE 0 END`.as("proxy_active"),
    })
    .from(agent)
    .where(and(inJsonArray(agent.boardId, boardIds), isNotNull(agent.sourceAgentId)))
    .orderBy(asc(agent.createdAt), asc(agent.id));
}
