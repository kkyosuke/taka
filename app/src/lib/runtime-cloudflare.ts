import { getCloudflareContext } from "@opennextjs/cloudflare";
import { cloudflareMailer } from "@/server/cloudflare-mail";
import type { D1Database, SendEmail } from "@cloudflare/workers-types";
import { betterAuth } from "better-auth";
import { createAppDatabase, createAuthAdapter } from "@/server/db";
import { authSettings } from "./auth-settings";

declare global {
  interface CloudflareEnv {
    DB: D1Database;
    EMAIL: SendEmail;
    TAKA_EMAIL_FROM: string;
    TAKA_SIGNUP_POLICY?: string;
  }
}

export const authSchema = "d1" as const;

// Do not keep request-bound Workers bindings on globalThis.
export function getTaskDatabase() {
  const { DB } = getCloudflareContext().env;
  if (!DB) throw Error("D1 binding DB is required");
  return createAppDatabase(DB);
}
export function notificationMailer() {
  const { EMAIL, TAKA_EMAIL_FROM } = getCloudflareContext().env;
  return cloudflareMailer(EMAIL, TAKA_EMAIL_FROM);
}

export function getAuth() {
  const db = getTaskDatabase();
  return betterAuth({
    ...authSettings(
      db,
      { send: notificationMailer() },
      getCloudflareContext().env.TAKA_SIGNUP_POLICY,
    ),
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    database: createAuthAdapter(db),
  });
}
