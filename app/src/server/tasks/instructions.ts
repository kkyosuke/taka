import { and, desc, eq, exists, isNull, lt, notExists, sql, type SQL } from "drizzle-orm";
import {
  defaultInstructionHook,
  instructionBatch, instructionChange,
  instructionHistory,
  instructionScope,
  instructionSummaryScope,
  isProjectSupportedHook,
  type InstructionHook,
} from "@taka/mcp/instructions";
import {
  instructionHookById,
  instructionHookMeta,
  type AppliedInstructions,
} from "@taka/mcp/instruction-hooks";
import type { InstructionRevisionSource } from "../../shared/instruction-learning.ts";
import { canManageProject } from "../../shared/sharing.ts";
import { activeAgentOnBoard, type TaskDatabase } from "../db/queries.ts";
import { agent, board, project } from "../db/schema/board.ts";
import { instructionEntry as revision, instructionRevision as log } from "../db/schema/instructions.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { task } from "../db/schema/task.ts";
import {
  ensureProxyAgent,
  projectAccessExistsSql,
  proxyAgentActiveSql,
  resolveAgentProjectAccess,
  resolveAgentTaskAccess,
  resolveProjectAccess,
} from "./access.ts";
import type { Actor } from "../actor.ts";
import { bad, forbidden, missing, TaskError, type Input } from "./validation.ts";

// The last version across all scopes and hooks is the cheap invalidation signal for MCP.
export function instructionVersion(db: TaskDatabase, boardId: string) {
  return db.select({ version: sql<number>`coalesce(max(${log.version}), 0)`.as("version") })
    .from(log).where(eq(log.boardId, boardId));
}

export const projectInstructionVersion = sql<number>`coalesce((
  select max(version) from instruction_revision
  where board_id = ${project.boardId} and project_id = ${project.id} and hook = 'on_claim'
), 0)`;

function scope(boardId: string, projectId?: string, hook: InstructionHook = defaultInstructionHook) {
  return and(
    eq(revision.boardId, boardId),
    projectId ? eq(revision.projectId, projectId) : isNull(revision.projectId),
    eq(revision.hook, hook),
  );
}

// project.defaults remains the source of the current on_claim project text,
// including projects created before revision tracking was introduced.
export const projectInstructionText = sql<string>`coalesce(json_extract(${project.defaults}, '$.instructions'), '')`;

function currentText(
  db: TaskDatabase,
  boardId: string,
  projectId?: string,
  hook: InstructionHook = defaultInstructionHook,
) {
  if (projectId && hook === "on_claim") return db.select({ text: projectInstructionText }).from(project)
    .where(and(eq(project.id, projectId), eq(project.boardId, boardId)));
  return db.select({ text: revision.instructions }).from(revision)
    .where(scope(boardId, projectId, hook)).orderBy(desc(revision.version)).limit(1);
}

function appendRevision(
  db: TaskDatabase,
  actor: Actor,
  projectId: string | null,
  instructions: string,
  condition: SQL,
  hook: InstructionHook = defaultInstructionHook,
  extra: string | null = null,
  source: InstructionRevisionSource = "manual",
) {
  return db.insert(log).select(db.select({
    boardId: board.id,
    version: sql<number>`(${instructionVersion(db, actor.boardId)}) + 1`.as("version"),
    projectId: sql<string | null>`${projectId}`.as("project_id"),
    agentId: sql<string | null>`${actor.agentId ?? null}`.as("agent_id"),
    instructions: sql<string>`${instructions}`.as("instructions"),
    createdAt: sql<Date>`${Date.now()}`.as("created_at"),
    hook: sql<string>`${hook}`.as("hook"),
    extraHooks: sql<string | null>`${extra}`.as("extra_hooks"),
    source: sql<string>`${source}`.as("source"),
  }).from(board).where(and(eq(board.id, actor.boardId), condition)))
    .returning({ version: log.version });
}

// Run immediately after a guarded project write in the same SQLite / D1 batch.
// A rejected write must not create a history row, even if the text matches.
export function recordProjectInstructions(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  instructions: string,
  source: InstructionRevisionSource = "manual",
) {
  return appendRevision(db, actor, projectId, instructions, sql`changes() = 1`, "on_claim", null, source);
}

