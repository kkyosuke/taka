import type { BillingMode, StripeSubscriptionStatus } from "../../shared/billing.ts";
import type { PaidPlanId, PlanId } from "../../shared/plans.ts";

export type { BillingMode };

export type BillingEnv = Readonly<{
  TAKA_STAGE?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_STANDARD_MONTHLY?: string;
  STRIPE_PRICE_PRO_MONTHLY?: string;
  STRIPE_PRICE_APEX_MONTHLY?: string;
  STRIPE_PREVIOUS_PRICE_STANDARD_MONTHLY?: string;
  STRIPE_PREVIOUS_PRICE_PRO_MONTHLY?: string;
  STRIPE_PREVIOUS_PRICE_APEX_MONTHLY?: string;
  STRIPE_PREVIOUS_RELEASE_COUPON_ID?: string;
  STRIPE_LEGACY_PRICE_STANDARD_MONTHLY?: string;
  STRIPE_LEGACY_PRICE_PRO_MONTHLY?: string;
  STRIPE_LEGACY_PRICE_APEX_MONTHLY?: string;
  STRIPE_INTRO_COUPON_ID?: string;
  STRIPE_LEGACY_RELEASE_COUPON_ID?: string;
  STRIPE_PORTAL_CONFIGURATION_ID?: string;
  STRIPE_API_BASE?: string;
}>;

export type StripeBillingConfig = Readonly<{
  secretKey: string;
  webhookSecret: string;
  standardMonthlyPriceId: string;
  proMonthlyPriceId: string;
  apexMonthlyPriceId: string;
  legacyStandardMonthlyPriceIds: readonly string[];
  legacyProMonthlyPriceIds: readonly string[];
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
  const standardMonthlyPriceId = env.STRIPE_PRICE_STANDARD_MONTHLY?.trim() || "";
  const proMonthlyPriceId = env.STRIPE_PRICE_PRO_MONTHLY?.trim() || "";
  const apexMonthlyPriceId = env.STRIPE_PRICE_APEX_MONTHLY?.trim() || "";
  const previousPrices = {
    standard: env.STRIPE_PREVIOUS_PRICE_STANDARD_MONTHLY?.trim() || "",
    pro: env.STRIPE_PREVIOUS_PRICE_PRO_MONTHLY?.trim() || "",
    apex: env.STRIPE_PREVIOUS_PRICE_APEX_MONTHLY?.trim() || "",
  };
  const previousCouponId = env.STRIPE_PREVIOUS_RELEASE_COUPON_ID?.trim() || "";
  const legacyStandardRaw = env.STRIPE_LEGACY_PRICE_STANDARD_MONTHLY?.trim() || "";
  const legacyProRaw = env.STRIPE_LEGACY_PRICE_PRO_MONTHLY?.trim() || "";
  const legacyApexRaw = env.STRIPE_LEGACY_PRICE_APEX_MONTHLY?.trim() || "";
  const releaseCouponId = env.STRIPE_INTRO_COUPON_ID?.trim() || null;
  const legacyReleaseCouponRaw =
    env.STRIPE_LEGACY_RELEASE_COUPON_ID?.trim() || "";
  const portalConfigurationId =
    env.STRIPE_PORTAL_CONFIGURATION_ID?.trim() || null;
  const hasPrevious = Boolean(
    Object.values(previousPrices).some(Boolean) || previousCouponId ||
      legacyStandardRaw || legacyProRaw || legacyApexRaw || legacyReleaseCouponRaw,
  );
  const anyStripeVar = Boolean(
    secretKey ||
      webhookSecret ||
      standardMonthlyPriceId ||
      proMonthlyPriceId ||
      apexMonthlyPriceId ||
      releaseCouponId ||
      hasPrevious,
  );

  if (
    secretKey &&
    webhookSecret &&
    standardMonthlyPriceId &&
    proMonthlyPriceId &&
    apexMonthlyPriceId &&
    releaseCouponId
  ) {
    // A partial rollout must never silently switch an existing subscriber to
    // the new tariff or send Checkout a full-price line without its coupon.
    const priceIds = [standardMonthlyPriceId, proMonthlyPriceId, apexMonthlyPriceId];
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
        standardMonthlyPriceId,
        proMonthlyPriceId,
        apexMonthlyPriceId,
        previousPricing: hasPrevious ? { prices: previousPrices, couponId: previousCouponId } : null,
        legacyStandardMonthlyPriceIds: parseLegacyIds(
          `${previousPrices.standard},${legacyStandardRaw}`,
          standardMonthlyPriceId,
        ),
        legacyProMonthlyPriceIds: parseLegacyIds(
          `${previousPrices.pro},${legacyProRaw}`,
          proMonthlyPriceId,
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
    case "pro":
      return config.proMonthlyPriceId;
    case "standard":
      return config.standardMonthlyPriceId;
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
    priceId === config.proMonthlyPriceId ||
    config.legacyProMonthlyPriceIds.includes(priceId)
  ) {
    return "pro";
  }
  if (
    priceId === config.standardMonthlyPriceId ||
    config.legacyStandardMonthlyPriceIds.includes(priceId)
  ) {
    return "standard";
  }
  return null;
}

export function isLegacyPriceId(
  config: StripeBillingConfig,
  priceId: string | null | undefined,
): boolean {
  if (!priceId) return false;
  if (
    priceId === config.standardMonthlyPriceId ||
    priceId === config.proMonthlyPriceId ||
    priceId === config.apexMonthlyPriceId
  ) {
    return false;
  }
  return (
    config.legacyStandardMonthlyPriceIds.includes(priceId) ||
    config.legacyProMonthlyPriceIds.includes(priceId) ||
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
