import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { task } from "../db/schema/task.ts";
import { taskAttachment as files } from "../db/schema/attachment.ts";
import { allowsAttachmentStorageChange, resolveBoardPlan, type BoardPlan } from "../plans/policy.ts";
import type { Actor } from "../tasks/identity.ts";
import { bad, forbidden, missing, TaskError } from "../tasks/validation.ts";
import { mediaForName, prepareAttachment, readAttachmentBody } from "./content.ts";

const pageSize = 30;
const metadata = { id: files.id, name: files.name, media: files.media, size: files.size };
const validAttachmentId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function scope(actor: Actor, taskId: string) {
  if (!actor.userId) forbidden();
  return and(eq(files.boardId, actor.boardId), eq(files.taskId, taskId));
}
async function verifyTask(db: TaskDatabase, actor: Actor, taskId: string) {
  if (!actor.userId) forbidden();
  const [row] = await db.select({ id: task.id }).from(task).where(
    and(eq(task.boardId, actor.boardId), eq(task.id, taskId)),
  );
  if (!row) missing();
}

export async function listAttachments(db: TaskDatabase, actor: Actor, taskId: string, cursor: string | null) {
  await verifyTask(db, actor, taskId);
  if (cursor !== null && !validAttachmentId.test(cursor)) bad();
  const results = await db.select(metadata).from(files).where(
    and(scope(actor, taskId), cursor ? lt(files.id, cursor) : undefined),
  ).orderBy(desc(files.id)).limit(pageSize + 1);
  const attachments = results.slice(0, pageSize);
  return { attachments, cursor: results.length > pageSize ? attachments.at(-1)!.id : null };
}

export async function saveAttachment(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  request: Request,
  plan: BoardPlan = resolveBoardPlan(),
) {
  await verifyTask(db, actor, taskId);
  let name: string;
  try {
    name = decodeURIComponent(request.headers.get("x-attachment-name") ?? "").trim();
  } catch {
    bad();
  }
  if (!name || name.length > 160 || /[/\\]/.test(name) || [...name].some((c) =>
    c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
    bad("ファイル名を確認してください。");
  const media = mediaForName(name);
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== media)
    throw new TaskError(415, "ファイルの種類と拡張子が一致しません。");
  const bytes = prepareAttachment(await readAttachmentBody(request), media);
  const size = bytes.length;
  const limit = plan.attachmentStorageLimitBytes;
  const quotaError = () => new TaskError(413, "ボードの添付ファイル保存容量を超えます。");
  if (!allowsAttachmentStorageChange(plan, 0, size)) throw quotaError();
  // The capacity predicate is evaluated in the same INSERT as the write, so independent
  // concurrent uploads cannot both claim the same remaining capacity once configured.
  const id = randomUUID();
  const [stored] = await db.insert(files).select(
    db.select({
      id: sql<string>`${id}`.as("id"),
      boardId: task.boardId,
      taskId: task.id,
      name: sql<string>`${name}`.as("name"),
      media: sql<typeof media>`${media}`.as("media"),
      size: sql<number>`${size}`.as("size"),
      preview: sql<string>`${bytes.toString("base64")}`.as("preview"),
    }).from(task).where(and(
      eq(task.id, taskId),
      eq(task.boardId, actor.boardId),
      limit === null ? undefined :
        sql`(SELECT coalesce(sum(size), 0) FROM task_attachment WHERE board_id = ${actor.boardId}) <= ${limit - size}`,
    )),
  ).returning(metadata);
  if (!stored) {
    await verifyTask(db, actor, taskId);
    throw quotaError();
  }
  return stored;
}

export async function readAttachment(db: TaskDatabase, actor: Actor, taskId: string, id: string) {
  if (!validAttachmentId.test(id)) missing();
  const [row] = await db.select({ media: files.media, preview: files.preview }).from(files)
    .where(and(scope(actor, taskId), eq(files.id, id)));
  if (!row) missing();
  return { media: row.media, bytes: new Uint8Array(Buffer.from(row.preview, "base64")) };
}

export async function deleteAttachment(db: TaskDatabase, actor: Actor, taskId: string, id: string) {
  if (!validAttachmentId.test(id)) missing();
  const [row] = await db.delete(files).where(and(scope(actor, taskId), eq(files.id, id)))
    .returning({ id: files.id });
  if (!row) missing();
}
