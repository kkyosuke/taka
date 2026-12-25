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
  STRIPE_LEGACY_PRICE_PRO_MONTHLY?: string;
  STRIPE_LEGACY_PRICE_PREMIUM_MONTHLY?: string;
  STRIPE_RELEASE_COUPON_ID?: string;
  STRIPE_PORTAL_CONFIGURATION_ID?: string;
  STRIPE_API_BASE?: string;
}>;

export type StripeBillingConfig = Readonly<{
  secretKey: string;
  webhookSecret: string;
  proMonthlyPriceId: string;
  premiumMonthlyPriceId: string;
  legacyProMonthlyPriceIds: readonly string[];
  legacyPremiumMonthlyPriceIds: readonly string[];
  releaseCouponId: string | null;
  portalConfigurationId: string | null;
  apiBase: string;
}>;

export type ResolvedBillingConfig =
  | Readonly<{ mode: "stripe"; config: StripeBillingConfig }>
  | Readonly<{ mode: "direct" | "unavailable"; config: null }>;

function parseLegacyPriceIds(
  raw: string | undefined,
  activePriceId: string,
): readonly string[] {
  if (!raw) return Object.freeze([]);
  const ids: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed && trimmed !== activePriceId && !ids.includes(trimmed)) {
      ids.push(trimmed);
    }
  }
  return Object.freeze(ids);
}

export function resolveBillingConfig(env: BillingEnv): ResolvedBillingConfig {
  const secretKey = env.STRIPE_SECRET_KEY?.trim() || "";
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim() || "";
  const proMonthlyPriceId = env.STRIPE_PRICE_PRO_MONTHLY?.trim() || "";
  const premiumMonthlyPriceId = env.STRIPE_PRICE_PREMIUM_MONTHLY?.trim() || "";
  const legacyProRaw = env.STRIPE_LEGACY_PRICE_PRO_MONTHLY?.trim() || "";
  const legacyPremiumRaw = env.STRIPE_LEGACY_PRICE_PREMIUM_MONTHLY?.trim() || "";
  const releaseCouponId = env.STRIPE_RELEASE_COUPON_ID?.trim() || null;
  const portalConfigurationId =
    env.STRIPE_PORTAL_CONFIGURATION_ID?.trim() || null;
  const anyStripeVar = Boolean(
    secretKey ||
      webhookSecret ||
      proMonthlyPriceId ||
      premiumMonthlyPriceId ||
      legacyProRaw ||
      legacyPremiumRaw ||
      releaseCouponId,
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
        legacyProMonthlyPriceIds: parseLegacyPriceIds(
          legacyProRaw,
          proMonthlyPriceId,
        ),
        legacyPremiumMonthlyPriceIds: parseLegacyPriceIds(
          legacyPremiumRaw,
          premiumMonthlyPriceId,
        ),
        releaseCouponId,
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
  if (
    priceId === config.premiumMonthlyPriceId ||
    config.legacyPremiumMonthlyPriceIds.includes(priceId)
  ) {
    return "premium";
  }
  if (
    priceId === config.proMonthlyPriceId ||
    config.legacyProMonthlyPriceIds.includes(priceId)
  ) {
    return "pro";
  }
  return null;
}

export function isLegacyPriceId(
  config: StripeBillingConfig,
  priceId: string | null | undefined,
): boolean {
  if (!priceId) return false;
  if (
    priceId === config.proMonthlyPriceId ||
    priceId === config.premiumMonthlyPriceId
  ) {
    return false;
  }
  return (
    config.legacyProMonthlyPriceIds.includes(priceId) ||
    config.legacyPremiumMonthlyPriceIds.includes(priceId)
  );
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
