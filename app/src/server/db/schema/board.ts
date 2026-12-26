import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { agentIconPresetIds } from "../../../shared/agent-icons.ts";
import { user } from "./auth.ts";

export const board = sqliteTable("board", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id")
    .notNull()
    .unique()
    .references(() => user.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const project = sqliteTable(
  "project",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => board.id),
    name: text("name").notNull(),
    color: text("color").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    defaults: text("defaults", {mode:"json"}).$type<{
      agentId: string | null; instructions: string; icon: string | null;
    }>(),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("project_board_id_uidx").on(t.boardId, t.id),
    uniqueIndex("project_active_name_uidx")
      .on(t.boardId, t.name)
      .where(sql`${t.archivedAt} IS NULL`),
    check("project_name", sql`length(trim(${t.name})) > 0`),
    check(
      "project_hex",
      sql`length(${t.color}) = 7 AND substr(${t.color},1,1) = '#' AND substr(${t.color},2) NOT GLOB '*[^0-9a-fA-F]*'`,
    ),
  ],
);

export const agent = sqliteTable(
  "agent",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => board.id),
    name: text("name").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    disabledAt: integer("disabled_at", { mode: "timestamp_ms" }),
    lastPatrolAt: integer("last_patrol_at", {mode:"timestamp_ms"}),
    manageInstructions: integer("manage_instructions", { mode: "boolean" }).notNull().default(false),
    routeIntake: integer("route_intake", { mode: "boolean" }).notNull().default(false),
    assignScheduleSteps: integer("assign_schedule_steps", { mode: "boolean" }).notNull().default(false),
    manageProjects: integer("manage_projects", { mode: "boolean" })
      .notNull()
      .default(false),
    iconPreset: text("icon_preset", { enum: agentIconPresetIds }),
    // Step 5: proxy agent rows linking an editable shared member's source agent onto the shared board.
    // Native agents always have sourceAgentId = null.
    sourceAgentId: text("source_agent_id").references((): AnySQLiteColumn => agent.id, { onDelete: "cascade" }),
    proxyProjectId: text("proxy_project_id"),
    proxyUserId: text("proxy_user_id").references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [
    check("agent_assign_schedule_steps", sql`${t.assignScheduleSteps} IN (0, 1)`),
    uniqueIndex("agent_board_id_uidx").on(t.boardId, t.id),
    uniqueIndex("agent_proxy_uidx")
      .on(t.boardId, t.sourceAgentId, t.proxyProjectId)
      .where(sql`${t.sourceAgentId} IS NOT NULL`),
    index("agent_source_idx")
      .on(t.sourceAgentId)
      .where(sql`${t.sourceAgentId} IS NOT NULL`),
    index("agent_proxy_member_idx")
      .on(t.boardId, t.proxyProjectId, t.proxyUserId)
      .where(sql`${t.sourceAgentId} IS NOT NULL`),
    check("agent_name", sql`length(trim(${t.name})) > 0`),
    check(
      "agent_icon_preset",
      sql`${t.iconPreset} IS NULL OR ${t.iconPreset} IN ('claude','codex','chatgpt','gemini','grok','copilot','cursor','deepseek','perplexity','antigravity','bot','initial')`,
    ),
  ],
);

// Uploaded custom agent icons live outside the agent row so board snapshots only carry a revision UUID.
export const agentIcon = sqliteTable(
  "agent_icon",
  {
    agentId: text("agent_id")
      .primaryKey()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    revision: text("revision").notNull(),
    media: text("media", { enum: ["image/jpeg", "image/png"] }).notNull(),
    data: text("data").notNull(),
  },
  (t) => [
    check("agent_icon_media", sql`${t.media} IN ('image/jpeg','image/png')`),
    check("agent_icon_size", sql`length(${t.data}) BETWEEN 1 AND 65536`),
  ],
);

// An agent keeps its identity across MCP reconnects and credential rotation.
export const agentCredential = sqliteTable(
  "agent_credential",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agent.id),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("credential_agent_idx").on(t.agentId),
    check(
      "credential_hash",
      sql`length(${t.tokenHash}) = 64 AND ${t.tokenHash} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check("credential_expiry", sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);
