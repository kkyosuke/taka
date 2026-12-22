import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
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
    manageProjects: integer("manage_projects", { mode: "boolean" })
      .notNull()
      .default(false),
  },
  (t) => [
    uniqueIndex("agent_board_id_uidx").on(t.boardId, t.id),
    check("agent_name", sql`length(trim(${t.name})) > 0`),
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