function access(db: TaskDatabase, actor: Actor, projectId?: string) {
  const { boardId, agentId, userId } = actor;
  if (!userId && !agentId) forbidden();
  const active = (write: boolean) => exists(db.select({ id: agent.id }).from(agent)
    .where(and(activeAgentOnBoard(boardId, agentId!), write ? eq(agent.manageInstructions, true) : undefined)));
  const allowed = and(eq(board.id, boardId),
    agentId ? active(false) : eq(board.ownerId, userId!),
    notExists(db.select({ id: userRestriction.userId }).from(userRestriction)
      .where(eq(userRestriction.userId, board.ownerId))));
  const validProject = projectId ? exists(db.select({ id: project.id }).from(project)
    .where(and(eq(project.boardId, boardId), eq(project.id, projectId), isNull(project.archivedAt)))) : undefined;
  return { allowed, validProject, writable: agentId ? active(true) : sql`1` };
}

export function instructionSummaryQueries(db: TaskDatabase, actor: Actor, project_id?: string) {
  const { allowed, validProject } = access(db, actor, project_id);
  const latestPerHook = (projectId?: string) => db.select({
    hook: revision.hook,
    version: revision.version,
    configured: sql<number>`CASE WHEN length(${revision.instructions}) > 0 THEN 1 ELSE 0 END`.as("configured"),
    instructions: revision.instructions,
  }).from(revision).where(and(
    eq(revision.boardId, actor.boardId),
    projectId ? eq(revision.projectId, projectId) : isNull(revision.projectId),
    sql`(${revision.hook}, ${revision.version}) IN (SELECT hook, max(version) FROM instruction_entry WHERE board_id = ${actor.boardId} AND ${projectId ? sql`project_id = ${projectId}` : sql`project_id IS NULL`} GROUP BY hook)`,
  ));
  const stateQuery = db.select({
    version: sql<number>`(${instructionVersion(db, actor.boardId)})`.as("version"),
    found: sql<number>`${validProject ?? sql`1`}`.as("found"),
    projectText: project_id
      ? sql<string>`coalesce((${currentText(db, actor.boardId, project_id, "on_claim")}), '')`.as("project_text")
      : sql<string>`''`.as("project_text"),
  }).from(board).where(allowed);
  return {
    state: stateQuery,
    boardRows: latestPerHook(),
    projectRows: project_id ? latestPerHook(project_id) : undefined,
  };
}

export function formatInstructionSummary(
  state: { version: number; found: number; projectText: string }[],
  boardRows: { hook: string; version: number; configured: number; instructions: string }[],
  projectRows: { hook: string; version: number; configured: number; instructions: string }[],
  project_id?: string,
) {
  if (!state[0]) forbidden();
  if (!state[0].found) missing();
  const boardMap = new Map(boardRows.map((row) => [row.hook, row]));
  const projectMap = new Map(projectRows.map((row) => [row.hook, row]));
  return {
    version: state[0].version,
    ...(project_id ? { project_id } : {}),
    hooks: instructionHookMeta.map((meta) => {
      const boardRow = boardMap.get(meta.id);
      const projectRow = projectMap.get(meta.id);
      const boardText = boardRow?.instructions ?? "";
      const projectText = project_id && meta.projectSupported
        ? (meta.id === "on_claim" ? state[0].projectText : (projectRow?.instructions ?? ""))
        : "";
      const projectConfigured = Boolean(
        project_id && meta.projectSupported &&
        (meta.id === "on_claim" ? state[0].projectText.length > 0 : Boolean(projectRow?.configured)),
      );
      return {
        hook: meta.id,
        project_supported: meta.projectSupported,
        board_configured: Boolean(boardRow?.configured),
        board_version: boardRow?.version ?? 0,
        board_instructions: boardText,
        ...(project_id ? {
          project_configured: projectConfigured,
          project_version: meta.projectSupported ? (projectRow?.version ?? 0) : 0,
          project_instructions: projectText,
        } : {}),
      };
    }),
  };
}

