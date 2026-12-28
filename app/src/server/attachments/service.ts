import { previewDeleteOnly } from "./policy.ts";
import {
  attachmentLimits,
  isDocumentMedia,
  isImageAttachmentMedia,
  maxBytesForMedia,
  type AttachmentMediaType,
  type DocumentMediaType,
  type LegacyAttachmentMediaType,
} from "../../shared/attachments.ts";
import { canEditProjectTasks } from "../../shared/sharing.ts";
import { access, attachmentScope as scope, documentScope } from "./access.ts";
import { readObject, removeObject, stageObject, type AttachmentBucket } from "./storage.ts";
import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, lt, sql, type SQL } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { task } from "../db/schema/task.ts";
import {
  attachmentCleanup,
  retiredAttachment,
  taskAttachment as files,
  taskDocument as documents,
  type ImageMarks,
  type RevisionMarks,
} from "../db/schema/attachment.ts";
import { allowsAttachmentStorageChange, resolveBoardPlan, type BoardPlan } from "../plans/policy.ts";
import { boardPlanLimitSql, boardPlanQuery, planIdFromRow } from "../plans/service.ts";
import {
  projectAccessExistsSql,
  proxyAgentActiveSql,
  resolveAgentTaskAccess,
  resolveTaskAccess,
} from "../tasks/access.ts";
import type { Actor } from "../tasks/identity.ts";
import { bad, forbidden, missing, TaskError, type Input } from "../tasks/validation.ts";
import { jpegDimensions, mediaForName, prepareAttachment, readAttachmentBody } from "./content.ts";

const pageSize = 30;
const inRange = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n < max;

export type AttachmentMetadata = {
  deleteOnly: boolean;
  annotations: ImageMarks | null;
  id: string;
  name: string;
  media: AttachmentMediaType;
  size: number;
  shared: boolean;
  submittedBy: string | null;
  submittedAt: Date | null;
};

export function imageMarks(raw: string | null) {
  if (raw === null) return null;
  if (raw.length > 4096) bad();
  let data;
  try { data = JSON.parse(raw); } catch { bad(); }
  const { width, height, circles } = data ?? {};
  if (!inRange(width, 32769) || !width || !inRange(height, 32769) || !height ||
    !Array.isArray(circles) || circles.length > attachmentLimits.circles) bad();
  return { width, height, circles: circles.map(item => {
    const { x, y, radius } = item ?? {};
    if (!inRange(x,width) || !inRange(y,height) || !inRange(radius, Math.max(width,height)+1) || !radius) bad();
    return { x, y, radius };
  }) };
}

const metadata = {
  deleteOnly: files.deleteOnly,
  annotations: files.annotations,
  id: files.id,
  name: files.name,
  media: sql<AttachmentMediaType>`${files.media}`.as("media"),
  size: files.size,
  shared: files.shared,
  submittedBy: files.submittedBy,
  submittedAt: files.submittedAt,
};

const documentMetadata = {
  deleteOnly: documents.deleteOnly,
  annotations: sql<ImageMarks | null>`NULL`.as("annotations"),
  id: documents.id,
  name: documents.name,
  media: sql<AttachmentMediaType>`${documents.media}`.as("media"),
  size: documents.size,
  shared: documents.shared,
  submittedBy: documents.submittedBy,
  submittedAt: documents.submittedAt,
};

const validAttachmentId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function combinedBoardStorageSql(boardId: string) {
  return sql<number>`(SELECT coalesce(sum(size), 0) FROM task_attachment WHERE board_id = ${boardId}) + (SELECT coalesce(sum(size), 0) FROM task_document WHERE board_id = ${boardId})`;
}

function verifyTaskQuery(db: TaskDatabase, actor: Actor, taskId: string, version?: number, extraGuard?: SQL) {
  return db.select({ id: task.id }).from(task).where(
    and(eq(task.boardId, actor.boardId), eq(task.id, taskId), access(actor, taskId, version), extraGuard),
  );
}

async function verifyTask(db: TaskDatabase, actor: Actor, taskId: string, version?: number, extraGuard?: SQL) {
  const [row] = await verifyTaskQuery(db, actor, taskId, version, extraGuard);
  if (!row) missing();
}

