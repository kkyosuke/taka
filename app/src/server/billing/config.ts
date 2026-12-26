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
}>;

export type StripeBillingConfig = Readonly<{
  secretKey: string;
  webhookSecret: string;
  proMonthlyPriceId: string;
  premiumMonthlyPriceId: string;
  apexMonthlyPriceId: string;
  legacyProMonthlyPriceIds: readonly string[];
  legacyPremiumMonthlyPriceIds: readonly string[];
  legacyApexMonthlyPriceIds: readonly string[];
  releaseCouponId: string;
  previousPricing: Readonly<{
    prices: Readonly<Record<PaidPlanId, string>>;
    couponId: string;
  }> | null;
  legacyReleaseCouponIds: readonly string[];
  portalConfigurationId: string | null;
  apiBase: string;
}>;

export type ResolvedBillingConfig =
  | Readonly<{ mode: "stripe"; config: StripeBillingConfig }>
  | Readonly<{ mode: "direct" | "unavailable"; config: null }>;

function parseLegacyIds(
  raw: string | undefined,
  activeId: string | null,
): readonly string[] {
  if (!raw) return Object.freeze([]);
  const ids: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed && trimmed !== activeId && !ids.includes(trimmed)) {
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
  const apexMonthlyPriceId = env.STRIPE_PRICE_APEX_MONTHLY?.trim() || "";
  const previousPrices = {
    pro: env.STRIPE_PREVIOUS_PRICE_PRO_MONTHLY?.trim() || "",
    premium: env.STRIPE_PREVIOUS_PRICE_PREMIUM_MONTHLY?.trim() || "",
    apex: env.STRIPE_PREVIOUS_PRICE_APEX_MONTHLY?.trim() || "",
  };
  const previousCouponId = env.STRIPE_PREVIOUS_RELEASE_COUPON_ID?.trim() || "";
  const legacyProRaw = env.STRIPE_LEGACY_PRICE_PRO_MONTHLY?.trim() || "";
  const legacyPremiumRaw = env.STRIPE_LEGACY_PRICE_PREMIUM_MONTHLY?.trim() || "";
  const legacyApexRaw = env.STRIPE_LEGACY_PRICE_APEX_MONTHLY?.trim() || "";
  const releaseCouponId = env.STRIPE_INTRO_COUPON_ID?.trim() || null;
  const legacyReleaseCouponRaw =
    env.STRIPE_LEGACY_RELEASE_COUPON_ID?.trim() || "";
  const portalConfigurationId =
    env.STRIPE_PORTAL_CONFIGURATION_ID?.trim() || null;
  const hasPrevious = Boolean(
    Object.values(previousPrices).some(Boolean) || previousCouponId ||
      legacyProRaw || legacyPremiumRaw || legacyApexRaw || legacyReleaseCouponRaw,
  );
  const anyStripeVar = Boolean(
    secretKey ||
      webhookSecret ||
      proMonthlyPriceId ||
      premiumMonthlyPriceId ||
      apexMonthlyPriceId ||
      releaseCouponId ||
      hasPrevious,
  );

  if (
    secretKey &&
    webhookSecret &&
    proMonthlyPriceId &&
    premiumMonthlyPriceId &&
    apexMonthlyPriceId &&
    releaseCouponId
  ) {
    // A partial rollout must never silently switch an existing subscriber to
    // the new tariff or send Checkout a full-price line without its coupon.
    const priceIds = [proMonthlyPriceId, premiumMonthlyPriceId, apexMonthlyPriceId];
    if (hasPrevious) {
      if (!previousCouponId || previousCouponId === releaseCouponId) {
        return { mode: "unavailable", config: null };
      }
      priceIds.push(...Object.values(previousPrices));
    }
    if (priceIds.includes("") || new Set(priceIds).size !== priceIds.length) {
      return { mode: "unavailable", config: null };
    }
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
        apexMonthlyPriceId,
        previousPricing: hasPrevious ? { prices: previousPrices, couponId: previousCouponId } : null,
        legacyProMonthlyPriceIds: parseLegacyIds(
          `${previousPrices.pro},${legacyProRaw}`,
          proMonthlyPriceId,
        ),
        legacyPremiumMonthlyPriceIds: parseLegacyIds(
          `${previousPrices.premium},${legacyPremiumRaw}`,
          premiumMonthlyPriceId,
        ),
        legacyApexMonthlyPriceIds: parseLegacyIds(
          `${previousPrices.apex},${legacyApexRaw}`,
          apexMonthlyPriceId,
        ),
        releaseCouponId,
        legacyReleaseCouponIds: parseLegacyIds(
          legacyReleaseCouponRaw,
          releaseCouponId,
        ),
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
  switch (planId) {
    case "apex":
      return config.apexMonthlyPriceId;
    case "premium":
      return config.premiumMonthlyPriceId;
    case "pro":
      return config.proMonthlyPriceId;
  }
}

export function planIdForPriceId(
  config: StripeBillingConfig,
  priceId: string | null | undefined,
): PaidPlanId | null {
  if (!priceId) return null;
  if (
    priceId === config.apexMonthlyPriceId ||
    config.legacyApexMonthlyPriceIds.includes(priceId)
  ) {
    return "apex";
  }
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
    priceId === config.premiumMonthlyPriceId ||
    priceId === config.apexMonthlyPriceId
  ) {
    return false;
  }
  return (
    config.legacyProMonthlyPriceIds.includes(priceId) ||
    config.legacyPremiumMonthlyPriceIds.includes(priceId) ||
    config.legacyApexMonthlyPriceIds.includes(priceId)
  );
}

export function isLegacyReleaseCouponId(
  config: StripeBillingConfig,
  couponId: string | null | undefined,
): boolean {
  if (!couponId || couponId === config.releaseCouponId) return false;
  return config.legacyReleaseCouponIds.includes(couponId);
}

export const activeStripeStatuses: readonly StripeSubscriptionStatus[] = [
  "active", "trialing", "past_due",
];

export function isActiveStripeSubscription(
  status: StripeSubscriptionStatus | null | undefined,
): boolean {
  return status != null && activeStripeStatuses.includes(status);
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
