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
  },
  (t) => [
    index("live_session_user_active_idx").on(t.userId, t.endedAt, t.leaseUntil),
    index("live_session_created_idx").on(t.createdAt),
    check("live_session_exp_check", sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      "live_session_lease_check",
      sql`(${t.consumedAt} IS NULL AND ${t.leaseUntil} IS NULL) OR (${t.consumedAt} IS NOT NULL AND ${t.leaseUntil} IS NOT NULL AND ${t.leaseUntil} > ${t.consumedAt})`,
    ),
    check("live_session_ended_check", sql`${t.endedAt} IS NULL OR ${t.endedAt} >= 0`),
  ],
);
