import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { agent, board } from "./board.ts";
import { task } from "./task.ts";

export const followupProposal = sqliteTable("followup_proposal", {
  id: text("id").primaryKey(),
  boardId: text("board_id").notNull().references(() => board.id),
  sourceId: text("source_id").notNull().references(() => task.id),
  agentId: text("agent_id").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  reason: text("reason").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  decision: text("decision", { enum: ["approve", "reject"] }),
  decidedBy: text("decided_by").references(() => user.id),
  decidedByUserId: text("decided_by_user_id").references(() => user.id, {
    onDelete: "set null",
  }),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  createdTaskId: text("created_task_id").references(() => task.id),
}, (t) => [
  foreignKey({ columns: [t.boardId, t.agentId], foreignColumns: [agent.boardId, agent.id] }),
  uniqueIndex("followup_pending_uidx").on(t.sourceId).where(sql`${t.decision} IS NULL`),
  uniqueIndex("followup_created_task_uidx").on(t.createdTaskId),
  index("followup_source_idx").on(t.boardId, t.sourceId, t.createdAt),
  check("followup_document", sql`length(trim(${t.title})) BETWEEN 1 AND 160
    AND length(trim(${t.description})) BETWEEN 1 AND 10000
    AND length(trim(${t.reason})) BETWEEN 1 AND 5000`),
  check("followup_state", sql`
    (${t.decision} IS NULL AND ${t.decidedBy} IS NULL AND ${t.decidedAt} IS NULL AND ${t.createdTaskId} IS NULL)
    OR (${t.decision} IS NOT NULL AND ${t.decidedBy} IS NOT NULL AND ${t.decidedAt} IS NOT NULL
      AND ((${t.decision} = 'approve' AND ${t.createdTaskId} IS NOT NULL)
        OR (${t.decision} = 'reject' AND ${t.createdTaskId} IS NULL)))
  `),
]);
