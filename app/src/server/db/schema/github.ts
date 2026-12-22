import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";

// Per TAKA user, independent of sign-in methods, boards and MCP credentials.
// During reauthorization the last good grant remains available until success.
export const githubConnection = sqliteTable("github_connection", {
  userId: text("user_id").primaryKey().notNull().references(() => user.id, { onDelete: "cascade" }),
  githubId: integer("github_id"),
  login: text("login"),
  credential: text("credential"),
  stateHash: text("state_hash"),
  stateUntil: integer("state_until"),
}, t => [
  check("github_identity", sql`(
    ${t.githubId} IS NULL AND ${t.login} IS NULL AND ${t.credential} IS NULL
  ) OR (
    ${t.githubId} IS NOT NULL AND ${t.login} IS NOT NULL AND ${t.credential} IS NOT NULL
  )`),
]);
