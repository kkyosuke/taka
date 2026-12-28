import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { attachmentLimits } from "../../../shared/attachments.ts";
import { task, taskEvent } from "./task.ts";

export type ImageMarks = {
  width: number;
  height: number;
  circles: { x: number; y: number; radius: number }[];
};

export type RevisionMarks = ImageMarks & { strokes?: [number, number][][] };

export const taskAttachment = sqliteTable(
  "task_attachment",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id").notNull(),
    taskId: text("task_id").notNull(),
    shared: integer("shared", { mode: "boolean" }).notNull().default(false),
    deleteOnly: integer("delete_only", { mode: "boolean" }).notNull().default(false),
    submittedBy: text("submitted_by"),
    submittedAt: integer("submitted_at", { mode: "timestamp_ms" }),
    name: text("name").notNull(),
    media: text("media", { enum: ["image/png", "image/jpeg", "text/html"] }).notNull(),
    size: integer("size").notNull(),
    // Inline bytes are retained only until the verified copy has been committed.
    preview: text("preview"),
    objectKey: text("object_key"),
    sha256: text("sha256"),
    annotations: text("annotations", { mode: "json" }).$type<ImageMarks>(),
    migrateAfter: integer("migrate_after").notNull().default(0),
  },
  (a) => [
    foreignKey({
      columns: [a.boardId, a.taskId],
      foreignColumns: [task.boardId, task.id],
    }).onDelete("cascade"),
    index("task_attachment_board_task_id_idx").on(a.boardId, a.taskId, a.id),
    index("task_attachment_board_size_idx").on(a.boardId, a.size),
    index("task_attachment_artifacts_idx")
      .on(a.boardId, a.taskId, sql`${a.submittedAt} DESC`, sql`${a.id} DESC`)
      .where(sql`${a.submittedBy} IS NOT NULL`),
    check("task_attachment_name", sql`length(trim(${a.name})) BETWEEN 1 AND 160`),
    check("task_attachment_media", sql`${a.media} IN ('image/png', 'image/jpeg', 'text/html')`),
    uniqueIndex("task_attachment_object")
      .on(a.objectKey)
      .where(sql`object_key IS NOT NULL`),
    index("task_attachment_migration")
      .on(a.migrateAfter, a.id)
      .where(sql`object_key IS NULL`),
    check("task_attachment_size", sql`${a.size} BETWEEN 1 AND 524288`),
    check(
      "task_attachment_storage",
      sql`
    (${a.preview} IS NOT NULL AND length(${a.preview}) = ((${a.size} + 2) / 3) * 4
      AND ${a.objectKey} IS NULL AND ${a.sha256} IS NULL)
    OR (${a.preview} IS NULL AND ${a.objectKey} IS NOT NULL AND ${a.objectKey} GLOB 'attachments/?*'
      AND ${a.sha256} IS NOT NULL AND length(${a.sha256}) = 64)`,
    ),
  ],
);

// A write is collectable until the metadata change atomically adopts it.
export const attachmentCleanup = sqliteTable(
  "attachment_cleanup",
  {
    key: text("object_key").primaryKey(),
    staged: integer("staged", { mode: "boolean" }).notNull().default(false),
    dueAt: integer("due_at").notNull().default(0),
  },
  (q) => [index("attachment_cleanup_due").on(q.dueAt)],
);

// One image per revision round. A new submission never changes earlier marks.
export const revisionImage = sqliteTable(
  "revision_image",
  {
    replyId: text("reply_id").primaryKey().references(() => taskEvent.id, { onDelete: "cascade" }),
    attachmentId: text("attachment_id").notNull().references(() => taskAttachment.id, { onDelete: "cascade" }),
    marks: text("marks", { mode: "json" }).notNull().$type<RevisionMarks>(),
  },
  (r) => [
    index("revision_image_attachment_idx").on(r.attachmentId),
    check("revision_image_marks", sql`json_valid(${r.marks})
      AND json_type(${r.marks}, '$.circles') IS 'array'
      AND json_array_length(${r.marks}, '$.circles') <= ${sql.raw(String(attachmentLimits.circles))}
      AND coalesce(json_type(${r.marks}, '$.strokes'), 'array') = 'array'
      AND coalesce(json_array_length(${r.marks}, '$.strokes'), 0) <= ${sql.raw(String(attachmentLimits.strokes))}
      AND (json_array_length(${r.marks}, '$.circles') > 0 OR coalesce(json_array_length(${r.marks}, '$.strokes'), 0) > 0)`),
  ],
);


// Prevent delayed image retries from restoring a deleted attachment.
export const retiredAttachment = sqliteTable("retired_attachment", {
  id: text("id").primaryKey(),
});

// Extended document attachments and artifacts (Markdown, CSV, plain text up to 512 KiB; PDF up to 5 MiB).
export const taskDocument = sqliteTable(
  "task_document",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id").notNull(),
    taskId: text("task_id").notNull(),
    shared: integer("shared", { mode: "boolean" }).notNull().default(false),
    deleteOnly: integer("delete_only", { mode: "boolean" }).notNull().default(false),
    submittedBy: text("submitted_by"),
    submittedAt: integer("submitted_at", { mode: "timestamp_ms" }),
    name: text("name").notNull(),
    media: text("media", {
      enum: ["text/markdown", "text/csv", "text/plain", "application/pdf"],
    }).notNull(),
    size: integer("size").notNull(),
    objectKey: text("object_key").notNull(),
    sha256: text("sha256").notNull(),
  },
  (d) => [
    foreignKey({
      columns: [d.boardId, d.taskId],
      foreignColumns: [task.boardId, task.id],
    }).onDelete("cascade"),
    index("task_document_board_task_id_idx").on(d.boardId, d.taskId, d.id),
    index("task_document_board_size_idx").on(d.boardId, d.size),
    index("task_document_artifacts_idx")
      .on(d.boardId, d.taskId, sql`${d.submittedAt} DESC`, sql`${d.id} DESC`)
      .where(sql`${d.submittedBy} IS NOT NULL`),
    uniqueIndex("task_document_object").on(d.objectKey),
    check("task_document_name", sql`length(trim(${d.name})) BETWEEN 1 AND 160`),
    check(
      "task_document_media",
      sql`${d.media} IN ('text/markdown', 'text/csv', 'text/plain', 'application/pdf')`,
    ),
    check(
      "task_document_size",
      sql`(${d.media} = 'application/pdf' AND ${d.size} BETWEEN 1 AND 5242880) OR (${d.media} <> 'application/pdf' AND ${d.size} BETWEEN 1 AND 524288)`,
    ),
    check(
      "task_document_storage",
      sql`${d.objectKey} GLOB 'attachments/?*' AND length(${d.sha256}) = 64`,
    ),
  ],
);
