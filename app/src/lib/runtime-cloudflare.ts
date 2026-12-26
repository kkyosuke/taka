import "server-only";
import type { AttachmentBucket } from "@/server/attachments/storage";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { workerAdvisor } from "@/server/intake-runner/gemini-gateway";
import type { LiveGatewayEnv } from "@/server/live/gateway";
import { cloudflareMailer } from "@/server/cloudflare-mail";
import type { D1Database, R2Bucket, SendEmail } from "@cloudflare/workers-types";
import { betterAuth } from "better-auth";
import { createAppDatabase } from "@/server/db";
import { createAuthAdapter } from "@/server/db/auth-adapter";
import { verificationEmail } from "@/server/verification-email";
import { authSettings } from "./auth-settings";
import { parseSemverTag } from "../../scripts/deployment-release.mjs";

declare global {
  interface CloudflareEnv extends LiveGatewayEnv {
    DB: D1Database;
    ATTACHMENTS: R2Bucket;
    EMAIL: SendEmail;
    TAKA_EMAIL_FROM: string;
    TAKA_VAPID_JWK?: string;
    TAKA_STAGE: string;
    BETTER_AUTH_SECRET?: string;
    BETTER_AUTH_URL?: string;
    TAKA_RELEASE_VERSION?: string;
    PUSH_TEST_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
    TAKA_SIGNUP_POLICY?: string;
    STRIPE_SECRET_KEY?: string;
    STRIPE_WEBHOOK_SECRET?: string;
    STRIPE_PRICE_PRO_MONTHLY?: string;
    STRIPE_PRICE_PREMIUM_MONTHLY?: string;
    STRIPE_PRICE_APEX_MONTHLY?: string;
    STRIPE_PREVIOUS_PRICE_PRO_MONTHLY?: string;
    STRIPE_PREVIOUS_PRICE_PREMIUM_MONTHLY?: string;
    STRIPE_PREVIOUS_PRICE_APEX_MONTHLY?: string;
    STRIPE_PREVIOUS_RELEASE_COUPON_ID?: string;
    STRIPE_LEGACY_PRICE_PRO_MONTHLY?: string;
    STRIPE_LEGACY_PRICE_PREMIUM_MONTHLY?: string;
    STRIPE_LEGACY_PRICE_APEX_MONTHLY?: string;
    STRIPE_INTRO_COUPON_ID?: string;
    STRIPE_LEGACY_RELEASE_COUPON_ID?: string;
    STRIPE_PORTAL_CONFIGURATION_ID?: string;
    STRIPE_API_BASE?: string;
  }
}

export const authSchema = "d1" as const;

function buildAuth(env: CloudflareEnv) {
  const db = getTaskDatabase();
  const send = notificationMailer();
  return betterAuth({
    ...authSettings(
      db,
      {
        sendCode: async (email, otp) => {
          const { default: images } = await import("../../.generated/email-images.json");
          return send(verificationEmail(email, otp, images));
        },
      },
      env.TAKA_SIGNUP_POLICY,
    ),
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    database: createAuthAdapter(db),
  });
}

type RequestRuntime = {
  db?: ReturnType<typeof createAppDatabase>;
  auth?: ReturnType<typeof buildAuth>;
};
// WeakMap keyed by the request-scoped env avoids retaining bindings across requests
// while preventing repeated Drizzle / Better Auth construction within one request.
const runtimeCache = new WeakMap<CloudflareEnv, RequestRuntime>();
function cachedRuntime(env: CloudflareEnv): RequestRuntime {
  let entry = runtimeCache.get(env);
  if (!entry) {
    entry = {};
    runtimeCache.set(env, entry);
  }
  return entry;
}

export function hayateEnv() { return getCloudflareContext().env; }
export function billingEnv(): import("@/server/billing/config").BillingEnv {
  return getCloudflareContext().env;
}
export function intakeAdvisor(observe?: import("@/server/ai-usage").AdviceObserver, userId?: string) {
  return workerAdvisor(getCloudflareContext().env, observe, { userId });
}

// Do not keep request-bound Workers bindings on globalThis.
export function getTaskDatabase() {
  const env = getCloudflareContext().env;
  const entry = cachedRuntime(env);
  if (!entry.db) {
    if (!env.DB) throw Error("D1 binding DB is required");
    entry.db = createAppDatabase(env.DB);
  }
  return entry.db;
}
export function notificationMailer() {
  const { EMAIL, TAKA_EMAIL_FROM } = getCloudflareContext().env;
  return cloudflareMailer(EMAIL, TAKA_EMAIL_FROM);
}

export function getAuth() {
  const env = getCloudflareContext().env;
  const entry = cachedRuntime(env);
  if (!entry.auth) entry.auth = buildAuth(env);
  return entry.auth;
}

export function getAttachmentBucket(): AttachmentBucket {
  const { ATTACHMENTS } = getCloudflareContext().env;
  if (!ATTACHMENTS) throw Error("R2 binding ATTACHMENTS is required");
  return ATTACHMENTS;
}
export function pushSecret() { return getCloudflareContext().env.TAKA_VAPID_JWK; }
export function authSecret() {
  return getCloudflareContext().env.BETTER_AUTH_SECRET ?? process.env.BETTER_AUTH_SECRET;
}
export function releaseVersion() {
  return parseSemverTag(getCloudflareContext().env.TAKA_RELEASE_VERSION);
}
export async function allowPushTest(userId: string) {
  const { PUSH_TEST_LIMIT } = getCloudflareContext().env;
  return (await PUSH_TEST_LIMIT?.limit({ key: userId }))?.success === true;
}
