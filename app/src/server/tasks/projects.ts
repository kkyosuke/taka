import { projectInstructionLimit } from "@taka/mcp/instruction-hooks";
import { canManageProject } from "../../shared/sharing.ts";
import { projectInstructionText, projectInstructionVersion, recordProjectInstructions } from "./instructions.ts";
import { Buffer } from "node:buffer";
import { pngDimensions, prepareAttachment } from "../attachments/content.ts";
import { randomUUID } from "node:crypto";
import { and, eq, exists, isNull, sql } from "drizzle-orm";
import { activeAgentOnBoard, type TaskDatabase } from "../db/queries.ts";
import { agent, project } from "../db/schema/board.ts";
import {
  projectAccessExistsSql,
  resolveAgentOwner,
  resolveAgentProjectAccess,
  resolveAssignableProjectAgent,
  resolveProjectAccess,
} from "./access.ts";
import type { Actor } from "../actor.ts";
import {
  bad,
  fields,
  forbidden,
  missing,
  TaskError,
  value,
  type Input,
} from "./validation.ts";

export async function saveProject(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  id?: string,
) {
  fields(input, "name", "color", "defaults", "instructionsVersion");
  if (input.instructionsVersion !== undefined &&
    (!id || !input.defaults || !Number.isSafeInteger(input.instructionsVersion))) bad();
  const attrs: Partial<typeof project.$inferInsert> = {};
  if (input.defaults !== undefined) {
    if (!actor.userId) forbidden();
    if (!input.defaults || typeof input.defaults !== "object" || Array.isArray(input.defaults)) bad();
    const options = input.defaults as Input;
    fields(options, "agentId", "instructions", "icon");
    const agentId = options.agentId ? value(options.agentId, 128) : null;
    let icon = null;
    if (options.icon) {
      const data = value(options.icon, 32000);
      if (!data.startsWith("data:image/png;base64,")) bad();
      const bytes = Buffer.from(data.slice(22), "base64");
      let width: number;
      let height: number;
      try {
        ({ width, height } = pngDimensions(bytes));
      } catch {
        bad();
      }
      if (width > 64 || height > 64) bad();
      icon = "data:image/png;base64," + prepareAttachment(bytes, "image/png").toString("base64");
    }
    attrs.defaults = { agentId, icon,
      instructions: value(options.instructions ?? "", projectInstructionLimit, true) };
  }
  const output = { id:project.id, name:project.name, color:project.color, boardId:project.boardId,
    archivedAt:project.archivedAt, createdAt:project.createdAt };
  if (input.name !== undefined) attrs.name = value(input.name, 48);
  if (input.color !== undefined) {
    attrs.color = value(input.color, 7);
    if (!/^#[0-9a-f]{6}$/i.test(attrs.color)) bad();
  }
  const { agentId } = actor;
  let targetBoardId = actor.boardId;
  let sharedManageGuard: ReturnType<typeof projectAccessExistsSql> | undefined;
  let sharedAgentManageGuard: ReturnType<typeof and> | undefined;
  if (id !== undefined && actor.userId) {
    const projectAccess = await resolveProjectAccess(db, actor, id);
    if (!projectAccess) missing();
    if (!canManageProject(projectAccess.role)) forbidden();
    if (projectAccess.boardId !== actor.boardId) {
      targetBoardId = projectAccess.boardId;
      sharedManageGuard = projectAccessExistsSql(actor.userId, targetBoardId, id, "manage");
    }
  } else if (id !== undefined && agentId) {
    const ownerCtx = await resolveAgentOwner(db, actor);
    if (!ownerCtx || !ownerCtx.manageProjects) forbidden();
    const agentAccess = await resolveAgentProjectAccess(db, actor, id, ownerCtx);
    if (!agentAccess) missing();
    if (agentAccess.shared) {
      if (!canManageProject(agentAccess.role)) forbidden();
      targetBoardId = agentAccess.boardId;
      sharedAgentManageGuard = and(
        projectAccessExistsSql(agentAccess.memberUserId, targetBoardId, id, "manage"),
        exists(
          db
            .select({ id: agent.id })
            .from(agent)
            .where(and(activeAgentOnBoard(actor.boardId, agentId), eq(agent.manageProjects, true))),
        ),
      );
    }
  }
  const effectiveActor: Actor =
    targetBoardId !== actor.boardId && actor.userId
      ? { boardId: targetBoardId, userId: actor.userId }
      : actor;
  // Guard the acting AI or the owner/admin's choice of default AI at write time.
  const defaultId = attrs.defaults?.agentId;
  let resolvedDefaultAgent: Awaited<ReturnType<typeof resolveAssignableProjectAgent>> | undefined;
  if (!agentId && defaultId) {
    resolvedDefaultAgent = await resolveAssignableProjectAgent(db, targetBoardId, id ?? null, defaultId);
    if (!resolvedDefaultAgent) bad("有効な担当 AI を選択してください。");
    attrs.defaults = { ...attrs.defaults!, agentId: resolvedDefaultAgent.agentId };
  }
  const permission = agentId && !sharedAgentManageGuard
    ? and(activeAgentOnBoard(targetBoardId, agentId), eq(agent.manageProjects, true))
    : undefined;
  const unavailable = () => agentId ? forbidden() : bad("有効な担当 AI を選択してください。");
  const permissionQuery = () =>
    db.select({ id: agent.id }).from(agent).where(permission);
  if (id === undefined) {
    const { name, color } = attrs;
    if (!name || !color) bad();
    const newId = randomUUID();
    const createdAt = new Date();
    const insert = db.insert(project);
    const create = (permission
      ? insert.select(
          db
            .select({
              id: sql<string>`${newId}`.as("id"),
              boardId: agent.boardId,
              name: sql<string>`${name}`.as("name"),
              color: sql<string>`${color}`.as("color"),
              createdAt: sql<Date>`${createdAt.getTime()}`.as("created_at"),
              defaults: sql`${attrs.defaults ? JSON.stringify(attrs.defaults) : null}`.as("defaults"),
              archivedAt: sql<Date | null>`NULL`.as("archived_at"),
            })
            .from(agent)
            .where(permission),
        )
      : resolvedDefaultAgent
        ? insert.select(
            db
              .select({
                id: sql<string>`${newId}`.as("id"),
                boardId: sql<string>`${targetBoardId}`.as("board_id"),
                name: sql<string>`${name}`.as("name"),
                color: sql<string>`${color}`.as("color"),
                createdAt: sql<Date>`${createdAt.getTime()}`.as("created_at"),
                defaults: sql`${JSON.stringify(attrs.defaults)}`.as("defaults"),
                archivedAt: sql<Date | null>`NULL`.as("archived_at"),
              })
              .from(agent)
              .where(and(eq(agent.boardId, targetBoardId), eq(agent.id, resolvedDefaultAgent.agentId), resolvedDefaultAgent.guardSql))
              .limit(1),
          )
        : insert.values({ id: newId, boardId: targetBoardId, name, color, createdAt, defaults: attrs.defaults })
    ).returning(output);
    const [created] = attrs.defaults?.instructions
      ? (await db.batch([create, recordProjectInstructions(db, effectiveActor, newId, attrs.defaults.instructions)]))[0]
      : await create;
    return created ?? unavailable();
  }
  if (!Object.keys(attrs).length) bad();
  // Project edits may change only the name, icon or assignee. Compare the
  // text before saving and guard that snapshot on the write itself.
  const target = and(eq(project.id, id), eq(project.boardId, targetBoardId), isNull(project.archivedAt));
  const previous = attrs.defaults
    ? (await db.select({ text: projectInstructionText }).from(project).where(target))[0]
    : undefined;
  if (attrs.defaults && !previous) missing();
  const update = db
    .update(project)
    .set(attrs)
    .where(
      and(
        target,
        sharedManageGuard,
        sharedAgentManageGuard,
        previous && sql`${projectInstructionText} = ${previous.text}`,
        permission && exists(permissionQuery()),
        resolvedDefaultAgent?.guardSql,
        // A project form opened before an MCP edit must not restore the old rules.
        attrs.defaults ? sql`${projectInstructionVersion} = ${input.instructionsVersion ?? 0}` : undefined,
      ),
    )
    .returning(output);
  const [updated] = attrs.defaults && previous && attrs.defaults.instructions !== previous.text
    ? (await db.batch([update, recordProjectInstructions(db, effectiveActor, id, attrs.defaults.instructions)]))[0]
    : await update;
  if (updated) return updated;
  if (sharedManageGuard && actor.userId) {
    const fresh = await resolveProjectAccess(db, actor, id);
    if (!fresh) missing();
    if (!canManageProject(fresh.role)) forbidden();
  }
  if (sharedAgentManageGuard && agentId) {
    const fresh = await resolveAgentProjectAccess(db, actor, id);
    if (!fresh) missing();
    if (!canManageProject(fresh.role) || !fresh.sourceAgent.manageProjects) forbidden();
  }
  if (permission && !(await permissionQuery()).length) unavailable();
  if (resolvedDefaultAgent) {
    const stillValid = await resolveAssignableProjectAgent(db, targetBoardId, id, defaultId!);
    if (!stillValid) unavailable();
  }
  if (previous) throw new TaskError(409, "ルールが更新されました。プロジェクトを開き直してください。");
  return missing();
}
