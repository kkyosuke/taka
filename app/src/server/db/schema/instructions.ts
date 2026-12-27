import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, primaryKey, sqliteTable, sqliteView, text } from "drizzle-orm/sqlite-core";
import {
  instructionLearningModes,
  instructionLearningProposalStatuses,
  instructionLearningRunStatuses,
  instructionRevisionSources,
} from "../../../shared/instruction-learning.ts";
import { agent, board, project } from "./board.ts";
import { task } from "./task.ts";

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
  source: text("source", { enum: instructionRevisionSources }).notNull().default("manual"),
}, t => [
  primaryKey({ columns: [t.boardId, t.version] }),
  foreignKey({ columns: [t.boardId, t.projectId], foreignColumns: [project.boardId, project.id] }),
  foreignKey({ columns: [t.boardId, t.agentId], foreignColumns: [agent.boardId, agent.id] }),
  index("instruction_scope_idx").on(t.boardId, t.projectId, t.version),
  index("instruction_scope_hook_idx").on(t.boardId, t.projectId, t.hook, t.version),
  check("instruction_version", sql`typeof(${t.version}) = 'integer' AND ${t.version} BETWEEN 1 AND 9007199254740991`),
  check("instruction_size", sql`length(${t.instructions}) <= CASE WHEN ${t.projectId} IS NULL THEN 4000 ELSE 1200 END AND instr(${t.instructions}, char(0)) = 0`),
  check("instruction_hook", sql`(${t.hook} IN ('on_pick','on_intake') AND ${t.projectId} IS NULL) OR ${t.hook} IN ('on_claim','on_resume','before_review','on_complete')`),
  check("instruction_extra_hooks", sql`${t.extraHooks} IS NULL OR json_type(${t.extraHooks}) = 'object'`),
  check("instruction_revision_source", sql`${t.source} IN ('manual','learning_confirm','learning_auto','learning_revert')`),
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

export const boardInstructionLearning = sqliteTable("board_instruction_learning", {
  boardId: text("board_id").primaryKey().notNull().references(() => board.id),
  mode: text("mode", { enum: instructionLearningModes }).notNull().default("off"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
}, t => [
  check("board_instruction_learning_mode", sql`${t.mode} IN ('off','confirm','auto')`),
]);

export const instructionLearningLock = sqliteTable("instruction_learning_lock", {
  boardId: text("board_id").primaryKey().notNull().references(() => board.id),
  holderId: text("holder_id").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
}, t => [
  check("instruction_learning_lock_expires", sql`typeof(${t.expiresAt}) = 'integer' AND ${t.expiresAt} > 0`),
]);

export const instructionLearningRun = sqliteTable("instruction_learning_run", {
  taskId: text("task_id").primaryKey().notNull().references(() => task.id, { onDelete: "cascade" }),
  boardId: text("board_id").notNull().references(() => board.id),
  mode: text("mode", { enum: ["confirm", "auto"] }).notNull(),
  status: text("status", { enum: instructionLearningRunStatuses }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
}, t => [
  index("instruction_learning_run_board_idx").on(t.boardId, t.createdAt),
  check("instruction_learning_run_mode", sql`${t.mode} IN ('confirm','auto')`),
  check("instruction_learning_run_status", sql`${t.status} IN ('running','skipped','proposed','applied','fallback_confirm','quota_exceeded','failed')`),
]);

export const instructionLearningProposal = sqliteTable("instruction_learning_proposal", {
  id: text("id").primaryKey().notNull(),
  boardId: text("board_id").notNull().references(() => board.id),
  taskId: text("task_id").notNull().references(() => task.id, { onDelete: "cascade" }),
  projectId: text("project_id"),
  hook: text("hook").notNull(),
  reason: text("reason").notNull(),
  policy: text("policy").notNull(),
  previousInstructions: text("previous_instructions"),
  appliedInstructions: text("applied_instructions"),
  baseVersion: integer("base_version").notNull(),
  appliedVersion: integer("applied_version"),
  revertedVersion: integer("reverted_version"),
  status: text("status", { enum: instructionLearningProposalStatuses }).notNull(),
  fallbackReason: text("fallback_reason"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  acknowledgedAt: integer("acknowledged_at", { mode: "timestamp_ms" }),
}, t => [
  foreignKey({ columns: [t.boardId, t.projectId], foreignColumns: [project.boardId, project.id] }),
  index("instruction_learning_proposal_board_idx").on(t.boardId, t.status, t.createdAt),
  index("instruction_learning_proposal_task_idx").on(t.taskId),
  check("instruction_learning_proposal_hook", sql`(${t.hook} IN ('on_pick','on_intake') AND ${t.projectId} IS NULL) OR ${t.hook} IN ('on_claim','on_resume','before_review','on_complete')`),
  check("instruction_learning_proposal_reason", sql`length(trim(${t.reason})) BETWEEN 1 AND 500 AND instr(${t.reason}, char(0)) = 0`),
  check("instruction_learning_proposal_policy", sql`length(trim(${t.policy})) BETWEEN 1 AND 1000 AND instr(${t.policy}, char(0)) = 0`),
  check("instruction_learning_proposal_prev", sql`${t.previousInstructions} IS NULL OR (length(${t.previousInstructions}) <= CASE WHEN ${t.projectId} IS NULL THEN 4000 ELSE 1200 END AND instr(${t.previousInstructions}, char(0)) = 0)`),
  check("instruction_learning_proposal_applied", sql`${t.appliedInstructions} IS NULL OR (length(${t.appliedInstructions}) <= CASE WHEN ${t.projectId} IS NULL THEN 4000 ELSE 1200 END AND length(trim(${t.appliedInstructions})) > 0 AND instr(${t.appliedInstructions}, char(0)) = 0)`),
  check("instruction_learning_proposal_base_version", sql`typeof(${t.baseVersion}) = 'integer' AND ${t.baseVersion} >= 0`),
  check("instruction_learning_proposal_applied_version", sql`${t.appliedVersion} IS NULL OR (typeof(${t.appliedVersion}) = 'integer' AND ${t.appliedVersion} >= 0)`),
  check("instruction_learning_proposal_reverted_version", sql`${t.revertedVersion} IS NULL OR (typeof(${t.revertedVersion}) = 'integer' AND ${t.revertedVersion} >= 1)`),
  check("instruction_learning_proposal_state", sql`
    (${t.status} = 'pending' AND ${t.previousInstructions} IS NULL AND ${t.appliedInstructions} IS NULL AND ${t.appliedVersion} IS NULL AND ${t.revertedVersion} IS NULL AND ${t.decidedAt} IS NULL) OR
    (${t.status} = 'approved' AND ${t.previousInstructions} IS NOT NULL AND ${t.appliedInstructions} IS NOT NULL AND ${t.appliedVersion} IS NOT NULL AND ${t.revertedVersion} IS NULL AND ${t.decidedAt} IS NOT NULL) OR
    (${t.status} = 'rejected' AND ${t.previousInstructions} IS NULL AND ${t.appliedInstructions} IS NULL AND ${t.appliedVersion} IS NULL AND ${t.revertedVersion} IS NULL AND ${t.decidedAt} IS NOT NULL) OR
    (${t.status} = 'auto_applied' AND ${t.previousInstructions} IS NOT NULL AND ${t.appliedInstructions} IS NOT NULL AND ${t.appliedVersion} IS NOT NULL AND ${t.revertedVersion} IS NULL) OR
    (${t.status} = 'reverted' AND ${t.previousInstructions} IS NOT NULL AND ${t.appliedInstructions} IS NOT NULL AND ${t.appliedVersion} IS NOT NULL AND ${t.revertedVersion} IS NOT NULL AND ${t.decidedAt} IS NOT NULL)
  `),
]);
