import type { D1Database } from "@cloudflare/workers-types";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/d1";
import { authSchema } from "./schema/auth.ts";
import * as board from "./schema/board.ts";
import * as schedule from "./schema/schedule.ts";
import * as task from "./schema/task.ts";
import { githubConnection } from "./schema/github.ts";
import { mcpGrant } from "./schema/oauth.ts";
import * as telemetry from "./schema/telemetry.ts";
import * as operations from "./schema/operations.ts";
import { eventPush } from "./schema/event-push.ts";
import { scheduleEmail } from "./schema/schedule-email.ts";
import * as legal from "./schema/legal.ts";
import * as sharing from "./schema/sharing.ts";
import * as live from "./schema/live.ts";

export const appSchema = {
  ...authSchema,
  mcpGrant,
  githubConnection,
  ...board,
  ...schedule,
  ...task,
  ...operations,
  eventPush,
  scheduleEmail,
  ...telemetry,
  ...legal,
  ...sharing,
  ...live,
};

export function createAppDatabase(binding: D1Database) {
  return drizzle(binding, { schema: appSchema });
}

export type AppDatabase = ReturnType<typeof createAppDatabase>;

export function createAuthAdapter(db: AppDatabase) {
  return drizzleAdapter(db, { provider: "sqlite", schema: authSchema });
}