function taskInProjectSql(taskId: string, boardId: string, projectId: string) {
  return sql`EXISTS (SELECT 1 FROM task t WHERE t.id = ${taskId} AND t.board_id = ${boardId} AND t.project_id = ${projectId})`;
}

async function resolveReadableAttachmentActor(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
): Promise<{ targetActor: Actor; guard?: SQL } | null> {
  if (actor.userId) {
    const taskAccess = await resolveTaskAccess(db, actor, taskId);
    if (!taskAccess) return null;
    if (taskAccess.boardId === actor.boardId) {
      return { targetActor: { boardId: taskAccess.boardId, userId: actor.userId } };
    }
    return {
      targetActor: { boardId: taskAccess.boardId, userId: actor.userId },
      guard: and(
        taskInProjectSql(taskId, taskAccess.boardId, taskAccess.projectId!),
        projectAccessExistsSql(actor.userId, taskAccess.boardId, taskAccess.projectId!, "read"),
      ),
    };
  }
  if (!actor.agentId) return null;
  const [ownTask] = await db
    .select({ id: task.id })
    .from(task)
    .where(and(eq(task.id, taskId), eq(task.boardId, actor.boardId)))
    .limit(1);
  if (ownTask) return { targetActor: actor };
  const agentAccess = await resolveAgentTaskAccess(db, actor, taskId);
  if (!agentAccess || !agentAccess.shared) return null;
  if (!canEditProjectTasks(agentAccess.role)) return null;
  return {
    targetActor: { boardId: agentAccess.boardId, agentId: agentAccess.effectiveAgentId },
    guard: and(
      taskInProjectSql(taskId, agentAccess.boardId, agentAccess.projectId!),
      proxyAgentActiveSql(
        agentAccess.effectiveAgentId,
        agentAccess.boardId,
        agentAccess.projectId!,
        agentAccess.memberUserId,
        actor.agentId,
        "edit",
      ),
    ),
  };
}

async function resolveWritableAttachmentAccess(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
): Promise<{ targetActor: Actor; shared: boolean; projectId: string | null; guard?: SQL } | null> {
  if (actor.agentId) {
    const [ownTask] = await db
      .select({ id: task.id, projectId: task.projectId })
      .from(task)
      .where(and(eq(task.id, taskId), eq(task.boardId, actor.boardId)))
      .limit(1);
    if (ownTask) {
      return { targetActor: actor, shared: false, projectId: ownTask.projectId };
    }
    const agentAccess = await resolveAgentTaskAccess(db, actor, taskId);
    if (!agentAccess || !agentAccess.shared) return null;
    if (!canEditProjectTasks(agentAccess.role)) forbidden();
    return {
      targetActor: { boardId: agentAccess.boardId, agentId: agentAccess.effectiveAgentId },
      shared: true,
      projectId: agentAccess.projectId,
      guard: and(
        taskInProjectSql(taskId, agentAccess.boardId, agentAccess.projectId!),
        proxyAgentActiveSql(
          agentAccess.effectiveAgentId,
          agentAccess.boardId,
          agentAccess.projectId!,
          agentAccess.memberUserId,
          actor.agentId,
          "edit",
        ),
      ),
    };
  }
  if (!actor.userId) return { targetActor: actor, shared: false, projectId: null };
  const taskAccess = await resolveTaskAccess(db, actor, taskId);
  if (!taskAccess) return null;
  if (taskAccess.boardId === actor.boardId) {
    return { targetActor: actor, shared: false, projectId: taskAccess.projectId };
  }
  if (!canEditProjectTasks(taskAccess.role)) forbidden();
  return {
    targetActor: { boardId: taskAccess.boardId, userId: actor.userId },
    shared: true,
    projectId: taskAccess.projectId,
    guard: and(
      taskInProjectSql(taskId, taskAccess.boardId, taskAccess.projectId!),
      projectAccessExistsSql(actor.userId, taskAccess.boardId, taskAccess.projectId!, "edit"),
    ),
  };
}

