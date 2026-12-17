import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1Database } from "@cloudflare/workers-types";
import { betterAuth } from "better-auth";
import { createAppDatabase, createAuthAdapter } from "@/server/db";
import { authSettings } from "./auth-settings";

declare global {
  interface CloudflareEnv {
    DB: D1Database;
  }
}

export const authSchema = "d1" as const;

// Do not keep request-bound Workers bindings on globalThis.
export function getTaskDatabase() {
  const { DB } = getCloudflareContext().env;
  if (!DB) throw Error("D1 binding DB is required");
  return createAppDatabase(DB);
}
export function getAuth() {
  const db = getTaskDatabase();
  return betterAuth({
    ...authSettings(db),
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    database: createAuthAdapter(db),
  });
}
