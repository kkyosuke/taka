import type { StructuredBrief } from "@taka/mcp/authoring";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { agent, board, project } from "./board.ts";

export const schedule = sqliteTable(
  "schedule",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => board.id),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("schedule_board_id_uidx").on(t.boardId, t.id),
    foreignKey({
      columns: [t.boardId, t.createdBy],
      foreignColumns: [agent.boardId, agent.id],
    }),
  ],
);

// Each version applies until the next effective_at, including disabled periods.
export const scheduleRevision = sqliteTable(
  "schedule_revision",
  {
    scheduleId: text("schedule_id").notNull(),
    effectiveAt: integer("effective_at", { mode: "timestamp_ms" }).notNull(),
    boardId: text("board_id").notNull(),
    changedBy: text("changed_by").notNull(),
    ownerEdited: integer("owner_edited",{mode:"boolean"}).notNull().default(false),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    projectId: text("project_id"),
    title: text("title").notNull(),
    description: text("description").notNull(),
    structuredBrief: text("structured_brief", { mode: "json" }).$type<StructuredBrief>(),
    workflow: text("workflow", {mode:"json"}).$type<{
      overlap:"parallel"|"serial"; depends_on:string[]; steps:string[];
    }>(),
    timeZone: text("time_zone").notNull(),
    frequency: text("frequency", {
      enum: ["hourly", "daily", "weekly"],
    }).notNull(),
    minute: integer("minute").notNull(),
    hour: integer("hour"),
    isoWeekday: integer("iso_weekday"),
    // NULL for ordinary cadence, 0 for the last day, 1–31 for a specific day.
    monthDay: integer("month_day"),
    // NULL for ordinary cadence; bitmask (bit 0=Mon..bit 6=Sun) for 2–6 selected ISO weekdays.
    weekdayMask: integer("weekday_mask"),
    assigneeKind: text("assignee_kind", { enum: ["agent", "owner"] })
      .notNull()
      .default("agent"),
    assigneeAgentId: text("assignee_agent_id"),
    assigneeUserId: text("assignee_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    primaryKey({ columns: [t.scheduleId, t.effectiveAt] }),
    index("schedule_revision_board_idx").on(t.boardId, t.scheduleId, t.effectiveAt),
    foreignKey({
      columns: [t.boardId, t.scheduleId],
      foreignColumns: [schedule.boardId, schedule.id],
    }),
    foreignKey({
      columns: [t.boardId, t.changedBy],
      foreignColumns: [agent.boardId, agent.id],
    }),
    foreignKey({
      columns: [t.boardId, t.projectId],
      foreignColumns: [project.boardId, project.id],
    }),
    check(
      "revision_month_day",
      sql`${t.monthDay} IS NULL OR (${t.frequency} = 'daily' AND typeof(${t.monthDay}) = 'integer' AND ${t.monthDay} BETWEEN 0 AND 31)`,
    ),
    check(
      "revision_weekday_mask",
      sql`${t.weekdayMask} IS NULL OR (${t.frequency} = 'daily' AND ${t.monthDay} IS NULL AND typeof(${t.weekdayMask}) = 'integer' AND ${t.weekdayMask} BETWEEN 1 AND 126 AND (${t.weekdayMask} & (${t.weekdayMask} - 1)) <> 0)`,
    ),
    check("revision_assignee_kind", sql`${t.assigneeKind} IN ('agent', 'owner')`),
    check(
      "revision_assignee_agent",
      sql`${t.assigneeKind} = 'agent' OR ${t.assigneeAgentId} IS NULL`,
    ),
    check("revision_enabled", sql`${t.enabled} IN (0,1)`),
    check(
      "revision_text",
      sql`length(trim(${t.title})) > 0 AND length(trim(${t.timeZone})) > 0`,
    ),
    check(
      "revision_clock",
      sql`
    typeof(${t.minute}) = 'integer' AND ${t.minute} BETWEEN 0 AND 59 AND (
      (${t.frequency} = 'hourly' AND ${t.hour} IS NULL AND ${t.isoWeekday} IS NULL)
      OR (typeof(${t.hour}) = 'integer' AND ${t.hour} BETWEEN 0 AND 23 AND (
        (${t.frequency} = 'daily' AND ${t.isoWeekday} IS NULL)
        OR (${t.frequency} = 'weekly' AND typeof(${t.isoWeekday}) = 'integer' AND ${t.isoWeekday} BETWEEN 1 AND 7)
      ))
    )`,
    ),
  ],
);
