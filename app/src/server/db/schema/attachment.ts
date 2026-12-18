import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { task } from "./task.ts";

export const taskAttachment = sqliteTable("task_attachment", {
  id: text("id").primaryKey(),
  boardId: text("board_id").notNull(),
  taskId: text("task_id").notNull(),
  shared: integer("shared", { mode: "boolean" }).notNull().default(false),
  submittedBy: text("submitted_by"),
  submittedAt: integer("submitted_at", { mode: "timestamp_ms" }),
  name: text("name").notNull(),
  media: text("media", { enum: ["image/png", "image/jpeg", "text/html"] }).notNull(),
  size: integer("size").notNull(),
  // Base64 TEXT is portable across D1 and local SQLite. Size counts preview bytes, not encoding overhead.
  preview: text("preview").notNull(),
}, (a) => [
  foreignKey({
    columns: [a.boardId, a.taskId],
    foreignColumns: [task.boardId, task.id],
  }).onDelete("cascade"),
  index("task_attachment_board_task_id_idx").on(a.boardId, a.taskId, a.id),
  check("task_attachment_name", sql`length(trim(${a.name})) BETWEEN 1 AND 160`),
  check("task_attachment_media", sql`${a.media} IN ('image/png', 'image/jpeg', 'text/html')`),
  check("task_attachment_size", sql`${a.size} BETWEEN 1 AND 524288 AND length(${a.preview}) = ((${a.size} + 2) / 3) * 4`),
]);