export function sharedInstructionSummaryQueries(
  db: TaskDatabase,
  targetBoardId: string,
  project_id: string,
) {
  return {
    state: db.select({
      version: sql<number>`(${instructionVersion(db, targetBoardId)})`.as("version"),
      projectText: sql<string>`coalesce((${currentText(db, targetBoardId, project_id, "on_claim")}), '')`.as("project_text"),
    }).from(board).where(eq(board.id, targetBoardId)),
    projectRows: db.select({
      hook: revision.hook,
      version: revision.version,
      configured: sql<number>`CASE WHEN length(${revision.instructions}) > 0 THEN 1 ELSE 0 END`.as("configured"),
      instructions: revision.instructions,
    }).from(revision).where(and(
      eq(revision.boardId, targetBoardId),
      eq(revision.projectId, project_id),
      sql`(${revision.hook}, ${revision.version}) IN (SELECT hook, max(version) FROM instruction_entry WHERE board_id = ${targetBoardId} AND project_id = ${project_id} GROUP BY hook)`,
    )),
  };
}

export function formatSharedInstructionSummary(
  stateRow: { version: number; projectText: string } | undefined,
  projectRows: { hook: string; version: number; configured: number; instructions: string }[],
  project_id: string,
) {
  if (!stateRow) missing();
  // Do not expose the project owner's board-wide instructions to shared members.
  return formatInstructionSummary(
    [{ version: stateRow.version, found: 1, projectText: stateRow.projectText }],
    [],
    projectRows,
    project_id,
  );
}

export async function sharedInstructionSummary(
  db: TaskDatabase,
  targetBoardId: string,
  project_id: string,
) {
  const queries = sharedInstructionSummaryQueries(db, targetBoardId, project_id);
  const [[stateRow], projectRows] = await db.batch([queries.state, queries.projectRows]);
  return formatSharedInstructionSummary(stateRow, projectRows, project_id);
}

export async function listInstructionSummary(db: TaskDatabase, actor: Actor, input: Input) {
  const parsed = instructionSummaryScope.safeParse(input);
  if (!parsed.success) bad();
  const { project_id } = parsed.data;
  if (project_id && actor.userId) {
    const projectAccess = await resolveProjectAccess(db, actor, project_id);
    if (!projectAccess) missing();
    if (projectAccess.boardId !== actor.boardId) {
      const full = await sharedInstructionSummary(db, projectAccess.boardId, project_id);
      return {
        version: full.version,
        project_id,
        hooks: full.hooks.map(({ board_instructions: _b, project_instructions: _p, ...item }) => item),
      };
    }
  }
  const queries = instructionSummaryQueries(db, actor, project_id);
  const [state, boardRows, projectRows] = queries.projectRows
    ? await db.batch([queries.state, queries.boardRows, queries.projectRows])
    : [...await db.batch([queries.state, queries.boardRows]), [] as Awaited<typeof queries.boardRows>];
  if (project_id && actor.agentId && state[0] && !state[0].found) {
    const agentAccess = await resolveAgentProjectAccess(db, actor, project_id);
    if (agentAccess?.shared) {
      const full = await sharedInstructionSummary(db, agentAccess.boardId, project_id);
      return {
        version: full.version,
        project_id,
        hooks: full.hooks.map(({ board_instructions: _b, project_instructions: _p, ...item }) => item),
      };
    }
  }
  const full = formatInstructionSummary(state, boardRows, projectRows, project_id);
  return {
    version: full.version,
    ...(project_id ? { project_id } : {}),
    hooks: full.hooks.map(({ board_instructions: _b, project_instructions: _p, ...item }) => item),
  };
}

export function instructionReadQuery(
  db: TaskDatabase,
  actor: Actor,
  project_id: string | undefined,
  hook: InstructionHook = defaultInstructionHook,
) {
  const { allowed, validProject, writable } = access(db, actor, project_id);
  const latest = (id?: string) => currentText(db, actor.boardId, id, hook);
  // One snapshot for both texts, permissions and the optimistic write version.
  return db.select({
    version: sql<number>`(${instructionVersion(db, actor.boardId)})`.as("version"),
    instructions: sql<string>`coalesce((${latest(project_id)}), '')`.as("instructions"),
    can_update: sql<number>`${writable}`.as("can_update"),
    ...(project_id ? {
      board_instructions: sql<string>`coalesce((${latest()}), '')`.as("board_instructions"),
      found: sql<number>`${validProject}`.as("found"),
    } : {}),
  }).from(board).where(allowed);
}

export function sharedInstructionReadQuery(
  db: TaskDatabase,
  targetBoardId: string,
  project_id: string,
  hook: InstructionHook = defaultInstructionHook,
) {
  return db.select({
    version: sql<number>`(${instructionVersion(db, targetBoardId)})`.as("version"),
    instructions: sql<string>`coalesce((${currentText(db, targetBoardId, project_id, hook)}), '')`.as("instructions"),
  }).from(board).where(eq(board.id, targetBoardId));
}

