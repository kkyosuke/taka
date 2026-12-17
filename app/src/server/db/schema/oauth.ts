import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { agent } from "./board.ts";

// One consent per agent. Keep the API key independent from the OAuth grant.
export const mcpGrant = sqliteTable(
  "mcp_grant",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .unique()
      .references(() => agent.id),
    clientHash: text("client_hash").notNull(),
    clientName: text("client_name").notNull(),
    codeHash: text("code_hash").unique(),
    challenge: text("challenge"),
    redirectUri: text("redirect_uri"),
    accessHash: text("access_hash").unique(),
    accessUntil: integer("access_until", { mode: "timestamp_ms" }),
    refreshHash: text("refresh_hash").unique(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    check(
      "mcp_grant_phase",
      sql`(
      ${t.codeHash} IS NOT NULL AND ${t.challenge} IS NOT NULL AND ${t.redirectUri} IS NOT NULL
      AND ${t.accessHash} IS NULL AND ${t.accessUntil} IS NULL AND ${t.refreshHash} IS NULL
    ) OR (
      ${t.codeHash} IS NULL AND ${t.challenge} IS NULL AND ${t.redirectUri} IS NULL
      AND ${t.accessHash} IS NOT NULL AND ${t.accessUntil} IS NOT NULL AND ${t.refreshHash} IS NOT NULL
    )`,
    ),
  ],
);
