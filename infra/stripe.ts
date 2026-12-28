import * as pulumi from "@pulumi/pulumi";
import * as stripe from "pulumi-stripe";
import {
  planCatalog,
  introMonths,
  previousPlanPrices,
  releaseDiscount,
  releaseHalfPriceDiscount,
  stripeWebhookEvents,
  type PaidPlanId,
} from "../app/src/shared/plans.ts";
import { appPath } from "../app/src/shared/routes.ts";

export type StripeProvisioning = Readonly<{
  standardProductId: pulumi.Output<string>;
  proProductId: pulumi.Output<string>;
  apexProductId: pulumi.Output<string>;
  standardMonthlyPriceId: pulumi.Output<string>;
  proMonthlyPriceId: pulumi.Output<string>;
  apexMonthlyPriceId: pulumi.Output<string>;
  previousStandardMonthlyPriceId: pulumi.Output<string>;
  previousProMonthlyPriceId: pulumi.Output<string>;
  previousApexMonthlyPriceId: pulumi.Output<string>;
  previousReleaseCouponId: pulumi.Output<string>;
  legacyStandardMonthlyPriceIds: pulumi.Output<string>;
  legacyProMonthlyPriceIds: pulumi.Output<string>;
  legacyApexMonthlyPriceIds: pulumi.Output<string>;
  releaseCouponId: pulumi.Output<string>;
  legacyReleaseCouponIds: pulumi.Output<string>;
  webhookEndpointId: pulumi.Output<string>;
  webhookSecret: pulumi.Output<string>;
  portalConfigurationId: pulumi.Output<string>;
}>;