export function formatInstructionRead(
  row: { version: number; instructions: string; can_update: number; board_instructions?: string; found?: number } | undefined,
  hook: InstructionHook,
  project_id?: string,
) {
  if (!row) forbidden();
  if (project_id && !row.found) missing();
  return {
    hook,
    version: row.version, instructions: row.instructions, can_update: !!row.can_update,
    ...(project_id ? { project_id, board_instructions: row.board_instructions } : {}),
  };
}

export async function getInstructions(db: TaskDatabase, actor: Actor, input: Input) {
  const parsed = instructionScope.safeParse(input);
  if (!parsed.success) bad();
  const { project_id, hook = defaultInstructionHook } = parsed.data;
  if (project_id && actor.userId) {
    const projectAccess = await resolveProjectAccess(db, actor, project_id);
    if (!projectAccess) missing();
    if (projectAccess.boardId !== actor.boardId) {
      const [row] = await sharedInstructionReadQuery(db, projectAccess.boardId, project_id, hook);
      if (!row) missing();
      return {
        hook,
        version: row.version,
        instructions: row.instructions,
        can_update: canManageProject(projectAccess.role),
        project_id,
        board_instructions: "",
      };
    }
  }
  const [row] = await instructionReadQuery(db, actor, project_id, hook);
  if (project_id && actor.agentId && row && !row.found) {
    const agentAccess = await resolveAgentProjectAccess(db, actor, project_id);
    if (agentAccess?.shared) {
      const [sharedRow] = await sharedInstructionReadQuery(db, agentAccess.boardId, project_id, hook);
      if (!sharedRow) missing();
      return {
        hook,
        version: sharedRow.version,
        instructions: sharedRow.instructions,
        can_update: canManageProject(agentAccess.role) && agentAccess.sourceAgent.manageInstructions,
        project_id,
        board_instructions: "",
      };
    }
  }
  return formatInstructionRead(row, hook, project_id);
}

export async function resolveHookInstructions(
  db: TaskDatabase,
  actor: Actor,
  hook: InstructionHook,
  target?: { projectId?: string | null; taskId?: string },
): Promise<AppliedInstructions | undefined> {
  if (!actor.userId && !actor.agentId) return undefined;
  let projectId = target?.projectId ?? undefined;
  let sharedTarget: { boardId: string; projectId: string } | undefined;
  if (projectId === undefined && target?.taskId && isProjectSupportedHook(hook)) {
    const [found] = await db.select({ projectId: task.projectId }).from(task)
      .where(and(eq(task.id, target.taskId), eq(task.boardId, actor.boardId)));
    if (found) {
      projectId = found.projectId ?? undefined;
    } else if (actor.agentId) {
      const sharedTask = await resolveAgentTaskAccess(db, actor, target.taskId);
      if (sharedTask?.shared && sharedTask.projectId) {
        sharedTarget = { boardId: sharedTask.boardId, projectId: sharedTask.projectId };
      }
    }
  } else if (projectId && actor.agentId && isProjectSupportedHook(hook)) {
    const [ownProj] = await db.select({ id: project.id }).from(project)
      .where(and(eq(project.id, projectId), eq(project.boardId, actor.boardId), isNull(project.archivedAt)));
    if (!ownProj) {
      const sharedProj = await resolveAgentProjectAccess(db, actor, projectId);
      if (sharedProj?.shared) {
        sharedTarget = { boardId: sharedProj.boardId, projectId: sharedProj.projectId };
        projectId = undefined;
      }
    }
  }
  const scopedProjectId = !sharedTarget && projectId && isProjectSupportedHook(hook) ? projectId : undefined;
  const { allowed, validProject } = access(db, actor, scopedProjectId);
  const latest = (id?: string) => currentText(db, actor.boardId, id, hook);
  const ownQuery = db.select({
    version: sql<number>`(${instructionVersion(db, actor.boardId)})`,
    board: sql<string>`coalesce((${latest()}), '')`,
    project: scopedProjectId && validProject
      ? sql<string>`CASE WHEN ${validProject} THEN coalesce((${latest(scopedProjectId)}), '') ELSE '' END`
      : sql<string>`''`,
  }).from(board).where(allowed);
  if (sharedTarget) {
    // Never expose the shared project owner's board-wide instructions to a member's AI agent;
    // combine the agent's own board rules with the shared project's project-level rules only.
    const [[ownRow], [sharedRow]] = await db.batch([
      ownQuery,
      db.select({
        version: sql<number>`(${instructionVersion(db, sharedTarget.boardId)})`,
        project: sql<string>`coalesce((${currentText(db, sharedTarget.boardId, sharedTarget.projectId, hook)}), '')`,
      }).from(board).where(eq(board.id, sharedTarget.boardId)),
    ]);
    if (!ownRow) return undefined;
    const projectText = sharedRow?.project ?? "";
    if (!ownRow.board && !projectText) return undefined;
    return {
      hook,
      label: instructionHookById[hook].label,
      version: Math.max(ownRow.version, sharedRow?.version ?? 0),
      ...(ownRow.board ? { board: ownRow.board } : {}),
      ...(projectText ? { project: projectText } : {}),
      note: "作業・報告の参考ルールです。TAKA の権限・担当・承認条件は変更しません。",
    };
  }
  const [row] = await ownQuery;
  if (!row || (!row.board && !row.project)) return undefined;
  return {
    hook,
    label: instructionHookById[hook].label,
    version: row.version,
    ...(row.board ? { board: row.board } : {}),
    ...(row.project ? { project: row.project } : {}),
    note: "作業・報告の参考ルールです。TAKA の権限・担当・承認条件は変更しません。",
  };
}

