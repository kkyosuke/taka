import * as pulumi from "@pulumi/pulumi";
import * as stripe from "pulumi-stripe";
import {
  planCatalog,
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
  legacyProMonthlyPriceId: pulumi.Output<string>;
  legacyPremiumMonthlyPriceId: pulumi.Output<string>;
  releaseCouponId: pulumi.Output<string>;
  legacyReleaseCouponId: pulumi.Output<string>;
  webhookEndpointId: pulumi.Output<string>;
  webhookSecret: pulumi.Output<string>;
  portalConfigurationId: pulumi.Output<string>;
}>;

// Declaratively manages TAKA's Stripe catalog, release 50% OFF coupon, webhook endpoint,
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
            unitAmount: def.monthlyPriceYen,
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
    const regularPrice = new stripe.Price(
      `taka-price-${id}-monthly-regular`,
      {
        product: product.id,
        active: true,
        currency: "jpy",
        unitAmount: def.regularMonthlyPriceYen,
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
    return { product, legacyPrice, regularPrice };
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

  // New forever 50% OFF coupon covering all paid tiers including Apex.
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
        subscriptionUpdates: [
          {
            enabled: true,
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
    releaseCouponId: releaseCouponAll.id,
    legacyReleaseCouponId: releaseCoupon.id,
    webhookEndpointId: webhook.id,
    webhookSecret: pulumi.secret(webhook.secret),
    portalConfigurationId: portal.id,
  };
}
