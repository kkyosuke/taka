import type { TaskWorkflow } from "@taka/mcp/schedule-values";
import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { agent, board } from "./board.ts";
import { task } from "./task.ts";

// Owner controls share the event sequence without attributing user actions to an AI.
export const workChange = sqliteTable(
  "work_change",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    sequence: integer("sequence").notNull(),
    kind: text("kind", { enum: ["pause", "restart", "handoff"] }).notNull(),
    fromId: text("from_id")
      .notNull()
      .references(() => agent.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agent.id),
    note: text("note").notNull(),
    ownerId: text("owner_id").notNull(),
    actedByUserId: text("acted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("work_sequence").on(t.taskId, t.sequence)],
);

export const proposal = sqliteTable(
  "work_proposal",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agent.id),
    reason: text("reason").notNull(),
    targetId: text("target_id").references(() => agent.id),
    steps: text("steps", { mode: "json" })
      .$type<{ id: string; title: string; description: string }[]>()
      .notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    decision: text("decision", { enum: ["approve", "reject"] }),
    decidedBy: text("decided_by"),
    decidedByUserId: text("decided_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("pending_work_proposal")
      .on(t.taskId)
      .where(sql`decision IS NULL`),
    index("work_proposal_history").on(t.taskId, t.createdAt),
    index("work_proposal_decided_idx")
      .on(t.taskId, sql`${t.decidedAt} DESC`)
      .where(sql`${t.decidedAt} IS NOT NULL`),
  ],
);

export const template = sqliteTable(
  "request_template",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => board.id),
    name: text("name").notNull(),
    quick: integer("quick", { mode: "boolean" }).notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    priority: text("priority").notNull(),
    projectId: text("project_id"),
    workflow: text("workflow", { mode: "json" }).$type<TaskWorkflow | null>(),
    tagIds: text("tag_ids", { mode: "json" }).$type<string[]>().notNull().default([]),
    assignedAgentId: text("assigned_agent_id"),
    sharedProjectId: text("shared_project_id"),
    createdByUserId: text("created_by_user_id"),
    updatedAt: integer("updated_at").notNull().default(0),
  },
  (t) => [
    uniqueIndex("template_name").on(t.boardId, t.name),
    index("request_template_shared_project_idx")
      .on(t.sharedProjectId, t.name)
      .where(sql`${t.sharedProjectId} IS NOT NULL`),
  ],
);
