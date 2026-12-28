import "server-only";
export function hayateEnv() { return {}; }
export function intakeAdvisor(observe?: import("@/server/ai-usage").AdviceObserver, userId?: string) { void observe; void userId; return undefined; }
import { localAttachments } from "@/server/attachments/local";
import { betterAuth } from "better-auth";
import { authOptions } from "./auth-options";
import { parseSemverTag } from "../shared/semver.ts";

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
export function authSecret() { return process.env.BETTER_AUTH_SECRET; }
export function releaseVersion() { return parseSemverTag(process.env.TAKA_RELEASE_VERSION); }
export async function allowPushTest(_userId: string) { return true; }
export function billingEnv(): import("@/server/billing/config").BillingEnv {
  return {
    TAKA_STAGE: process.env.TAKA_STAGE,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
    STRIPE_PRICE_STANDARD_MONTHLY: process.env.STRIPE_PRICE_STANDARD_MONTHLY,
    STRIPE_PRICE_PRO_MONTHLY: process.env.STRIPE_PRICE_PRO_MONTHLY,
    STRIPE_PRICE_APEX_MONTHLY: process.env.STRIPE_PRICE_APEX_MONTHLY,
    STRIPE_PREVIOUS_PRICE_STANDARD_MONTHLY:
      process.env.STRIPE_PREVIOUS_PRICE_STANDARD_MONTHLY,
    STRIPE_PREVIOUS_PRICE_PRO_MONTHLY:
      process.env.STRIPE_PREVIOUS_PRICE_PRO_MONTHLY,
    STRIPE_PREVIOUS_PRICE_APEX_MONTHLY:
      process.env.STRIPE_PREVIOUS_PRICE_APEX_MONTHLY,
    STRIPE_PREVIOUS_RELEASE_COUPON_ID:
      process.env.STRIPE_PREVIOUS_RELEASE_COUPON_ID,
    STRIPE_LEGACY_PRICE_STANDARD_MONTHLY:
      process.env.STRIPE_LEGACY_PRICE_STANDARD_MONTHLY,
    STRIPE_LEGACY_PRICE_PRO_MONTHLY:
      process.env.STRIPE_LEGACY_PRICE_PRO_MONTHLY,
    STRIPE_LEGACY_PRICE_APEX_MONTHLY:
      process.env.STRIPE_LEGACY_PRICE_APEX_MONTHLY,
    STRIPE_INTRO_COUPON_ID: process.env.STRIPE_INTRO_COUPON_ID,
    STRIPE_LEGACY_RELEASE_COUPON_ID: process.env.STRIPE_LEGACY_RELEASE_COUPON_ID,
    STRIPE_PORTAL_CONFIGURATION_ID: process.env.STRIPE_PORTAL_CONFIGURATION_ID,
    STRIPE_API_BASE: process.env.STRIPE_API_BASE,
  };
}
