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
        billing.standardMonthlyPriceId, billing.proMonthlyPriceId, billing.apexMonthlyPriceId,
        billing.previousStandardMonthlyPriceId, billing.previousProMonthlyPriceId, billing.previousApexMonthlyPriceId,
        billing.legacyStandardMonthlyPriceIds, billing.legacyProMonthlyPriceIds, billing.legacyApexMonthlyPriceIds,
        billing.releaseCouponId, billing.previousReleaseCouponId, billing.legacyReleaseCouponIds,
        billing.portalConfigurationId,
      ]).apply((ids) => {
        assert.deepEqual(ids, [
          "taka-price-standard-monthly-v4", "taka-price-pro-monthly-v4", "taka-price-apex-monthly-v4",
          "taka-price-pro-monthly-regular", "taka-price-premium-monthly-regular", "taka-price-apex-monthly-regular",
          "taka-price-pro-monthly,taka-price-pro-monthly-v3",
          "taka-price-premium-monthly,taka-price-premium-monthly-v3",
          "taka-price-apex-monthly-v3",
          "taka-coupon-intro-30-off-6-months-v4", "taka-coupon-release-half-price-all",
          "taka-coupon-release-half-price,taka-coupon-intro-30-off-6-months",
          "taka-billing-portal",
        ]);
        return ids;
      }),
    };
  });
  for (const [id, current] of [
    ["standard", 500],
    ["pro", 2000],
    ["apex", 6000],
  ] as const) {
    const price = resources.get(`taka-price-${id}-monthly-v4`)!;
    assert.equal(price.unitAmount, current);
    assert.equal(price.currency, "jpy");
    assert.equal(price.taxBehavior, "inclusive");
    assert.equal(price.product, `taka-plan-${id}`);
    assert.equal(price.lookupKey, `taka_${id}_monthly_v4`);
  }
  for (const [id, previous, v3] of [
    ["pro", 600, 600],
    ["premium", 1000, 2000],
    ["apex", 2000, 6000],
  ] as const) {
    assert.equal(resources.get(`taka-price-${id}-monthly-regular`)?.unitAmount, previous);
    assert.equal(resources.get(`taka-price-${id}-monthly-v3`)?.unitAmount, v3);
  }
  assert.equal(resources.get("taka-price-pro-monthly")?.unitAmount, 300);
  assert.equal(resources.get("taka-price-premium-monthly")?.unitAmount, 500);
  const legacyProducts = ["taka-plan-pro", "taka-plan-premium", "taka-plan-apex"];
  const currentProducts = ["taka-plan-standard", "taka-plan-pro", "taka-plan-apex"];
  for (const [name, rate, eligible] of [
    ["half-price", 50, legacyProducts.slice(0, 2)],
    ["half-price-all", 50, legacyProducts],
    ["30-off", 30, legacyProducts],
  ] as const) {
    const coupon = resources.get(`taka-coupon-release-${name}`)!;
    assert.equal(coupon.percentOff, rate);
    assert.equal(coupon.duration, "forever");
    assert.deepEqual(coupon.appliesTos, eligible);
  }
  const v3Intro = resources.get("taka-coupon-intro-30-off-6-months")!;
  assert.equal(v3Intro.percentOff, 30);
  assert.equal(v3Intro.duration, "repeating");
  assert.equal(v3Intro.durationInMonths, 6);
  assert.deepEqual(v3Intro.appliesTos, legacyProducts);
  const intro = resources.get("taka-coupon-intro-30-off-6-months-v4")!;
  assert.equal(intro.percentOff, 30);
  assert.equal(intro.duration, "repeating");
  assert.equal(intro.durationInMonths, 6);
  assert.deepEqual(intro.appliesTos, currentProducts);
  const features = resources.get("taka-billing-portal")?.features as {
    subscriptionUpdates: { enabled: boolean; products: { product: string; prices: string[] }[] }[];
    paymentMethodUpdate: { enabled: boolean };
  };
  assert.equal(features.subscriptionUpdates[0].enabled, false);
  assert.deepEqual(features.subscriptionUpdates[0].products, [
    { product: "taka-plan-standard", prices: ["taka-price-standard-monthly-v4"] },
    { product: "taka-plan-pro", prices: ["taka-price-pro-monthly-v4"] },
    { product: "taka-plan-apex", prices: ["taka-price-apex-monthly-v4"] },
  ]);
  assert.equal(features.paymentMethodUpdate.enabled, true);
});
