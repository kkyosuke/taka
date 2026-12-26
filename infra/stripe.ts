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
  proProductId: pulumi.Output<string>;
  premiumProductId: pulumi.Output<string>;
  apexProductId: pulumi.Output<string>;
  proMonthlyPriceId: pulumi.Output<string>;
  premiumMonthlyPriceId: pulumi.Output<string>;
  apexMonthlyPriceId: pulumi.Output<string>;
  previousProMonthlyPriceId: pulumi.Output<string>;
  previousPremiumMonthlyPriceId: pulumi.Output<string>;
  previousApexMonthlyPriceId: pulumi.Output<string>;
  previousReleaseCouponId: pulumi.Output<string>;
  legacyProMonthlyPriceId: pulumi.Output<string>;
  legacyPremiumMonthlyPriceId: pulumi.Output<string>;
  releaseCouponId: pulumi.Output<string>;
  legacyReleaseCouponId: pulumi.Output<string>;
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

  function paidPlan(id: PaidPlanId, includeLegacy: boolean) {
    const def = planCatalog[id];
    const previous = previousPlanPrices[id];
    const product = new stripe.Product(
      `taka-plan-${id}`,
      {
        name: `TAKA ${def.name}`,
        description: def.summary,
        active: true,
        metadata: {
          taka_plan: id,
          taka_stage: stage,
        },
      },
      keepOpts,
    );
    // Preserve the original discounted-unitAmount Price resource without replacement so
    // any pre-existing subscriptions remain mapped and undisturbed.
    const legacyPrice = includeLegacy
      ? new stripe.Price(
          `taka-price-${id}-monthly`,
          {
            product: product.id,
            active: true,
            currency: "jpy",
            unitAmount: previous.monthlyPriceYen,
            taxBehavior: "inclusive",
            nickname: `TAKA ${def.name}（月額）`,
            lookupKey: `taka_${id}_monthly`,
            transferLookupKey: true,
            recurring: {
              interval: "month",
              intervalCount: 1,
            },
            metadata: {
              taka_plan: id,
              taka_stage: stage,
            },
          },
          keepOpts,
        )
      : undefined;
    const previousPrice = new stripe.Price(
      `taka-price-${id}-monthly-regular`,
      {
        product: product.id,
        active: true,
        currency: "jpy",
        unitAmount: previous.regularMonthlyPriceYen,
        taxBehavior: "inclusive",
        nickname: `TAKA ${def.name}（月額・通常価格）`,
        lookupKey: `taka_${id}_monthly_regular`,
        transferLookupKey: true,
        recurring: {
          interval: "month",
          intervalCount: 1,
        },
        metadata: {
          taka_plan: id,
          taka_stage: stage,
          taka_pricing: "regular",
        },
      },
      keepOpts,
    );
    // Pro also needs its own ID despite an unchanged regular amount. The Price
    // identifies which offer follows a subscription across renewals and changes.
    const regularPrice = new stripe.Price(
      `taka-price-${id}-monthly-v3`,
      {
        product: product.id,
        active: true,
        currency: "jpy",
        unitAmount: def.regularMonthlyPriceYen,
        taxBehavior: "inclusive",
        nickname: `TAKA ${def.name}（月額・通常価格 v3）`,
        lookupKey: `taka_${id}_monthly_v3`,
        recurring: { interval: "month", intervalCount: 1 },
        metadata: { taka_plan: id, taka_stage: stage, taka_pricing: "v3" },
      },
      keepOpts,
    );
    return { product, legacyPrice, previousPrice, regularPrice };
  }

  const pro = paidPlan("pro", true);
  const premium = paidPlan("premium", true);
  const apex = paidPlan("apex", false);

  // Preserve the original Pro/Premium-only coupon undisturbed for active subscriptions.
  const releaseCoupon = new stripe.Coupon(
    "taka-coupon-release-half-price",
    {
      name: releaseHalfPriceDiscount.label,
      percentOff: releaseHalfPriceDiscount.percentOff,
      duration: "forever",
      appliesTos: [pro.product.id, premium.product.id],
      metadata: {
        taka_campaign: "release_half_price",
        taka_stage: stage,
      },
    },
    keepOpts,
  );

  // Existing subscriptions can still move to Apex with their original 50% offer.
  const releaseCouponAll = new stripe.Coupon(
    "taka-coupon-release-half-price-all",
    {
      name: releaseHalfPriceDiscount.label,
      percentOff: releaseHalfPriceDiscount.percentOff,
      duration: "forever",
      appliesTos: [pro.product.id, premium.product.id, apex.product.id],
      metadata: {
        taka_campaign: "release_half_price_all",
        taka_stage: stage,
      },
    },
    keepOpts,
  );

  // Keep the forever offer intact for subscriptions already using it.
  new stripe.Coupon(
    "taka-coupon-release-30-off",
    {
      name: releaseDiscount.label,
      percentOff: releaseDiscount.percentOff,
      duration: "forever",
      appliesTos: [pro.product.id, premium.product.id, apex.product.id],
      metadata: { taka_campaign: "release_30_off", taka_stage: stage },
    },
    keepOpts,
  );

  const currentCoupon = new stripe.Coupon(
    "taka-coupon-intro-30-off-6-months",
    {
      name: `初回${introMonths}か月 ${releaseDiscount.shortLabel}`,
      percentOff: releaseDiscount.percentOff,
      duration: "repeating",
      durationInMonths: introMonths,
      appliesTos: [pro.product.id, premium.product.id, apex.product.id],
      metadata: { taka_campaign: "intro_6_months", taka_stage: stage },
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
              { product: pro.product.id, prices: [pro.regularPrice.id] },
              { product: premium.product.id, prices: [premium.regularPrice.id] },
              { product: apex.product.id, prices: [apex.regularPrice.id] },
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
    proProductId: pro.product.id,
    premiumProductId: premium.product.id,
    apexProductId: apex.product.id,
    proMonthlyPriceId: pro.regularPrice.id,
    premiumMonthlyPriceId: premium.regularPrice.id,
    apexMonthlyPriceId: apex.regularPrice.id,
    legacyProMonthlyPriceId: pro.legacyPrice!.id,
    legacyPremiumMonthlyPriceId: premium.legacyPrice!.id,
    previousProMonthlyPriceId: pro.previousPrice.id,
    previousPremiumMonthlyPriceId: premium.previousPrice.id,
    previousApexMonthlyPriceId: apex.previousPrice.id,
    previousReleaseCouponId: releaseCouponAll.id,
    releaseCouponId: currentCoupon.id,
    legacyReleaseCouponId: releaseCoupon.id,
    webhookEndpointId: webhook.id,
    webhookSecret: pulumi.secret(webhook.secret),
    portalConfigurationId: portal.id,
  };
}
