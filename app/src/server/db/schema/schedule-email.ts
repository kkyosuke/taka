import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { task } from "./task.ts";

// An overdue occurrence has no source task event. Keep its receipt for the
// whole discovery window, including after a successful or skipped delivery.
export const scheduleEmail = sqliteTable("schedule_email", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull().references(() => task.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  dueAt: integer("due_at").notNull(),
  status: text("status", { enum: ["pending", "sent", "skipped", "failed"] }).notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  firstAttemptAt: integer("first_attempt_at", { mode: "timestamp_ms" }),
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => [
  uniqueIndex("schedule_email_task_uidx").on(t.taskId),
  index("schedule_email_due_idx").on(t.status, t.nextAttemptAt),
  index("schedule_email_expiry_idx").on(t.dueAt),
  check("schedule_email_status", sql`${t.status} IN ('pending','sent','skipped','failed')`),
  check("schedule_email_attempts", sql`${t.attempts} >= 0`),
]);
