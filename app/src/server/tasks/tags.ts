import { randomUUID } from "node:crypto";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import { canEditProjectTasks, canManageProject } from "../../shared/sharing.ts";
import type { Actor } from "../actor.ts";
import { inJsonArray, type TaskDatabase } from "../db/queries.ts";
import { project } from "../db/schema/board.ts";
import { projectTag, task, taskTag } from "../db/schema/task.ts";
import { projectAccessExistsSql, resolveProjectAccess, resolveTaskAccess } from "./access.ts";
import { bad, conflict, fields, forbidden, missing, TaskError, value, type Input } from "./validation.ts";

type Tag = Pick<typeof projectTag.$inferSelect, "id" | "name" | "color">;
const parseTags = (raw: string): Tag[] => JSON.parse(raw);
const tagObject = sql`json_object('id', pt.id, 'name', pt.name, 'color', pt.color)`;

// Correlate with the already scoped project/task, including shared board queries.
export const projectTags = sql`(SELECT json_group_array(${tagObject} ORDER BY pt.name COLLATE NOCASE)
  FROM project_tag pt WHERE pt.project_id = ${project.id})`.mapWith(parseTags).as("tags");
export const taskTags = sql`(SELECT json_group_array(${tagObject} ORDER BY pt.name COLLATE NOCASE)
  FROM task_tag tt JOIN project_tag pt ON pt.id = tt.tag_id
  WHERE tt.task_id = task.id AND tt.project_id = task.project_id)`.mapWith(parseTags).as("tags");

async function manageGuard(db: TaskDatabase, actor: Actor, projectId: string) {
  if (!actor.userId) forbidden();
  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  if (!canManageProject(access.role)) forbidden();
  return projectAccessExistsSql(actor.userId, access.boardId, projectId, "manage");
}

export async function saveProjectTag(db: TaskDatabase, actor: Actor, projectId: string, input: Input, id?: string) {
  const guard = await manageGuard(db, actor, projectId);
  fields(input, "name", "color");
  const name = value(input.name, 48);
  const color = value(input.color, 7);
  if (!/^#[0-9a-f]{6}$/i.test(color)) bad();
  const output = { id: projectTag.id, name: projectTag.name, color: projectTag.color };
  const target = and(eq(projectTag.projectId, projectId), guard);
  try {
    const [saved] = id
      ? await db.update(projectTag).set({ name, color })
          .where(and(target, eq(projectTag.id, id))).returning(output)
      : await db.insert(projectTag)
          .select(sql`SELECT ${randomUUID()}, ${projectId}, ${name}, ${color} WHERE ${guard}`)
          .returning(output);
    return saved ?? missing();
  } catch (error) {
    if (String(error instanceof Error ? error.cause ?? error.message : error).includes("UNIQUE constraint failed"))
      throw new TaskError(409, "このプロジェクトには同じ名前のタグがあります。");
    throw error;
  }
}

export async function deleteProjectTag(db: TaskDatabase, actor: Actor, projectId: string, id: string) {
  const guard = await manageGuard(db, actor, projectId);
  const [deleted] = await db.delete(projectTag)
    .where(and(eq(projectTag.projectId, projectId), eq(projectTag.id, id), guard))
    .returning({ id: projectTag.id });
  return deleted ?? missing();
}

// A failed or same-project update leaves every link valid and therefore untouched.
export function clearMovedTaskTags(db: TaskDatabase, taskId: string) {
  return db.delete(taskTag).where(and(
    eq(taskTag.taskId, taskId),
    sql`${taskTag.projectId} IS NOT (SELECT project_id FROM task WHERE id = ${taskId})`,
  ));
}

export async function prepareTaskTags(
  db: TaskDatabase, userId: string, boardId: string, projectId: string | null, input: Input,
) {
  if (!Array.isArray(input.tagIds)) bad();
  const ids = input.tagIds.map(id => value(id, 128)).sort();
  if (new Set(ids).size !== ids.length) bad("タグが重複しています。");
  if (!projectId && ids.length) bad("タグを付けるにはプロジェクトを選択してください。");
  const access = projectId ? projectAccessExistsSql(userId, boardId, projectId, "edit") : undefined;
  const matches = projectId && ids.length
    ? db.select({ total: count() }).from(projectTag)
        .where(and(eq(projectTag.projectId, projectId), inJsonArray(projectTag.id, ids), access))
    : undefined;
  const isValid = async () => !matches || (await matches)[0].total === ids.length;
  if (!await isValid()) bad("選択したプロジェクトのタグを確認してください。");
  // Recheck the selection in the write in case a tag was just deleted.
  const available = matches ? sql`(${matches}) = ${ids.length}` : access;
  const revision = randomUUID();
  const previous = input.tagRevision;
  const guard = and(available, previous === undefined ? undefined :
    previous === null ? isNull(task.tagRevision) : eq(task.tagRevision, value(previous, 36)));
  return {
    ids, revision, guard, isValid,
    // The fresh revision only exists if the guarded task write in this batch
    // succeeded. A stale edit or an idempotent replay cannot touch old links.
    links(taskId: string) {
      const written = sql`EXISTS (SELECT 1 FROM task WHERE id = ${taskId} AND tag_revision = ${revision})`;
      return [
        db.delete(taskTag).where(and(eq(taskTag.taskId, taskId), written)),
        db.insert(taskTag).select(sql`SELECT ${taskId}, ${projectId}, value
          FROM json_each(${JSON.stringify(ids)}) WHERE ${written}`),
      ] as const;
    },
  };
}

// Existing AI and scheduled tasks can be classified without editing their content.
export async function updateTaskTags(db: TaskDatabase, actor: Actor, id: string, input: Input) {
  if (!actor.userId) forbidden();
  fields(input, "tagIds", "tagRevision");
  const access = await resolveTaskAccess(db, actor, id);
  if (!access) missing();
  if (!canEditProjectTasks(access.role)) forbidden();
  if (!access.projectId) bad("プロジェクトが設定されていません。");
  const selection = await prepareTaskTags(db, actor.userId, access.boardId, access.projectId, input);
  const update = db.update(task).set({ tagRevision: selection.revision })
    .where(and(
      eq(task.id, id), eq(task.boardId, access.boardId), eq(task.projectId, access.projectId),
      selection.guard, isNull(task.cancelledAt), isNull(task.ownerCompletedAt),
      sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id} AND kind = 'complete')`,
    )).returning({ id: task.id, tagRevision: task.tagRevision });
  const [[saved]] = await db.batch([update, ...selection.links(id)]);
  return saved ?? conflict();
}
