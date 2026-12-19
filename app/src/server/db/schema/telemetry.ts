import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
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

// Counts per JST day. Dimensions are enums or server-owned versions.
export const daily = sqliteTable("daily_stat", {
  day: integer("day").notNull(),
  channel: text("channel").notNull(),
  version: text("version").notNull(),
  result: text("result").notNull(),
  band: integer("band").notNull(),
  n: integer("n").notNull(),
  measured: integer("measured").notNull().default(0),
  input: integer("input").notNull().default(0),
  output: integer("output").notNull().default(0),
}, t=>[
  primaryKey({columns:[t.day,t.channel,t.version,t.result,t.band]}),
  check("daily_count", sql`${t.n}>0 AND ${t.measured} BETWEEN 0 AND ${t.n}`),
]);

// No result or user ID. A per-minute pseudonym limits writes, the digest rejects duplicates.
export const signalReceipt = sqliteTable("signal_receipt", {
  digest:text("digest").primaryKey(),
  window:text("window").notNull(),
  expires:integer("expires").notNull(),
  ordinal:integer("ordinal").notNull(),
}, t=>[
  index("signal_expiry").on(t.expires),
  index("signal_window").on(t.window),
  check("signal_rate",sql`${t.ordinal} BETWEEN 1 AND 60`),
]);
