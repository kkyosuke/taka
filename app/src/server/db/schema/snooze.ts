import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { taskEvent } from "./task.ts";

export const snooze = sqliteTable("task_snooze", {
  questionId: text("question_id").primaryKey().references(() => taskEvent.id, { onDelete: "cascade" }),
  until: integer("until", { mode: "timestamp_ms" }).notNull(),
});
