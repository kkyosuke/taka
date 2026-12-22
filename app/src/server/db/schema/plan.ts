import { sql } from "drizzle-orm";
import { check, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { planIds } from "../../../shared/plans.ts";
import { board } from "./board.ts";

// Boards without a row default to the free plan.
// `plan_id` preserves 0054's ('free', 'pro') CHECK for additive zero-downtime rollout;
// `tier` (added in 0055) stores the canonical tier ('free' | 'pro' | 'premium') and falls back to `plan_id` when NULL.
export const boardPlan = sqliteTable(
  "board_plan",
  {
    boardId: text("board_id")
      .primaryKey()
      .references(() => board.id),
    planId: text("plan_id", { enum: ["free", "pro"] }).notNull().default("free"),
    tier: text("tier", { enum: planIds }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    check("board_plan_id", sql`${t.planId} IN ('free', 'pro')`),
  ],
);

// Per-board monthly companion AI call counter keyed by JST calendar month (YYYY-MM).
export const boardAiUsage = sqliteTable(
  "board_ai_usage",
  {
    boardId: text("board_id")
      .notNull()
      .references(() => board.id),
    month: text("month").notNull(),
    usedCount: integer("used_count").notNull().default(0),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.month] }),
    check(
      "board_ai_usage_month",
      sql`length(${t.month}) = 7 AND ${t.month} GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND CAST(substr(${t.month}, 6, 2) AS INTEGER) BETWEEN 1 AND 12`,
    ),
    check(
      "board_ai_usage_count",
      sql`typeof(${t.usedCount}) = 'integer' AND ${t.usedCount} >= 0`,
    ),
  ],
);
