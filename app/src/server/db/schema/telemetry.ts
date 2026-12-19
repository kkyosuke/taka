import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { systemLog } from "./operations.ts";

// The error receipt is the existing system log ID. No duplicate request data.
export const diagnostic = sqliteTable("diagnostic", {
  id: text("id").primaryKey().references(() => systemLog.id, { onDelete: "cascade" }),
  at: integer("at").notNull(),
  environment: text("environment").notNull(),
  release: text("release").notNull(),
  operation: text("operation").notNull(),
  stage: text("stage").notNull(),
  reason: text("reason").notNull(),
  upstream: integer("upstream"),
  elapsed: integer("elapsed").notNull(),
  boardMs: integer("board_ms"),
  gatewayMs: integer("gateway_ms"),
}, t => [
  index("diagnostic_time").on(t.at),
  check("diagnostic_bound", sql`${t.elapsed}>=0 and (${t.upstream} is null or ${t.upstream} between 100 and 599)`),
]);

// One row per scheduler, never a record per recipient.
export const heartbeat = sqliteTable("heartbeat", {
  job: text("job", { enum: ["notifications","attachments","schedules"] }).primaryKey(),
  seen: integer("seen").notNull(),
  success: integer("success"),
  processed: integer("processed").notNull(),
  failures: integer("failures").notNull(),
  pending: integer("pending", { mode:"boolean" }).notNull(),
}, t => [
  check("heartbeat_count",sql`${t.processed}>=0 AND ${t.failures}>=0`),
]);