function isMissingDocumentsTable(error: unknown): boolean {
  let cur: unknown = error;
  for (let i = 0; i < 4 && cur; i++) {
    const msg = cur instanceof Error ? cur.message : String(cur);
    if (msg.includes("no such table: task_document")) return true;
    cur = typeof cur === "object" && cur !== null && "cause" in cur ? (cur as { cause?: unknown }).cause : null;
  }
  return false;
}

export async function shareAttachment(db: TaskDatabase, actor: Actor, taskId: string, id: string, shared: unknown): Promise<AttachmentMetadata> {
  if (!actor.userId) forbidden();
  if (typeof shared !== "boolean") bad();
  const writable = await resolveWritableAttachmentAccess(db, actor, taskId);
  if (!writable) missing();
  const [updatedLegacy] = await db.update(files).set({ shared }).where(and(
    scope(writable.targetActor, taskId),
    eq(files.id, id),
    eq(files.deleteOnly, false),
    writable.guard,
  )).returning(metadata);
  let updated: AttachmentMetadata | undefined = updatedLegacy;
  if (!updated) {
    try {
      const [updatedDoc] = await db.update(documents).set({ shared }).where(and(
        documentScope(writable.targetActor, taskId),
        eq(documents.id, id),
        eq(documents.deleteOnly, false),
        writable.guard,
      )).returning(documentMetadata);
      updated = updatedDoc;
    } catch (error) {
      if (!isMissingDocumentsTable(error)) throw error;
    }
  }
  if (!updated) {
    if (writable.shared) {
      const fresh = await resolveTaskAccess(db, actor, taskId);
      if (!fresh) missing();
      if (!canEditProjectTasks(fresh.role)) forbidden();
    }
    missing();
  }
  return updated;
}

export async function submitArtifact(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  version: number,
  name: string,
  data: string,
  bucket: AttachmentBucket,
) {
  if (!actor.agentId || !Number.isSafeInteger(version)) forbidden();
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.toString("base64") !== data || !name.isWellFormed()) bad();
  const media = mediaForName(name);
  const writable = await resolveWritableAttachmentAccess(db, actor, taskId);
  if (!writable) missing();
  const sharedEdit = writable.shared && writable.guard
    ? { originalActor: actor, guard: writable.guard }
    : undefined;
  return saveAttachmentCore(
    db,
    writable.targetActor,
    taskId,
    {
      name: name.trim(),
      media,
      contentType: media,
      rawMarks: null,
      sharing: null,
      retryId: null,
      policyNotice: null,
      readBody: async () => bytes,
    },
    bucket,
    undefined,
    version,
    sharedEdit,
  );
}

export async function listAttachments(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  cursor: string | null,
  artifactsOnly = false,
): Promise<{ attachments: AttachmentMetadata[]; cursor: string | null }> {
  if (cursor !== null && !validAttachmentId.test(cursor)) {
    const readable = await resolveReadableAttachmentActor(db, actor, taskId);
    if (!readable) missing();
    await verifyTask(db, readable.targetActor, taskId, undefined, readable.guard);
    bad();
  }
  const runList = async (targetActor: Actor, extraGuard?: SQL) => {
    const cursorSubmitted = cursor && artifactsOnly
      ? sql`coalesce(
          (SELECT submitted_at FROM task_attachment WHERE id=${cursor} AND board_id=${targetActor.boardId} AND task_id=${taskId}),
          (SELECT submitted_at FROM task_document WHERE id=${cursor} AND board_id=${targetActor.boardId} AND task_id=${taskId})
        )`
      : undefined;
    const afterLegacy = !cursor ? undefined : !artifactsOnly
      ? lt(files.id, cursor)
      : sql`(${files.submittedAt}, ${files.id}) < (${cursorSubmitted}, ${cursor})`;
    const afterDoc = !cursor ? undefined : !artifactsOnly
      ? lt(documents.id, cursor)
      : sql`(${documents.submittedAt}, ${documents.id}) < (${cursorSubmitted}, ${cursor})`;
    const legacySelect = db.select(metadata).from(files).where(
      and(scope(targetActor, taskId), extraGuard, artifactsOnly ? sql`${files.submittedBy} IS NOT NULL` : undefined, afterLegacy),
    );
    const docSelect = db.select(documentMetadata).from(documents).where(
      and(documentScope(targetActor, taskId), extraGuard, artifactsOnly ? sql`${documents.submittedBy} IS NOT NULL` : undefined, afterDoc),
    );
    const combined = legacySelect
      .unionAll(docSelect)
      .orderBy(...(artifactsOnly ? [sql`submitted_at DESC`] : []), sql`id DESC`)
      .limit(pageSize + 1);
    return db.batch([
      verifyTaskQuery(db, targetActor, taskId, undefined, extraGuard),
      combined,
    ]);
  };
  let [[taskRow], rows] = await runList(actor);
  if (!taskRow && (actor.userId || actor.agentId)) {
    const readable = await resolveReadableAttachmentActor(db, actor, taskId);
    if (readable && readable.targetActor.boardId !== actor.boardId) {
      [[taskRow], rows] = await runList(readable.targetActor, readable.guard);
    }
  }
  if (!taskRow) missing();
  const attachments = rows.slice(0, pageSize);
  return { attachments, cursor: rows.length > pageSize ? attachments.at(-1)!.id : null };
}

