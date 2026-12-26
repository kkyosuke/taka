import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { board } from "./board.ts";

// Tracks issued one-time Live Voice tickets and active per-user concurrency leases.
export const liveSession = sqliteTable(
  "live_session",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    boardId: text("board_id")
      .notNull()
      .references(() => board.id, { onDelete: "cascade" }),
    projectId: text("project_id"),
    expiresAt: integer("expires_at").notNull(),
    consumedAt: integer("consumed_at"),
    leaseUntil: integer("lease_until"),
    endedAt: integer("ended_at"),
    createdAt: integer("created_at").notNull(),
    usageMonth: text("usage_month"),
    reservedSeconds: integer("reserved_seconds"),
    actualSeconds: integer("actual_seconds"),
    settledAt: integer("settled_at"),
  },
  (t) => [
    index("live_session_user_active_idx").on(t.userId, t.endedAt, t.leaseUntil),
    index("live_session_created_idx").on(t.createdAt),
    index("live_session_board_unsettled_idx").on(t.boardId, t.settledAt, t.expiresAt),
    check("live_session_exp_check", sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      "live_session_lease_check",
      sql`(${t.consumedAt} IS NULL AND ${t.leaseUntil} IS NULL) OR (${t.consumedAt} IS NOT NULL AND ${t.leaseUntil} IS NOT NULL AND ${t.leaseUntil} > ${t.consumedAt})`,
    ),
    check("live_session_ended_check", sql`${t.endedAt} IS NULL OR ${t.endedAt} >= 0`),
    check(
      "live_session_usage_month_check",
      sql`${t.usageMonth} IS NULL OR (length(${t.usageMonth}) = 7 AND ${t.usageMonth} GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND CAST(substr(${t.usageMonth}, 6, 2) AS INTEGER) BETWEEN 1 AND 12)`,
    ),
    check(
      "live_session_reserved_seconds_check",
      sql`${t.reservedSeconds} IS NULL OR (typeof(${t.reservedSeconds}) = 'integer' AND ${t.reservedSeconds} >= 0)`,
    ),
    check(
      "live_session_actual_seconds_check",
      sql`${t.actualSeconds} IS NULL OR (typeof(${t.actualSeconds}) = 'integer' AND ${t.actualSeconds} >= 0)`,
    ),
    check(
      "live_session_settled_at_check",
      sql`${t.settledAt} IS NULL OR (typeof(${t.settledAt}) = 'integer' AND ${t.settledAt} >= 0)`,
    ),
  ],
);
