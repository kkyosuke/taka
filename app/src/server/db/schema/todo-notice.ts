import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { board } from "./board.ts";
import { task, taskEvent } from "./task.ts";

export const dependencyNotice = sqliteTable("todo_dependency_notice", {
  boardId: text("board_id").notNull().references(() => board.id),
  taskId: text("task_id").notNull().references(() => task.id, { onDelete: "cascade" }),
  eventId: text("event_id").notNull().references(() => taskEvent.id),
  at: integer("at", { mode: "timestamp_ms" }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.taskId, t.eventId] }),
  index("todo_dependency_board_at_idx").on(t.boardId, t.at),
]);

export const todoNoticeRead = sqliteTable("todo_notice_read", {
  boardId: text("board_id").notNull().references(() => board.id),
  taskId: text("task_id").notNull().references(() => task.id, { onDelete: "cascade" }),
  eventId: text("event_id").notNull().references(() => taskEvent.id),
  kind: text("kind", { enum: ["dependency", "stalled"] }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.boardId, t.taskId, t.eventId, t.kind] }),
  index("todo_notice_read_task_idx").on(t.taskId),
]);