type AttachmentUpload = {
  name: string;
  media: AttachmentMediaType;
  contentType: string | undefined;
  rawMarks: string | null;
  sharing: string | null;
  retryId: string | null;
  policyNotice: string | null;
  readBody: () => Promise<Buffer>;
};

function compatibleContentType(media: AttachmentMediaType, contentType: string | undefined): boolean {
  if (!contentType) return false;
  if (contentType === media) return true;
  // Browsers/OSes frequently report generic text/plain or ms-excel MIME types for .md / .csv files.
  if (media === "text/markdown" && (contentType === "text/plain" || contentType === "text/x-markdown" || contentType === "application/octet-stream")) {
    return true;
  }
  if (media === "text/csv" && (contentType === "text/plain" || contentType === "application/vnd.ms-excel" || contentType === "application/csv")) {
    return true;
  }
  return false;
}

async function saveAttachmentCore(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  upload: AttachmentUpload,
  bucket: AttachmentBucket,
  plan?: BoardPlan,
  version?: number,
  sharedEdit?: { originalActor: Actor; guard: SQL },
): Promise<AttachmentMetadata> {
  if (actor.agentId && version === undefined) forbidden();
  await verifyTask(db, actor, taskId, version, sharedEdit?.guard);
  const { name, media, contentType, rawMarks, sharing, retryId, policyNotice } = upload;
  if (!name || name.length > 160 || /[/\\]/.test(name) || [...name].some((c) =>
    c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
    bad("ファイル名を確認してください。");
  if (!compatibleContentType(media, contentType))
    throw new TaskError(415, "ファイルの種類と拡張子が一致しません。");
  // Validate cheap headers before reading the payload and running pure-JS re-encoding.
  const marks = imageMarks(rawMarks);
  if (marks && (!actor.userId || media !== "image/jpeg")) bad();
  if (sharing !== null && (!actor.userId || sharing !== "assigned")) bad();
  // Share only on insert. A retried upload must not undo a later revocation.
  const shared = !!actor.agentId || sharing === "assigned";
  if (retryId !== null && (!actor.userId || !validAttachmentId.test(retryId) || marks || !isImageAttachmentMedia(media))) bad();
  const deleteOnly = !!actor.userId && previewDeleteOnly();
  const policyMismatch =
    actor.userId && (policyNotice !== (deleteOnly ? "delete-only-v1" : null) || (deleteOnly && !shared));
  if (retryId === null && policyMismatch)
    throw new TaskError(409, "添付の共有方法が変わりました。再読み込みして内容を確認してください。");

  const bytes = prepareAttachment(await upload.readBody(), media);
  const size = bytes.length;
  // Idempotent only for exactly the same owner's image on the same task.
  // Scope the lookup before comparing the name and digest. Never read cross-board data.
  async function existing() {
    if (retryId === null) return;
    const [[row], [retired], [takenLegacy], [takenDoc]] = await db.batch([
      db.select({ ...metadata, sha256: files.sha256 }).from(files)
        .where(and(scope(actor, taskId), eq(files.id, retryId))),
      db.select({ id: retiredAttachment.id }).from(retiredAttachment)
        .where(eq(retiredAttachment.id, retryId)),
      db.select({ id: files.id }).from(files)
        .where(eq(files.id, retryId))
        .limit(1),
      db.select({ id: documents.id }).from(documents)
        .where(eq(documents.id, retryId))
        .limit(1),
    ]);
    if (!row) {
      // Check before staging bytes and again atomically at INSERT.
      // Return the same 409 conflict for retired or cross-task/cross-board IDs to avoid leaking existence.
      if (retired || takenLegacy || takenDoc) throw new TaskError(409, "この添付IDは再送できません。画像を選び直してください。");
      return;
    }
    const { sha256, ...stored } = row;
    if (stored.submittedBy || stored.name !== name || stored.media !== media || stored.size !== size ||
        sha256 !== createHash("sha256").update(bytes).digest("hex"))
      throw new TaskError(409, "添付の内容が変わっています。画像を選び直してください。");
    return stored;
  }
  const saved = await existing();
  if (saved) return saved;
  // Exact replays above return the original policy, never an upgrade.
  if (policyMismatch)
    throw new TaskError(409, "添付の共有方法が変わりました。再読み込みして内容を確認してください。");

  const usageQuery = db
    .select({ used: combinedBoardStorageSql(actor.boardId).as("used") })
    .from(task)
    .where(and(eq(task.id, taskId), eq(task.boardId, actor.boardId)))
    .limit(1);
  let activePlan: BoardPlan;
  let usage: { used: number } | undefined;
  if (plan !== undefined) {
    activePlan = plan;
    [usage] = await usageQuery;
  } else {
    const [[planRow], [usageRow]] = await db.batch([boardPlanQuery(db, actor.boardId), usageQuery]);
    activePlan = resolveBoardPlan(planIdFromRow(planRow));
    usage = usageRow;
  }
  const limit = activePlan.attachmentStorageLimitBytes;
  const quotaError = () => new TaskError(413, "ボードの添付ファイル保存容量を超えます。不要な添付を削除するか、プラン画面からプランを変更してください。");
  if (!allowsAttachmentStorageChange(activePlan, Number(usage?.used ?? 0), size)) throw quotaError();
  // The capacity predicate is evaluated in the same INSERT as the write, so independent
  // concurrent uploads or concurrent downgrades cannot exceed the live board plan limit.
  const id = retryId ?? randomUUID();
  const { key, sha256 } = await stageObject(db, bucket, bytes);
  const storageLimitSql = boardPlanLimitSql(actor.boardId, "attachmentStorageLimitBytes");
  const combinedUsedSql = combinedBoardStorageSql(actor.boardId);
  const quotaPredicate = plan !== undefined
    ? (limit === null ? undefined : sql`(${combinedUsedSql}) <= ${limit - size}`)
    : sql`(${storageLimitSql} IS NULL OR (${combinedUsedSql}) + ${size} <= ${storageLimitSql})`;

  let stored: AttachmentMetadata | undefined;
  if (isDocumentMedia(media)) {
    const docMedia: DocumentMediaType = media;
    const [[insertedDoc]] = await db.batch([
      db.insert(documents).select(
        db.select({
          id: sql<string>`${id}`.as("id"),
          boardId: task.boardId,
          taskId: task.id,
          shared: sql<boolean>`${shared ? 1 : 0}`.as("shared"),
          deleteOnly: sql<boolean>`${deleteOnly ? 1 : 0}`.as("delete_only"),
          submittedBy: sql<string | null>`${actor.agentId ?? null}`.as("submitted_by"),
          submittedAt: sql<Date | null>`${actor.agentId ? Date.now() : null}`.as("submitted_at"),
          name: sql<string>`${name}`.as("name"),
          media: sql<DocumentMediaType>`${docMedia}`.as("media"),
          size: sql<number>`${size}`.as("size"),
          objectKey: sql<string>`${key}`.as("object_key"),
          sha256: sql<string>`${sha256}`.as("sha256"),
        }).from(task).where(and(
          eq(task.id, taskId),
          eq(task.boardId, actor.boardId),
          access(actor, taskId, version),
          sharedEdit?.guard,
          sql`EXISTS (SELECT 1 FROM attachment_cleanup WHERE object_key = ${key} AND staged = 1)`,
          sql`NOT EXISTS (SELECT 1 FROM retired_attachment WHERE id = ${id})`,
          sql`NOT EXISTS (SELECT 1 FROM task_attachment WHERE id = ${id})`,
          quotaPredicate,
        )),
      ).onConflictDoNothing({ target: documents.id }).returning(documentMetadata),
      db.delete(attachmentCleanup).where(and(
        eq(attachmentCleanup.key, key),
        sql`EXISTS (SELECT 1 FROM task_document WHERE id = ${id} AND object_key = ${key})`,
      )),
    ]);
    stored = insertedDoc;
  } else {
    const legacyMedia: LegacyAttachmentMediaType = media;
    const [insertedLegacy] = await db.insert(files).select(
      db.select({
        id: sql<string>`${id}`.as("id"),
        boardId: task.boardId,
        taskId: task.id,
        shared: sql<boolean>`${shared ? 1 : 0}`.as("shared"),
        deleteOnly: sql<boolean>`${deleteOnly ? 1 : 0}`.as("delete_only"),
        submittedBy: sql<string | null>`${actor.agentId ?? null}`.as("submitted_by"),
        submittedAt: sql<Date | null>`${actor.agentId ? Date.now() : null}`.as("submitted_at"),
        name: sql<string>`${name}`.as("name"),
        media: sql<LegacyAttachmentMediaType>`${legacyMedia}`.as("media"),
        size: sql<number>`${size}`.as("size"),
        preview: sql`NULL`.as("preview"),
        objectKey: sql<string>`${key}`.as("object_key"),
        sha256: sql<string>`${sha256}`.as("sha256"),
        annotations: sql`${marks ? JSON.stringify(marks) : null}`.as("annotations"),
        migrateAfter: sql`0`.as("migrate_after"),
      }).from(task).where(and(
        eq(task.id, taskId),
        eq(task.boardId, actor.boardId),
        access(actor, taskId, version),
        sharedEdit?.guard,
        sql`NOT EXISTS (SELECT 1 FROM retired_attachment WHERE id = ${id})`,
        sql`NOT EXISTS (SELECT 1 FROM task_document WHERE id = ${id})`,
        quotaPredicate,
      )),
    ).onConflictDoNothing({ target: files.id }).returning(metadata);
    stored = insertedLegacy;
  }

  if (!stored) {
    if (sharedEdit) {
      const fresh = await resolveWritableAttachmentAccess(db, sharedEdit.originalActor, taskId);
      if (!fresh) missing();
    }
    const replay = await existing();
    if (replay) return replay;
    await verifyTask(db, actor, taskId, version, sharedEdit?.guard);
    throw quotaError();
  }
  return stored;
}

export async function saveAttachment(
  db: TaskDatabase,
  actor: Actor,
  taskId: string,
  request: Request,
  bucket: AttachmentBucket,
  plan?: BoardPlan,
  version?: number,
) {
  if (actor.agentId && version === undefined) forbidden();
  const writable = await resolveWritableAttachmentAccess(db, actor, taskId);
  if (!writable) missing();
  const targetActor = writable.targetActor;
  const sharedEdit = writable.shared && writable.guard
    ? {
        originalActor: actor,
        guard: writable.guard,
      }
    : undefined;
  let name: string;
  try {
    name = decodeURIComponent(request.headers.get("x-attachment-name") ?? "").trim();
  } catch {
    await verifyTask(db, targetActor, taskId, version, sharedEdit?.guard);
    bad();
  }
  if (!name || name.length > 160 || /[/\\]/.test(name) || [...name].some((c) =>
    c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
    await verifyTask(db, targetActor, taskId, version, sharedEdit?.guard);
    bad("ファイル名を確認してください。");
  }
  let media: AttachmentMediaType;
  try {
    media = mediaForName(name);
  } catch (error) {
    await verifyTask(db, targetActor, taskId, version, sharedEdit?.guard);
    throw error;
  }
  const maxBytes = maxBytesForMedia(media);
  return saveAttachmentCore(
    db,
    targetActor,
    taskId,
    {
      name,
      media,
      contentType: request.headers.get("content-type")?.split(";")[0].trim().toLowerCase(),
      rawMarks: request.headers.get("X-Image-Marks"),
      sharing: request.headers.get("X-Attachment-Share"),
      retryId: request.headers.get("X-Attachment-Retry-Id"),
      policyNotice: request.headers.get("X-Attachment-Policy"),
      readBody: () => readAttachmentBody(request, maxBytes),
    },
    bucket,
    writable.shared ? undefined : plan,
    version,
    sharedEdit,
  );
}

export async function readAttachment(db: TaskDatabase, actor: Actor, taskId: string, id: string, bucket: AttachmentBucket) {
  if (!validAttachmentId.test(id)) missing();
  let targetActor = actor;
  let extraGuard: SQL | undefined;
  let sourceTable: "legacy" | "document" = "legacy";
  const fetchLegacy = async (who: Actor, guard?: SQL) => {
    const [row] = await db.select({
      name: files.name,
      media: files.media,
      preview: files.preview,
      key: files.objectKey,
      size: files.size,
      sha256: files.sha256,
    }).from(files).where(and(scope(who, taskId), guard, eq(files.id, id)));
    return row;
  };
  const fetchDocument = async (who: Actor, guard?: SQL) => {
    try {
      const [row] = await db.select({
        name: documents.name,
        media: documents.media,
        preview: sql<string | null>`NULL`.as("preview"),
        key: documents.objectKey,
        size: documents.size,
        sha256: documents.sha256,
      }).from(documents).where(and(documentScope(who, taskId), guard, eq(documents.id, id)));
      return row;
    } catch (error) {
      if (isMissingDocumentsTable(error)) return undefined;
      throw error;
    }
  };

  let legacyRow = await fetchLegacy(targetActor);
  let docRow = legacyRow ? undefined : await fetchDocument(targetActor);
  if (!legacyRow && !docRow && (actor.userId || actor.agentId)) {
    const readable = await resolveReadableAttachmentActor(db, actor, taskId);
    if (readable && readable.targetActor.boardId !== actor.boardId) {
      targetActor = readable.targetActor;
      extraGuard = readable.guard;
      legacyRow = await fetchLegacy(targetActor, extraGuard);
      docRow = legacyRow ? undefined : await fetchDocument(targetActor, extraGuard);
    }
  }
  const row = legacyRow ?? docRow;
  if (!row) missing();
  sourceTable = legacyRow ? "legacy" : "document";
  if (row.preview !== null) {
    return { name: row.name, media: row.media as AttachmentMediaType, bytes: new Uint8Array(Buffer.from(row.preview, "base64")) };
  }
  const bytes = await readObject(bucket, row.key!, row.size, row.sha256!);
  // A share, pause, assignment, or project membership can change while waiting for R2.
  if (targetActor.boardId !== actor.boardId) {
    const stillReadable = await resolveReadableAttachmentActor(db, actor, taskId);
    if (!stillReadable || stillReadable.targetActor.boardId !== targetActor.boardId) missing();
    extraGuard = stillReadable.guard;
  }
  const [current] = sourceTable === "legacy"
    ? await db.select({ id: files.id }).from(files)
        .where(and(scope(targetActor, taskId), extraGuard, eq(files.id, id), eq(files.objectKey, row.key!)))
    : await db.select({ id: documents.id }).from(documents)
        .where(and(documentScope(targetActor, taskId), extraGuard, eq(documents.id, id), eq(documents.objectKey, row.key!)));
  if (!current) missing();
  return { name: row.name, media: row.media as AttachmentMediaType, bytes };
}

export async function deleteAttachment(db: TaskDatabase, actor: Actor, taskId: string, id: string, bucket: AttachmentBucket) {
  if (!validAttachmentId.test(id)) missing();
  if (!actor.userId) forbidden();
  const writable = await resolveWritableAttachmentAccess(db, actor, taskId);
  if (!writable) missing();
  const legacyTarget = and(
    scope(writable.targetActor, taskId),
    eq(files.id, id),
    writable.guard,
  );
  // Record only the random ID and delete atomically inside the same D1 batch.
  const [, [legacyRow]] = await db.batch([
    db.insert(retiredAttachment).select(
      db.select({ id: files.id }).from(files).where(and(legacyTarget, eq(files.deleteOnly, true))),
    ),
    db.delete(files).where(legacyTarget).returning({ key: files.objectKey }),
  ]);
  let row = legacyRow;
  if (!row) {
    const docTarget = and(
      documentScope(writable.targetActor, taskId),
      eq(documents.id, id),
      writable.guard,
    );
    try {
      const [, [docRow]] = await db.batch([
        db.insert(attachmentCleanup).select(
          db.select({
            key: documents.objectKey,
            staged: sql<boolean>`0`.as("staged"),
            dueAt: sql<number>`0`.as("due_at"),
          }).from(documents).where(docTarget),
        ).onConflictDoNothing({ target: attachmentCleanup.key }),
        db.delete(documents).where(docTarget).returning({ key: documents.objectKey }),
      ]);
      row = docRow;
    } catch (error) {
      if (!isMissingDocumentsTable(error)) throw error;
    }
  }
  if (!row) {
    if (writable.shared) {
      const fresh = await resolveTaskAccess(db, actor, taskId);
      if (!fresh) missing();
      if (!canEditProjectTasks(fresh.role)) forbidden();
    }
    missing();
  }
  // D1 revoked access and durably queued deletion in the same statement.
  if (row.key) await removeObject(db, bucket, row.key).catch(() => {});
}

// Pen paths accompany revisions only. Uploaded screenshots already include the ink.
function revisionMarks(input: unknown): RevisionMarks {
  if (!input || typeof input !== "object" || JSON.stringify(input).length > 32768) bad();
  const { width, height, circles, strokes = [] } = input as Input;
  const marks = imageMarks(JSON.stringify({ width, height, circles }));
  if (!marks || !Array.isArray(strokes) || strokes.length > attachmentLimits.strokes) bad();
  if (!strokes.length) {
    if (!marks.circles.length) bad("修正箇所に書き込んでください。");
    return marks;
  }
  let total = 0;
  for (const path of strokes) {
    if (!Array.isArray(path) || !path.length) bad();
    total += path.length;
    if (total > attachmentLimits.points) bad();
    for (const point of path) {
      if (!Array.isArray(point) || point.length !== 2 ||
        !inRange(point[0], marks.width) || !inRange(point[1], marks.height)) bad();
    }
  }
  return { ...marks, strokes };
}

// The coordinates refer to the saved preview, not the size of the DOM element.
export async function validateRevisionImage(
  db: TaskDatabase, actor: Actor, taskId: string, raw: unknown, bucket: AttachmentBucket,
) {
  if (!actor.userId) forbidden();
  if (!raw || typeof raw !== "object") bad();
  const { attachmentId, marks: input } = raw as Input;
  if (typeof attachmentId !== "string" || !validAttachmentId.test(attachmentId) || !input) bad();
  const marks = revisionMarks(input);
  const writable = await resolveWritableAttachmentAccess(db, actor, taskId);
  if (!writable) missing();
  const [file] = await db.select({ shared: files.shared, by: files.submittedBy, media: files.media })
    .from(files).where(and(scope(writable.targetActor, taskId), eq(files.id, attachmentId)));
  if (!file?.shared || !file.by || !isImageAttachmentMedia(file.media))
    throw new TaskError(409, "共有中の画像の成果物を選び直すか、書き込みを外してください。");
  const { bytes, media } = await readAttachment(db, actor, taskId, attachmentId, bucket);
  const data = Buffer.from(bytes);
  const size = media === "image/png"
    ? { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
    : jpegDimensions(data);
  if (marks.width !== size.width || marks.height !== size.height)
    bad("画像のサイズが一致しません。成果物を開き直してください。");
  return { attachmentId, marks };
}
