import assert from "node:assert/strict";
import { test } from "node:test";
import * as pulumi from "@pulumi/pulumi";
import { provisionStripe } from "../stripe.ts";

test("Stripe は旧料金を維持し、新規決済に新しい税込 Price と初回6か月の 30% OFF を使う", async () => {
  const resources = new Map<string, Record<string, unknown>>();
  await pulumi.runtime.setMocks({
    newResource({ name, inputs }) {
      resources.set(name, inputs);
      return { id: name, state: inputs };
    },
    call: ({ inputs }) => inputs,
  }, "taka", "dev");
  await pulumi.runtime.runInPulumiStack(async () => {
    const billing = provisionStripe("dev", "https://taka.example.org", "mock");
    return {
      prices: pulumi.all([
        billing.proMonthlyPriceId, billing.premiumMonthlyPriceId, billing.apexMonthlyPriceId,
        billing.previousProMonthlyPriceId, billing.previousPremiumMonthlyPriceId, billing.previousApexMonthlyPriceId,
        billing.legacyProMonthlyPriceId, billing.legacyPremiumMonthlyPriceId,
        billing.releaseCouponId, billing.previousReleaseCouponId, billing.legacyReleaseCouponId,
        billing.portalConfigurationId,
      ]).apply((ids) => {
        assert.deepEqual(ids, [
          "taka-price-pro-monthly-v3", "taka-price-premium-monthly-v3", "taka-price-apex-monthly-v3",
          "taka-price-pro-monthly-regular", "taka-price-premium-monthly-regular", "taka-price-apex-monthly-regular",
          "taka-price-pro-monthly", "taka-price-premium-monthly",
          "taka-coupon-intro-30-off-6-months", "taka-coupon-release-half-price-all", "taka-coupon-release-half-price",
          "taka-billing-portal",
        ]);
        return ids;
      }),
    };
  });
  for (const [id, previous, current] of [
    ["pro", 600, 600],
    ["premium", 1000, 2000],
    ["apex", 2000, 6000],
  ] as const) {
    const price = resources.get(`taka-price-${id}-monthly-v3`)!;
    assert.equal(price.unitAmount, current);
    assert.equal(price.currency, "jpy");
    assert.equal(price.taxBehavior, "inclusive");
    assert.equal(price.product, `taka-plan-${id}`);
    assert.equal(price.lookupKey, `taka_${id}_monthly_v3`);
    assert.equal(resources.get(`taka-price-${id}-monthly-regular`)?.unitAmount, previous);
  }
  assert.equal(resources.get("taka-price-pro-monthly")?.unitAmount, 300);
  assert.equal(resources.get("taka-price-premium-monthly")?.unitAmount, 500);
  const products = ["taka-plan-pro", "taka-plan-premium", "taka-plan-apex"];
  for (const [name, rate, eligible] of [
    ["half-price", 50, products.slice(0, 2)],
    ["half-price-all", 50, products],
    ["30-off", 30, products],
  ] as const) {
    const coupon = resources.get(`taka-coupon-release-${name}`)!;
    assert.equal(coupon.percentOff, rate);
    assert.equal(coupon.duration, "forever");
    assert.deepEqual(coupon.appliesTos, eligible);
  }
  const intro = resources.get("taka-coupon-intro-30-off-6-months")!;
  assert.equal(intro.percentOff, 30);
  assert.equal(intro.duration, "repeating");
  assert.equal(intro.durationInMonths, 6);
  assert.deepEqual(intro.appliesTos, products);
  const features = resources.get("taka-billing-portal")?.features as {
    subscriptionUpdates: { enabled: boolean }[];
    paymentMethodUpdate: { enabled: boolean };
  };
  assert.equal(features.subscriptionUpdates[0].enabled, false);
  assert.equal(features.paymentMethodUpdate.enabled, true);
});
