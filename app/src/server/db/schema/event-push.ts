import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { announcement, pushSubscription } from "./operations.ts";
import { taskEvent } from "./task.ts";

// A device can receive both the start and the completion of a scheduled run.
// Keep separate receipts, independent of email and the latest pending question.
export const eventPush = sqliteTable("event_push", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull().references(() => pushSubscription.endpoint, { onDelete: "cascade" }),
  topic: text("topic", { enum: ["completion", "schedule_start", "announcement"] }).notNull(),
  eventId: text("event_id").references(() => taskEvent.id, { onDelete: "cascade" }),
  announcementId: text("announcement_id").references(() => announcement.id, { onDelete: "cascade" }),
  dueAt: integer("due_at").notNull(),
  nextAt: integer("next_at"),
  attempts: integer("attempts").notNull().default(0),
  signalAt: integer("signal_at"),
}, (t) => [
  uniqueIndex("event_push_task_uidx").on(t.eventId, t.endpoint),
  uniqueIndex("event_push_announcement_uidx").on(t.announcementId, t.endpoint),
  index("event_push_next_idx").on(t.nextAt),
  index("event_push_due_idx").on(t.dueAt).where(sql`${t.eventId} IS NOT NULL`),
  index("event_push_device_idx").on(t.endpoint, t.signalAt),
  check("event_push_source", sql`
    (${t.topic} = 'announcement' AND ${t.announcementId} IS NOT NULL AND ${t.eventId} IS NULL) OR
    (${t.topic} IN ('completion','schedule_start') AND ${t.eventId} IS NOT NULL AND ${t.announcementId} IS NULL)`),
  check("event_push_attempts", sql`${t.attempts} >= 0`),
]);
