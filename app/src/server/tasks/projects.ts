import { Buffer } from "node:buffer";
import { prepareAttachment } from "../attachments/content.ts";
import { randomUUID } from "node:crypto";
import { and, eq, exists, isNull, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, project } from "../db/schema/board.ts";
import type { Actor } from "./identity.ts";
import {
  bad,
  fields,
  forbidden,
  missing,
  value,
  type Input,
} from "./validation.ts";

export async function saveProject(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  id?: string,
) {
  fields(input, "name", "color", "defaults");
  const attrs: Partial<typeof project.$inferInsert> = {};
  if (input.defaults !== undefined) {
    if (!actor.userId) forbidden();
    if (!input.defaults || typeof input.defaults !== "object" || Array.isArray(input.defaults)) bad();
    const options = input.defaults as Input;
    fields(options, "agentId", "repository", "instructions", "icon");
    const agentId = options.agentId ? value(options.agentId, 128) : null;
    if (agentId) {
      const [active] = await db.select({ id:agent.id }).from(agent).where(and(
        eq(agent.boardId, actor.boardId), eq(agent.id, agentId), isNull(agent.disabledAt)));
      if (!active) bad();
    }
    let icon = null;
    if (options.icon) {
      const data = value(options.icon, 32000);
      if (!data.startsWith("data:image/png;base64,")) bad();
      const bytes = Buffer.from(data.slice(22), "base64");
      if (bytes.length < 24 || bytes.readUInt32BE(16) > 64 || bytes.readUInt32BE(20) > 64) bad();
      icon = "data:image/png;base64," + prepareAttachment(bytes, "image/png").toString("base64");
    }
    attrs.defaults = { agentId, icon, repository: value(options.repository ?? "", 160, true),
      instructions: value(options.instructions ?? "", 1200, true) };
  }
  const output = { id:project.id, name:project.name, color:project.color, boardId:project.boardId,
    archivedAt:project.archivedAt, createdAt:project.createdAt };
  if (input.name !== undefined) attrs.name = value(input.name, 48);
  if (input.color !== undefined) {
    attrs.color = value(input.color, 7);
    if (!/^#[0-9a-f]{6}$/i.test(attrs.color)) bad();
  }
  const { agentId, boardId } = actor;
  const permission = agentId
    ? and(
        eq(agent.id, agentId),
        eq(agent.boardId, boardId),
        isNull(agent.disabledAt),
        eq(agent.manageProjects, true),
      )
    : undefined;
  // Include the permission in each write, so a concurrent revoke cannot slip
  // between a separate permission check and the mutation.
  const permissionQuery = () =>
    db.select({ id: agent.id }).from(agent).where(permission);
  if (id === undefined) {
    const { name, color } = attrs;
    if (!name || !color) bad();
    const newId = randomUUID();
    const createdAt = new Date();
    const insert = db.insert(project);
    const [created] = await (permission
      ? insert.select(
          db
            .select({
              id: sql<string>`${newId}`.as("id"),
              boardId: agent.boardId,
              name: sql<string>`${name}`.as("name"),
              color: sql<string>`${color}`.as("color"),
              createdAt: sql<Date>`${createdAt.getTime()}`.as("created_at"),
              defaults: sql`NULL`.as("defaults"),
              archivedAt: sql<Date | null>`NULL`.as("archived_at"),
            })
            .from(agent)
            .where(permission),
        )
      : insert.values({ id: newId, boardId, name, color, createdAt, defaults: attrs.defaults })
    ).returning(output);
    return created ?? forbidden();
  }
  if (!Object.keys(attrs).length) bad();
  const [updated] = await db
    .update(project)
    .set(attrs)
    .where(
      and(
        eq(project.id, id),
        eq(project.boardId, boardId),
        isNull(project.archivedAt),
        permission && exists(permissionQuery()),
      ),
    )
    .returning(output);
  if (updated) return updated;
  if (permission && !(await permissionQuery()).length) forbidden();
  return missing();
}