// Declaratively manages TAKA's Stripe catalog, release coupons, webhook endpoint,
// and Customer Portal using the community pulumi-stripe provider. Products, prices,
// coupons, and portal configs use retainOnDelete so billing history and active
// subscriptions are never disrupted on destroy.
export function provisionStripe(
  stage: "dev" | "prd",
  origin: string,
  secretKey: string,
): StripeProvisioning {
  const provider = new stripe.Provider("stripe", {
    apiKey: pulumi.secret(secretKey),
  });
  const keepOpts: pulumi.CustomResourceOptions = {
    provider,
    retainOnDelete: true,
  };

  function v3Price(
    id: "pro" | "premium" | "apex",
    productId: pulumi.Output<string>,
    name: string,
    unitAmount: number,
  ) {
    return new stripe.Price(
      `taka-price-${id}-monthly-v3`,
      {
        product: productId,
        active: true,
        currency: "jpy",
        unitAmount,
        taxBehavior: "inclusive",
        nickname: `TAKA ${name}（月額・通常価格 v3）`,
        lookupKey: `taka_${id}_monthly_v3`,
        recurring: { interval: "month", intervalCount: 1 },
        metadata: { taka_plan: id, taka_stage: stage, taka_pricing: "v3" },
      },
      keepOpts,
    );
  }

  function v4Price(
    id: PaidPlanId,
    productId: pulumi.Output<string>,
    name: string,
    unitAmount: number,
  ) {
    return new stripe.Price(
      `taka-price-${id}-monthly-v4`,
      {
        product: productId,
        active: true,
        currency: "jpy",
        unitAmount,
        taxBehavior: "inclusive",
        nickname: `TAKA ${name}（月額・通常価格 v4）`,
        lookupKey: `taka_${id}_monthly_v4`,
        recurring: { interval: "month", intervalCount: 1 },
        metadata: { taka_plan: id, taka_stage: stage, taka_pricing: "v4" },
      },
      keepOpts,
    );
  }

  // New v4 Standard product & price (¥500/mo regular, ¥350/mo with intro 30% OFF).
  const standardDef = planCatalog.standard;
  const standardProduct = new stripe.Product(
    "taka-plan-standard",
    {
      name: `TAKA ${standardDef.name}`,
      description: standardDef.summary,
      active: true,
      metadata: {
        taka_plan: "standard",
        taka_stage: stage,
      },
    },
    keepOpts,
  );
  const standardV4Price = v4Price(
    "standard",
    standardProduct.id,
    standardDef.name,
    standardDef.regularMonthlyPriceYen,
  );

  // Preserve pre-v4 Products & Prices undisturbed for Pulumi state stability and
  // any pre-existing subscriptions in dev/prd.
  const proDef = planCatalog.pro;
  const proProduct = new stripe.Product(
    "taka-plan-pro",
    {
      name: `TAKA ${proDef.name}`,
      description: proDef.summary,
      active: true,
      metadata: {
        taka_plan: "pro",
        taka_stage: stage,
      },
    },
    keepOpts,
  );
  const legacyProPrice = new stripe.Price(
    "taka-price-pro-monthly",
    {
      product: proProduct.id,
      active: true,
      currency: "jpy",
      unitAmount: previousPlanPrices.standard.monthlyPriceYen,
      taxBehavior: "inclusive",
      nickname: "TAKA Pro（月額）",
      lookupKey: "taka_pro_monthly",
      transferLookupKey: true,
      recurring: { interval: "month", intervalCount: 1 },
      metadata: { taka_plan: "pro", taka_stage: stage },
    },
    keepOpts,
  );
  const previousProPrice = new stripe.Price(
    "taka-price-pro-monthly-regular",
    {
      product: proProduct.id,
      active: true,
      currency: "jpy",
      unitAmount: previousPlanPrices.standard.regularMonthlyPriceYen,
      taxBehavior: "inclusive",
      nickname: "TAKA Pro（月額・通常価格）",
      lookupKey: "taka_pro_monthly_regular",
      transferLookupKey: true,
      recurring: { interval: "month", intervalCount: 1 },
      metadata: { taka_plan: "pro", taka_stage: stage, taka_pricing: "regular" },
    },
    keepOpts,
  );
  const v3ProPrice = v3Price("pro", proProduct.id, "Pro", 600);
  const proV4Price = v4Price(
    "pro",
    proProduct.id,
    proDef.name,
    proDef.regularMonthlyPriceYen,
  );

  // Retain retired Premium Product & Prices undisturbed for historical continuity.
  const premiumProduct = new stripe.Product(
    "taka-plan-premium",
    {
      name: "TAKA Premium",
      description: "旧上位プラン（現行 Pro 相当）",
      active: true,
      metadata: {
        taka_plan: "premium",
        taka_stage: stage,
      },
    },
    keepOpts,
  );
  const legacyPremiumPrice = new stripe.Price(
    "taka-price-premium-monthly",
    {
      product: premiumProduct.id,
      active: true,
      currency: "jpy",
      unitAmount: previousPlanPrices.pro.monthlyPriceYen,
      taxBehavior: "inclusive",
      nickname: "TAKA Premium（月額）",
      lookupKey: "taka_premium_monthly",
      transferLookupKey: true,
      recurring: { interval: "month", intervalCount: 1 },
      metadata: { taka_plan: "premium", taka_stage: stage },
    },
    keepOpts,
  );
  const previousPremiumPrice = new stripe.Price(
    "taka-price-premium-monthly-regular",
    {
      product: premiumProduct.id,
      active: true,
      currency: "jpy",
      unitAmount: previousPlanPrices.pro.regularMonthlyPriceYen,
      taxBehavior: "inclusive",
      nickname: "TAKA Premium（月額・通常価格）",
      lookupKey: "taka_premium_monthly_regular",
      transferLookupKey: true,
      recurring: { interval: "month", intervalCount: 1 },
      metadata: { taka_plan: "premium", taka_stage: stage, taka_pricing: "regular" },
    },
    keepOpts,
  );
  const v3PremiumPrice = v3Price("premium", premiumProduct.id, "Premium", 2000);

  const apexDef = planCatalog.apex;
  const apexProduct = new stripe.Product(
    "taka-plan-apex",
    {
      name: `TAKA ${apexDef.name}`,
      description: apexDef.summary,
      active: true,
      metadata: {
        taka_plan: "apex",
        taka_stage: stage,
      },
    },
    keepOpts,
  );
  const previousApexPrice = new stripe.Price(
    "taka-price-apex-monthly-regular",
    {
      product: apexProduct.id,
      active: true,
      currency: "jpy",
      unitAmount: previousPlanPrices.apex.regularMonthlyPriceYen,
      taxBehavior: "inclusive",
      nickname: "TAKA Apex（月額・通常価格）",
      lookupKey: "taka_apex_monthly_regular",
      transferLookupKey: true,
      recurring: { interval: "month", intervalCount: 1 },
      metadata: { taka_plan: "apex", taka_stage: stage, taka_pricing: "regular" },
    },
    keepOpts,
  );
  const v3ApexPrice = v3Price("apex", apexProduct.id, "Apex", 6000);
  const apexV4Price = v4Price(
    "apex",
    apexProduct.id,
    apexDef.name,
    apexDef.regularMonthlyPriceYen,
  );

  // Preserve the original Pro/Premium-only coupon undisturbed for active subscriptions.
  const releaseCoupon = new stripe.Coupon(
    "taka-coupon-release-half-price",
    {
      name: releaseHalfPriceDiscount.label,
      percentOff: releaseHalfPriceDiscount.percentOff,
      duration: "forever",
      appliesTos: [proProduct.id, premiumProduct.id],
      metadata: {
        taka_campaign: "release_half_price",
        taka_stage: stage,
      },
    },
    keepOpts,
  );

  // Existing subscriptions can still move across legacy tiers with their original 50% offer.
  const releaseCouponAll = new stripe.Coupon(
    "taka-coupon-release-half-price-all",
    {
      name: releaseHalfPriceDiscount.label,
      percentOff: releaseHalfPriceDiscount.percentOff,
      duration: "forever",
      appliesTos: [proProduct.id, premiumProduct.id, apexProduct.id],
      metadata: {
        taka_campaign: "release_half_price_all",
        taka_stage: stage,
      },
    },
    keepOpts,
  );

  // Keep previous coupons intact for subscriptions already using them.
  new stripe.Coupon(
    "taka-coupon-release-30-off",
    {
      name: releaseDiscount.label,
      percentOff: releaseDiscount.percentOff,
      duration: "forever",
      appliesTos: [proProduct.id, premiumProduct.id, apexProduct.id],
      metadata: { taka_campaign: "release_30_off", taka_stage: stage },
    },
    keepOpts,
  );

  const v3IntroCoupon = new stripe.Coupon(
    "taka-coupon-intro-30-off-6-months",
    {
      name: `初回${introMonths}か月 ${releaseDiscount.shortLabel}`,
      percentOff: releaseDiscount.percentOff,
      duration: "repeating",
      durationInMonths: introMonths,
      appliesTos: [proProduct.id, premiumProduct.id, apexProduct.id],
      metadata: { taka_campaign: "intro_6_months", taka_stage: stage },
    },
    keepOpts,
  );

  const currentCoupon = new stripe.Coupon(
    "taka-coupon-intro-30-off-6-months-v4",
    {
      name: `初回${introMonths}か月 ${releaseDiscount.shortLabel}`,
      percentOff: releaseDiscount.percentOff,
      duration: "repeating",
      durationInMonths: introMonths,
      appliesTos: [standardProduct.id, proProduct.id, apexProduct.id],
      metadata: { taka_campaign: "intro_6_months_v4", taka_stage: stage },
    },
    keepOpts,
  );

  const webhook = new stripe.WebhookEndpoint(
    "taka-billing-webhook",
    {
      url: `${origin}/api/billing/webhook`,
      description: `TAKA billing webhook (${stage})`,
      enabledEvents: [...stripeWebhookEvents],
      metadata: {
        taka_stage: stage,
      },
    },
    { provider },
  );

  const portal = new stripe.PortalConfiguration(
    "taka-billing-portal",
    {
      active: true,
      businessProfile: {
        headline: "TAKA プランとお支払いの管理",
        privacyPolicyUrl: `${origin}/privacy`,
        termsOfServiceUrl: `${origin}/terms`,
      },
      defaultReturnUrl: `${origin}${appPath}?billing=portal#plan`,
      features: {
        invoiceHistory: { enabled: true },
        paymentMethodUpdate: { enabled: true },
        subscriptionCancel: {
          enabled: true,
          mode: "at_period_end",
          prorationBehavior: "none",
        },
        // Only the app can select the correct price and coupon for each subscription.
        subscriptionUpdates: [
          {
            enabled: false,
            defaultAllowedUpdates: ["price"],
            prorationBehavior: "create_prorations",
            products: [
              { product: standardProduct.id, prices: [standardV4Price.id] },
              { product: proProduct.id, prices: [proV4Price.id] },
              { product: apexProduct.id, prices: [apexV4Price.id] },
            ],
          },
        ],
      },
      metadata: {
        taka_stage: stage,
      },
    },
    keepOpts,
  );

  return {
    standardProductId: standardProduct.id,
    proProductId: proProduct.id,
    apexProductId: apexProduct.id,
    standardMonthlyPriceId: standardV4Price.id,
    proMonthlyPriceId: proV4Price.id,
    apexMonthlyPriceId: apexV4Price.id,
    previousStandardMonthlyPriceId: previousProPrice.id,
    previousProMonthlyPriceId: previousPremiumPrice.id,
    previousApexMonthlyPriceId: previousApexPrice.id,
    previousReleaseCouponId: releaseCouponAll.id,
    legacyStandardMonthlyPriceIds: pulumi.interpolate`${legacyProPrice.id},${v3ProPrice.id}`,
    legacyProMonthlyPriceIds: pulumi.interpolate`${legacyPremiumPrice.id},${v3PremiumPrice.id}`,
    legacyApexMonthlyPriceIds: v3ApexPrice.id,
    releaseCouponId: currentCoupon.id,
    legacyReleaseCouponIds: pulumi.interpolate`${releaseCoupon.id},${v3IntroCoupon.id}`,
    webhookEndpointId: webhook.id,
    webhookSecret: pulumi.secret(webhook.secret),
    portalConfigurationId: portal.id,
  };
}
