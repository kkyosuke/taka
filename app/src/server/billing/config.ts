import type { BillingMode } from "../../shared/billing.ts";
import type { PaidPlanId, PlanId } from "../../shared/plans.ts";
import type { StripeSubscriptionStatus } from "../db/schema/plan.ts";

export type { BillingMode };

export type BillingEnv = Readonly<{
  TAKA_STAGE?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_PRO_MONTHLY?: string;
  STRIPE_PRICE_PREMIUM_MONTHLY?: string;
  STRIPE_PORTAL_CONFIGURATION_ID?: string;
  STRIPE_API_BASE?: string;
}>;

export type StripeBillingConfig = Readonly<{
  secretKey: string;
  webhookSecret: string;
  proMonthlyPriceId: string;
  premiumMonthlyPriceId: string;
  portalConfigurationId: string | null;
  apiBase: string;
}>;

export type ResolvedBillingConfig =
  | Readonly<{ mode: "stripe"; config: StripeBillingConfig }>
  | Readonly<{ mode: "direct" | "unavailable"; config: null }>;

export function resolveBillingConfig(env: BillingEnv): ResolvedBillingConfig {
  const secretKey = env.STRIPE_SECRET_KEY?.trim() || "";
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim() || "";
  const proMonthlyPriceId = env.STRIPE_PRICE_PRO_MONTHLY?.trim() || "";
  const premiumMonthlyPriceId = env.STRIPE_PRICE_PREMIUM_MONTHLY?.trim() || "";
  const portalConfigurationId =
    env.STRIPE_PORTAL_CONFIGURATION_ID?.trim() || null;
  const anyStripeVar = Boolean(
    secretKey || webhookSecret || proMonthlyPriceId || premiumMonthlyPriceId,
  );

  if (
    secretKey &&
    webhookSecret &&
    proMonthlyPriceId &&
    premiumMonthlyPriceId
  ) {
    const apiBase = (
      env.STRIPE_API_BASE?.trim() || "https://api.stripe.com"
    ).replace(/\/+$/, "");
    return {
      mode: "stripe",
      config: {
        secretKey,
        webhookSecret,
        proMonthlyPriceId,
        premiumMonthlyPriceId,
        portalConfigurationId,
        apiBase,
      },
    };
  }

  // Partial Stripe configuration or production without Stripe keys must fail closed.
  if (anyStripeVar || env.TAKA_STAGE === "prd") {
    return { mode: "unavailable", config: null };
  }

  return { mode: "direct", config: null };
}

export function priceIdForPlan(
  config: StripeBillingConfig,
  planId: PaidPlanId,
): string {
  return planId === "premium"
    ? config.premiumMonthlyPriceId
    : config.proMonthlyPriceId;
}

export function planIdForPriceId(
  config: StripeBillingConfig,
  priceId: string | null | undefined,
): PaidPlanId | null {
  if (!priceId) return null;
  if (priceId === config.premiumMonthlyPriceId) return "premium";
  if (priceId === config.proMonthlyPriceId) return "pro";
  return null;
}

export function isActiveStripeSubscription(
  status: StripeSubscriptionStatus | null | undefined,
): boolean {
  return status === "active" || status === "trialing" || status === "past_due";
}

// Determines the effective board plan from an authoritative Stripe subscription state.
// `incomplete` does not grant paid capacity until payment succeeds.
export function effectivePlanForSubscription(
  config: StripeBillingConfig,
  status: StripeSubscriptionStatus,
  priceId: string | null | undefined,
  currentPlanId: PlanId,
): PlanId {
  if (status === "incomplete") return currentPlanId;
  if (isActiveStripeSubscription(status)) {
    return planIdForPriceId(config, priceId) ?? "free";
  }
  return "free";
}
