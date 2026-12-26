import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { AppDatabase } from "./index.ts";
import { authSchema } from "./schema/auth.ts";

export function createAuthAdapter(db: AppDatabase) {
  return drizzleAdapter(db, { provider: "sqlite", schema: authSchema });
}