export async function updateInstructions(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  source: InstructionRevisionSource = "manual",
  atomic?: {
    guard?: SQL;
    afterWrite?: (versionSql: SQL<number>) => Parameters<TaskDatabase["batch"]>[0][number];
  },
) {
  const parsed = instructionChange.safeParse(input);
  if (!parsed.success) bad();
  const { project_id, version, instructions, hook = defaultInstructionHook } = parsed.data;
  let targetBoardId = actor.boardId;
  let shared = false;
  let sharedProxyGuard: SQL | undefined;
  let effectiveActor: Actor = actor;
  if (project_id && actor.userId) {
    const projectAccess = await resolveProjectAccess(db, actor, project_id);
    if (!projectAccess) missing();
    if (projectAccess.boardId !== actor.boardId) {
      if (!canManageProject(projectAccess.role)) forbidden();
      targetBoardId = projectAccess.boardId;
      shared = true;
      effectiveActor = { boardId: targetBoardId, userId: actor.userId };
    }
  } else if (project_id && actor.agentId) {
    const agentAccess = await resolveAgentProjectAccess(db, actor, project_id);
    if (!agentAccess) missing();
    if (agentAccess.shared) {
      if (!canManageProject(agentAccess.role) || !agentAccess.sourceAgent.manageInstructions) forbidden();
      const proxyId = await ensureProxyAgent(
        db,
        agentAccess.boardId,
        project_id,
        actor.agentId,
        agentAccess.memberUserId,
      );
      if (!proxyId) forbidden();
      targetBoardId = agentAccess.boardId;
      shared = true;
      effectiveActor = { boardId: targetBoardId, agentId: proxyId };
      sharedProxyGuard = proxyAgentActiveSql(
        proxyId,
        targetBoardId,
        project_id,
        agentAccess.memberUserId,
        actor.agentId,
        "manage",
        "manage_instructions",
      );
    }
  }
  const fresh = sql`(${instructionVersion(db, targetBoardId)}) = ${version}`;
  let guard: SQL | undefined;
  if (shared) {
    guard = and(
      eq(board.id, targetBoardId),
      sharedProxyGuard ?? projectAccessExistsSql(actor.userId!, targetBoardId, project_id!, "manage"),
      fresh,
      atomic?.guard,
    );
  } else {
    const { allowed, validProject, writable } = access(db, actor, project_id);
    guard = and(allowed, writable, validProject, fresh, atomic?.guard);
  }
  let saved: { version: number } | undefined;
  const writtenVersion = sql<number>`(${instructionVersion(db, targetBoardId)})`;
  if (project_id && hook === "on_claim") {
    // Preserve the default assignee and icon. Only the winning write appends a revision.
    const edit = db.update(project).set({
      defaults: sql`json_set(coalesce(${project.defaults}, '{"agentId":null,"icon":null}'), '$.instructions', ${instructions})`,
    }).where(and(eq(project.boardId, targetBoardId), eq(project.id, project_id),
      exists(db.select({ id: board.id }).from(board).where(guard)),
      sql`${projectInstructionText} <> ${instructions}`));
    const recordStmt = recordProjectInstructions(db, effectiveActor, project_id, instructions, source);
    const [, [result]] = atomic?.afterWrite
      ? await db.batch([edit, recordStmt, atomic.afterWrite(writtenVersion)])
      : await db.batch([edit, recordStmt]);
    saved = result;
  } else {
    const latest = currentText(db, targetBoardId, project_id, hook);
    const appendStmt = appendRevision(db, effectiveActor, project_id ?? null, instructions,
      and(guard, sql`coalesce((${latest}), '') <> ${instructions}`)!, hook, null, source);
    if (atomic?.afterWrite) {
      const [[result]] = await db.batch([appendStmt, atomic.afterWrite(writtenVersion)]);
      saved = result;
    } else {
      [saved] = await appendStmt;
    }
  }
  if (saved) return { ...saved, hook, changed: true };
  const current = await getInstructions(db, actor, { project_id, hook });
  if (!current.can_update) forbidden();
  if (current.version !== version || current.instructions !== instructions)
    throw new TaskError(409, "ルールが更新されました。最新版を確認してください。");
  return { version, hook, changed: false };
}

