import "server-only";
export function hayateEnv() { return {}; }
export function intakeAdvisor(observe?: import("@/server/ai-usage").AdviceObserver, userId?: string) { void observe; void userId; return undefined; }
import { localAttachments } from "@/server/attachments/local";
import { betterAuth } from "better-auth";
import { authOptions } from "./auth-options";
import { parseSemverTag } from "../../scripts/deployment-release.mjs";

import { localDatabase } from "@/server/db/local";
export { notificationMailer } from "@/server/notifications/mail";
export const authSchema = "local" as const;

function initAuth() {
  const options = authOptions();
  return { auth: betterAuth(options), db: localDatabase(options.database) };
}
const runtime = globalThis as typeof globalThis & {
  takaServices?: ReturnType<typeof initAuth>;
};
function services() {
  return (runtime.takaServices ??= initAuth());
}
export function getAuth() {
  return services().auth;
}
export function getTaskDatabase() {
  return services().db;
}

export function getAttachmentBucket() {
  return localAttachments(process.env.TAKA_DATA_DIR || ".data");
}
export function pushSecret() { return process.env.TAKA_VAPID_JWK; }
export function releaseVersion() { return parseSemverTag(process.env.TAKA_RELEASE_VERSION); }
export async function allowPushTest(_userId: string) { return true; }
