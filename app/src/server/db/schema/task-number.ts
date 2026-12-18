import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { board } from "./board.ts";
import { task } from "./task.ts";

export const taskNumber = sqliteTable("task_number", {
  taskId: text("task_id").primaryKey().references(() => task.id, { onDelete: "cascade" }),
  boardId: text("board_id").notNull().references(() => board.id),
  number: integer("number").notNull(),
}, (t) => [
  uniqueIndex("task_number_board_uidx").on(t.boardId, t.number),
  check("task_number_positive", sql`typeof(${t.number}) = 'integer' AND ${t.number} BETWEEN 1 AND 9007199254740991`),
]);

export const taskNumberCounter = sqliteTable("task_number_counter", {
  boardId: text("board_id").primaryKey().references(() => board.id),
  lastNumber: integer("last_number").notNull(),
}, (t) => [
  check("task_number_counter_positive", sql`typeof(${t.lastNumber}) = 'integer' AND ${t.lastNumber} BETWEEN 1 AND 9007199254740991`),
]);