// Read against the supplied global version. Recheck it and all permissions in
// the write itself. One row holds the changed hooks with a shared author/time.
export async function updateInstructionsBatch(db: TaskDatabase, actor: Actor, input: Input) {
  const parsed = instructionBatch.safeParse(input);
  if (!parsed.success) bad();
  const { project_id, version, changes } = parsed.data;
  const stale = () => new TaskError(409, "ルールが更新されました。最新版を確認してください。");
  let targetBoardId = actor.boardId;
  let shared = false;
  let sharedProxyGuard: SQL | undefined;
  let effectiveActor: Actor = actor;
  if (project_id && actor.userId) {
    const projectAccess = await resolveProjectAccess(db, actor, project_id);
    if (!projectAccess) missing();
    if (projectAccess.boardId !== actor.boardId) {
      if (!canManageProject(projectAccess.role)) forbidden();
      targetBoardId = projectAccess.boardId;
      shared = true;
      effectiveActor = { boardId: targetBoardId, userId: actor.userId };
    }
  } else if (project_id && actor.agentId) {
    const agentAccess = await resolveAgentProjectAccess(db, actor, project_id);
    if (!agentAccess) missing();
    if (agentAccess.shared) {
      if (!canManageProject(agentAccess.role) || !agentAccess.sourceAgent.manageInstructions) forbidden();
      const proxyId = await ensureProxyAgent(
        db,
        agentAccess.boardId,
        project_id,
        actor.agentId,
        agentAccess.memberUserId,
      );
      if (!proxyId) forbidden();
      targetBoardId = agentAccess.boardId;
      shared = true;
      effectiveActor = { boardId: targetBoardId, agentId: proxyId };
      sharedProxyGuard = proxyAgentActiveSql(
        proxyId,
        targetBoardId,
        project_id,
        agentAccess.memberUserId,
        actor.agentId,
        "manage",
        "manage_instructions",
      );
    }
  }
  const queries = shared
    ? changes.map((change) =>
        db.select({
          version: sql<number>`(${instructionVersion(db, targetBoardId)})`.as("version"),
          instructions: sql<string>`coalesce((${currentText(db, targetBoardId, project_id, change.hook)}), '')`.as("instructions"),
          can_update: sql<number>`1`.as("can_update"),
          board_instructions: sql<string>`''`.as("board_instructions"),
          found: sql<number>`1`.as("found"),
        }).from(board).where(eq(board.id, targetBoardId)),
      )
    : changes.map((change) => instructionReadQuery(db, actor, project_id, change.hook));
  const results = queries.length === 1
    ? [await queries[0]!]
    : await db.batch(queries as [typeof queries[0], ...typeof queries[0][]]);
  const changed: typeof changes = [];
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i]!;
    const current = formatInstructionRead(results[i]![0], change.hook, project_id);
    if (!current.can_update) forbidden();
    if (current.version !== version) throw stale();
    if (current.instructions !== change.instructions) changed.push(change);
  }
  if (!changed.length) return { version, changed: false, changed_hooks: [] };

  // Keep on_claim in the primary column for project editing and old readers.
  const first = changed.find(c => c.hook === "on_claim") ?? changed[0]!;
  const rest = changed.filter(c => c !== first);
  const extra = rest.length ? JSON.stringify(Object.fromEntries(rest.map(c => [c.hook, c.instructions]))) : null;
  let guard: SQL;
  if (shared) {
    guard = and(
      eq(board.id, targetBoardId),
      sharedProxyGuard ?? projectAccessExistsSql(actor.userId!, targetBoardId, project_id!, "manage"),
      sql`(${instructionVersion(db, targetBoardId)}) = ${version}`,
    )!;
  } else {
    const { allowed, writable, validProject } = access(db, actor, project_id);
    guard = and(allowed, writable, validProject, sql`(${instructionVersion(db, actor.boardId)}) = ${version}`)!;
  }
  const record = (condition: SQL) => appendRevision(db, effectiveActor, project_id ?? null,
    first.instructions, condition, first.hook, extra);
  let saved;
  if (project_id && first.hook === "on_claim") {
    const edit = db.update(project).set({
      defaults: sql`json_set(coalesce(${project.defaults}, '{"agentId":null,"icon":null}'), '$.instructions', ${first.instructions})`,
    }).where(and(eq(project.boardId, targetBoardId), eq(project.id, project_id),
      exists(db.select({ id: board.id }).from(board).where(guard))));
    [, [saved]] = await db.batch([edit, record(sql`changes() = 1`)]);
  } else {
    [saved] = await record(guard);
  }
  if (!saved) {
    if (shared && project_id) {
      if (actor.userId) {
        const fresh = await resolveProjectAccess(db, actor, project_id);
        if (!fresh) missing();
        if (!canManageProject(fresh.role)) forbidden();
      } else if (actor.agentId) {
        const fresh = await resolveAgentProjectAccess(db, actor, project_id);
        if (!fresh) missing();
        if (!canManageProject(fresh.role) || !fresh.sourceAgent.manageInstructions) forbidden();
      }
    }
    throw stale();
  }
  return { ...saved, changed: true, changed_hooks: changed.map(c => c.hook) };
}

