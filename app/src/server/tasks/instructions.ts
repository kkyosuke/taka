import { and, desc, eq, exists, isNull, lt, notExists, sql, type SQL } from "drizzle-orm";
import { instructionChange, instructionHistory, instructionScope } from "@taka/mcp/instructions";
import { activeAgentOnBoard, type TaskDatabase } from "../db/queries.ts";
import { agent, board, project } from "../db/schema/board.ts";
import { instructionRevision as revision } from "../db/schema/instructions.ts";
import { userRestriction } from "../db/schema/operations.ts";
import type { Actor } from "./identity.ts";
import { bad, forbidden, missing, TaskError, type Input } from "./validation.ts";

// The last version across all scopes is the cheap invalidation signal for MCP.
export function instructionVersion(db: TaskDatabase, boardId: string) {
  return db.select({ version: sql<number>`coalesce(max(${revision.version}), 0)`.as("version") })
    .from(revision).where(eq(revision.boardId, boardId));
}

export const projectInstructionVersion = sql<number>`coalesce((
  select max(version) from instruction_revision
  where board_id = ${project.boardId} and project_id = ${project.id}
), 0)`;

function scope(boardId: string, projectId?: string) {
  return and(eq(revision.boardId, boardId),
    projectId ? eq(revision.projectId, projectId) : isNull(revision.projectId));
}

// project.defaults remains the source of the current project text, including
// projects created before revision tracking was introduced.
export const projectInstructionText = sql<string>`coalesce(json_extract(${project.defaults}, '$.instructions'), '')`;

function currentText(db: TaskDatabase, boardId: string, projectId?: string) {
  if (projectId) return db.select({ text: projectInstructionText }).from(project)
    .where(and(eq(project.id, projectId), eq(project.boardId, boardId)));
  return db.select({ text: revision.instructions }).from(revision)
    .where(scope(boardId)).orderBy(desc(revision.version)).limit(1);
}

function appendRevision(db: TaskDatabase, actor: Actor, projectId: string | null, instructions: string, condition: SQL) {
  return db.insert(revision).select(db.select({
    boardId: board.id,
    version: sql<number>`(${instructionVersion(db, actor.boardId)}) + 1`.as("version"),
    projectId: sql<string | null>`${projectId}`.as("project_id"),
    agentId: sql<string | null>`${actor.agentId ?? null}`.as("agent_id"),
    instructions: sql<string>`${instructions}`.as("instructions"),
    createdAt: sql<Date>`${Date.now()}`.as("created_at"),
  }).from(board).where(and(eq(board.id, actor.boardId), condition)))
    .returning({ version: revision.version });
}

// Run immediately after a guarded project write in the same SQLite / D1 batch.
// A rejected write must not create a history row, even if the text matches.
export function recordProjectInstructions(db: TaskDatabase, actor: Actor, projectId: string, instructions: string) {
  return appendRevision(db, actor, projectId, instructions, sql`changes() = 1`);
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

export async function getInstructions(db: TaskDatabase, actor: Actor, input: Input) {
  const parsed = instructionScope.safeParse(input);
  if (!parsed.success) bad();
  const { project_id } = parsed.data;
  const { allowed, validProject, writable } = access(db, actor, project_id);
  const latest = (id?: string) => currentText(db, actor.boardId, id);
  // One snapshot for both texts, permissions and the optimistic write version.
  const [row] = await db.select({
    version: sql<number>`(${instructionVersion(db, actor.boardId)})`,
    instructions: sql<string>`coalesce((${latest(project_id)}), '')`,
    can_update: sql<number>`${writable}`,
    ...(project_id ? {
      board_instructions: sql<string>`coalesce((${latest()}), '')`,
      found: sql<number>`${validProject}`,
    } : {}),
  }).from(board).where(allowed);
  if (!row) forbidden();
  if (project_id && !row.found) missing();
  return {
    version: row.version, instructions: row.instructions, can_update: !!row.can_update,
    ...(project_id ? { project_id, board_instructions: row.board_instructions } : {}),
  };
}

export async function updateInstructions(db: TaskDatabase, actor: Actor, input: Input) {
  const parsed = instructionChange.safeParse(input);
  if (!parsed.success) bad();
  const { project_id, version, instructions } = parsed.data;
  const { allowed, validProject, writable } = access(db, actor, project_id);
  const fresh = sql`(${instructionVersion(db, actor.boardId)}) = ${version}`;
  const guard = and(allowed, writable, validProject, fresh);
  let saved: { version: number } | undefined;
  if (project_id) {
    // Preserve the default assignee and icon. Only the winning write appends a revision.
    const edit = db.update(project).set({
      defaults: sql`json_set(coalesce(${project.defaults}, '{"agentId":null,"icon":null}'), '$.instructions', ${instructions})`,
    }).where(and(eq(project.boardId, actor.boardId), eq(project.id, project_id),
      exists(db.select({ id: board.id }).from(board).where(guard)),
      sql`${projectInstructionText} <> ${instructions}`));
    const [, [result]] = await db.batch([edit, recordProjectInstructions(db, actor, project_id, instructions)]);
    saved = result;
  } else {
    const latest = currentText(db, actor.boardId);
    [saved] = await appendRevision(db, actor, null, instructions,
      and(guard, sql`coalesce((${latest}), '') <> ${instructions}`)!);
  }
  if (saved) return { ...saved, changed: true };
  const current = await getInstructions(db, actor, { project_id });
  if (!current.can_update) forbidden();
  if (current.version !== version || current.instructions !== instructions)
    throw new TaskError(409, "ルールが更新されました。最新版を確認してください。");
  return { version, changed: false };
}

export async function listInstructionHistory(db: TaskDatabase, actor: Actor, input: Input) {
  const parsed = instructionHistory.safeParse(input);
  if (!parsed.success) bad();
  const { project_id, before_version } = parsed.data;
  const { allowed, validProject } = access(db, actor, project_id);
  const [state, rows] = await db.batch([
    db.select({
      version: sql<number>`(${instructionVersion(db, actor.boardId)})`.as("version"),
      found: sql<number>`${validProject ?? sql`1`}`.as("found"),
    }).from(board).where(allowed),
    db.select({
      version: revision.version, instructions: revision.instructions,
      updated_at: revision.createdAt, updated_by: agent.name,
    }).from(revision).innerJoin(board, eq(board.id, revision.boardId))
      .leftJoin(agent, and(eq(agent.id, revision.agentId), eq(agent.boardId, revision.boardId)))
      .where(and(allowed, validProject, scope(actor.boardId, project_id),
        before_version ? lt(revision.version, before_version) : undefined))
      .orderBy(desc(revision.version)).limit(11),
  ]);
  if (!state[0]) forbidden();
  if (!state[0].found) missing();
  return {
    version: state[0].version, history: rows.slice(0, 10),
    next_before_version: rows.length > 10 ? rows[9].version : null,
  };
}
