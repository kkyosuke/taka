import type { D1Database } from "@cloudflare/workers-types";
import { drizzle } from "drizzle-orm/d1";
import type { TaskDatabase } from "./queries.ts";

// Lightweight schema-less D1 wrapper for worker entrypoints (e.g. Live WebSocket relay)
// that do not need Better Auth or relational schema metadata.
export function createTaskDatabase(binding: D1Database): TaskDatabase {
  return drizzle(binding) as unknown as TaskDatabase;
}