export async function listInstructionHistory(db: TaskDatabase, actor: Actor, input: Input) {
  const parsed = instructionHistory.safeParse(input);
  if (!parsed.success) bad();
  const { project_id, before_version, hook = defaultInstructionHook } = parsed.data;
  let targetBoardId = actor.boardId;
  let shared = false;
  if (project_id && actor.userId) {
    const projectAccess = await resolveProjectAccess(db, actor, project_id);
    if (!projectAccess) missing();
    if (projectAccess.boardId !== actor.boardId) {
      targetBoardId = projectAccess.boardId;
      shared = true;
    }
  } else if (project_id && actor.agentId) {
    const agentAccess = await resolveAgentProjectAccess(db, actor, project_id);
    if (!agentAccess) missing();
    if (agentAccess.shared) {
      targetBoardId = agentAccess.boardId;
      shared = true;
    }
  }
  const { allowed, validProject } = shared
    ? { allowed: eq(board.id, targetBoardId), validProject: undefined }
    : access(db, actor, project_id);
  const [state, rows] = await db.batch([
    db.select({
      version: sql<number>`(${instructionVersion(db, targetBoardId)})`.as("version"),
      found: sql<number>`${validProject ?? sql`1`}`.as("found"),
    }).from(board).where(allowed),
    db.select({
      version: revision.version, instructions: revision.instructions,
      updated_at: revision.createdAt, updated_by: agent.name,
      source: log.source,
    }).from(revision)
      .innerJoin(board, eq(board.id, revision.boardId))
      .innerJoin(log, and(eq(log.boardId, revision.boardId), eq(log.version, revision.version)))
      .leftJoin(agent, and(eq(agent.id, revision.agentId), eq(agent.boardId, revision.boardId)))
      .where(and(allowed, validProject, scope(targetBoardId, project_id, hook),
        before_version ? lt(revision.version, before_version) : undefined))
      .orderBy(desc(revision.version)).limit(11),
  ]);
  if (!state[0]) {
    if (shared) missing();
    forbidden();
  }
  if (!state[0].found) missing();
  return {
    hook,
    version: state[0].version, history: rows.slice(0, 10),
    next_before_version: rows.length > 10 ? rows[9].version : null,
  };
}
