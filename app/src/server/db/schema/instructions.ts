import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, primaryKey, sqliteTable, sqliteView, text } from "drizzle-orm/sqlite-core";
import { agent, board, project } from "./board.ts";

// A single increasing version covers both personal and project rules across all hooks.
// A null project means board-wide. Only the owner can write without an agent.
export const instructionRevision = sqliteTable("instruction_revision", {
  boardId: text("board_id").notNull().references(() => board.id),
  version: integer("version").notNull(),
  projectId: text("project_id"),
  agentId: text("agent_id"),
  instructions: text("instructions").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  hook: text("hook").notNull().default("on_claim"),
  extraHooks: text("extra_hooks"),
}, t => [
  primaryKey({ columns: [t.boardId, t.version] }),
  foreignKey({ columns: [t.boardId, t.projectId], foreignColumns: [project.boardId, project.id] }),
  foreignKey({ columns: [t.boardId, t.agentId], foreignColumns: [agent.boardId, agent.id] }),
  index("instruction_scope_idx").on(t.boardId, t.projectId, t.version),
  index("instruction_scope_hook_idx").on(t.boardId, t.projectId, t.hook, t.version),
  check("instruction_version", sql`typeof(${t.version}) = 'integer' AND ${t.version} BETWEEN 1 AND 9007199254740991`),
  check("instruction_size", sql`length(${t.instructions}) <= CASE WHEN ${t.projectId} IS NULL THEN 4000 ELSE 1200 END AND instr(${t.instructions}, char(0)) = 0`),
  check("instruction_hook", sql`(${t.hook} IN ('on_pick','on_intake') AND ${t.projectId} IS NULL) OR ${t.hook} IN ('on_claim','on_resume','before_review','on_complete')`),
]);

// One logical entry per changed hook, including all pre-batch revisions.
export const instructionEntry = sqliteView("instruction_entry", {
  boardId: text("board_id").notNull(),
  version: integer("version").notNull(),
  projectId: text("project_id"),
  agentId: text("agent_id"),
  instructions: text("instructions").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  hook: text("hook").notNull(),
}).existing();
