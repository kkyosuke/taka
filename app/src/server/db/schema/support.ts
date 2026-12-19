import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";

export const supportInquiry = sqliteTable("support_inquiry", {
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  receivedAt: integer("received_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.id] }),
  index("support_inquiry_user_time_idx").on(t.userId, t.receivedAt),
  index("support_inquiry_receipt_idx").on(t.receivedAt, t.userId, t.id),
]);
