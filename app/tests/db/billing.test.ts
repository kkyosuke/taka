import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import {
  effectivePlanForSubscription,
  isActiveStripeSubscription,
  isLegacyPriceId,
  isLegacyReleaseCouponId,
  planIdForPriceId,
  priceIdForPlan,
  resolveBillingConfig,
  type BillingEnv,
} from "../../src/server/billing/config.ts";
import {
  cancelBoardSubscriptionForUser,
  createBoardCheckout,
  createBoardPortal,
  getBoardBillingInvoices,
  getBoardBillingSummary,
  getBoardPlanAndBilling,
  processStripeWebhook,
  reconcileBillingSubscriptions,
  selectAuthoritativeSubscription,
  syncBoardBilling,
  updateBoardSubscription,
} from "../../src/server/billing/service.ts";
import {
  createStripeCustomer,
  listCustomerSubscriptions,
  StripeApiError,
  verifyStripeWebhookSignature,
} from "../../src/server/billing/stripe-client.ts";
import {
  formatBillingCurrencyAmount,
  formatCardBrand,
  invoiceStatusLabel,
} from "../../src/shared/billing.ts";
import { deliverIntroNotices } from "../../src/server/billing/intro-notice.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { getBoardPlan } from "../../src/server/plans/service.ts";
import { STRIPE_CHECKOUT_REFUND_NOTICE } from "../../src/shared/tokushoho.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";

// Construct synthetic Stripe keys dynamically so static secret scanners never false-positive.
const TEST_SECRET_KEY = ["sk", "test", "0".repeat(24)].join("_");
const TEST_WEBHOOK_SECRET = ["whsec", "test", "1".repeat(24)].join("_");
const TEST_STANDARD_PRICE = "price_standard_monthly_test";
const TEST_PRO_PRICE = "price_pro_monthly_test";
const TEST_APEX_PRICE = "price_apex_monthly_test";
const TEST_PORTAL_CONFIG = "bpc_test_123";

function stripeEnv(overrides: Partial<BillingEnv> = {}): BillingEnv {
  return {
    TAKA_STAGE: "dev",
    STRIPE_SECRET_KEY: TEST_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    STRIPE_PRICE_STANDARD_MONTHLY: TEST_STANDARD_PRICE,
    STRIPE_PRICE_PRO_MONTHLY: TEST_PRO_PRICE,
    STRIPE_PRICE_APEX_MONTHLY: TEST_APEX_PRICE,
    STRIPE_INTRO_COUPON_ID: "coupon_test_30",
    STRIPE_PORTAL_CONFIGURATION_ID: TEST_PORTAL_CONFIG,
    ...overrides,
  };
}

function setup() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, email TEXT);
    INSERT INTO user VALUES
      ('u', 'owner@example.test'),
      ('v', 'other@example.test'),
      ('w', 'withdrawn@example.test');
  `);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  return { sqlite, db };
}

function signWebhook(
  rawBody: string,
  secret: string,
  timestampSec: number,
  extraV1?: string,
): string {
  const sig = createHmac("sha256", secret)
    .update(`${timestampSec}.${rawBody}`)
    .digest("hex");
  return extraV1
    ? `t=${timestampSec},v1=${extraV1},v1=${sig}`
    : `t=${timestampSec},v1=${sig}`;
}

test("resolveBillingConfig は Stripe 有効・本番未設定のフェイルクローズ・一部欠落・ローカル直接切替を判定する", () => {
  const full = resolveBillingConfig(
    stripeEnv({ STRIPE_API_BASE: "https://api.stripe.com///" }),
  );
  assert.equal(full.mode, "stripe");
  assert.equal(full.config?.apiBase, "https://api.stripe.com");
  assert.equal(priceIdForPlan(full.config!, "standard"), TEST_STANDARD_PRICE);
  assert.equal(priceIdForPlan(full.config!, "pro"), TEST_PRO_PRICE);
  assert.equal(priceIdForPlan(full.config!, "apex"), TEST_APEX_PRICE);
  assert.equal(planIdForPriceId(full.config!, TEST_STANDARD_PRICE), "standard");
  assert.equal(planIdForPriceId(full.config!, TEST_PRO_PRICE), "pro");
  assert.equal(planIdForPriceId(full.config!, TEST_APEX_PRICE), "apex");
  assert.equal(planIdForPriceId(full.config!, "price_unknown"), null);
  assert.equal(planIdForPriceId(full.config!, null), null);

  // Partial configuration fails closed even on dev/local (including missing Apex price).
  assert.equal(
    resolveBillingConfig({
      TAKA_STAGE: "dev",
      STRIPE_SECRET_KEY: TEST_SECRET_KEY,
    }).mode,
    "unavailable",
  );
  assert.equal(
    resolveBillingConfig({
      TAKA_STAGE: "dev",
      STRIPE_SECRET_KEY: TEST_SECRET_KEY,
      STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      STRIPE_PRICE_STANDARD_MONTHLY: TEST_STANDARD_PRICE,
    }).mode,
    "unavailable",
  );
  assert.equal(
    resolveBillingConfig({
      TAKA_STAGE: "dev",
      STRIPE_SECRET_KEY: TEST_SECRET_KEY,
      STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      STRIPE_PRICE_STANDARD_MONTHLY: TEST_STANDARD_PRICE,
      STRIPE_PRICE_PRO_MONTHLY: TEST_PRO_PRICE,
    }).mode,
    "unavailable",
  );

  // Production without Stripe keys fails closed.
  assert.equal(resolveBillingConfig({ TAKA_STAGE: "prd" }).mode, "unavailable");

  // Local and dev without any Stripe variables preserve direct plan switching.
  assert.equal(resolveBillingConfig({}).mode, "direct");
  assert.equal(resolveBillingConfig({ TAKA_STAGE: "dev" }).mode, "direct");

  // Subscription status to plan mapping.
  assert.equal(isActiveStripeSubscription("active"), true);
  assert.equal(isActiveStripeSubscription("trialing"), true);
  assert.equal(isActiveStripeSubscription("past_due"), true);
  assert.equal(isActiveStripeSubscription("incomplete"), false);
  assert.equal(isActiveStripeSubscription("canceled"), false);
  assert.equal(isActiveStripeSubscription("unpaid"), false);
  assert.equal(isActiveStripeSubscription("paused"), false);
  assert.equal(isActiveStripeSubscription(null), false);

  assert.equal(
    effectivePlanForSubscription(full.config!, "active", TEST_STANDARD_PRICE, "free"),
    "standard",
  );
  assert.equal(
    effectivePlanForSubscription(
      full.config!,
      "past_due",
      TEST_PRO_PRICE,
      "free",
    ),
    "pro",
  );
  assert.equal(
    effectivePlanForSubscription(full.config!, "active", TEST_APEX_PRICE, "free"),
    "apex",
  );
  assert.equal(
    effectivePlanForSubscription(full.config!, "active", "price_other", "standard"),
    "free",
  );
  assert.equal(
    effectivePlanForSubscription(
      full.config!,
      "incomplete",
      TEST_STANDARD_PRICE,
      "free",
    ),
    "free",
  );
  assert.equal(
    effectivePlanForSubscription(
      full.config!,
      "incomplete",
      TEST_PRO_PRICE,
      "standard",
    ),
    "standard",
  );
  assert.equal(
    effectivePlanForSubscription(
      full.config!,
      "canceled",
      TEST_APEX_PRICE,
      "apex",
    ),
    "free",
  );
});

test("verifyStripeWebhookSignature は署名・鍵ローテーション・改ざん・時刻許容範囲（±300秒）を検証する", () => {
  const nowMs = 1_760_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  const body = JSON.stringify({ id: "evt_1", type: "invoice.paid" });

  assert.equal(
    verifyStripeWebhookSignature(
      body,
      signWebhook(body, TEST_WEBHOOK_SECRET, nowSec),
      TEST_WEBHOOK_SECRET,
      nowMs,
    ),
    true,
  );
  // Multiple v1 entries (secret rotation) pass when any entry matches.
  assert.equal(
    verifyStripeWebhookSignature(
      body,
      signWebhook(body, TEST_WEBHOOK_SECRET, nowSec, "a".repeat(64)),
      TEST_WEBHOOK_SECRET,
      nowMs,
    ),
    true,
  );
  // Exact boundary ±300s passes; ±301s fails.
  assert.equal(
    verifyStripeWebhookSignature(
      body,
      signWebhook(body, TEST_WEBHOOK_SECRET, nowSec - 300),
      TEST_WEBHOOK_SECRET,
      nowMs,
    ),
    true,
  );
  assert.equal(
    verifyStripeWebhookSignature(
      body,
      signWebhook(body, TEST_WEBHOOK_SECRET, nowSec - 301),
      TEST_WEBHOOK_SECRET,
      nowMs,
    ),
    false,
  );
  assert.equal(
    verifyStripeWebhookSignature(
      body,
      signWebhook(body, TEST_WEBHOOK_SECRET, nowSec + 300),
      TEST_WEBHOOK_SECRET,
      nowMs,
    ),
    true,
  );
  assert.equal(
    verifyStripeWebhookSignature(
      body,
      signWebhook(body, TEST_WEBHOOK_SECRET, nowSec + 301),
      TEST_WEBHOOK_SECRET,
      nowMs,
    ),
    false,
  );
  // Tampered body, wrong secret, missing/malformed headers all fail.
  assert.equal(
    verifyStripeWebhookSignature(
      body + " ",
      signWebhook(body, TEST_WEBHOOK_SECRET, nowSec),
      TEST_WEBHOOK_SECRET,
      nowMs,
    ),
    false,
  );
  assert.equal(
    verifyStripeWebhookSignature(
      body,
      signWebhook(body, TEST_WEBHOOK_SECRET, nowSec),
      "wrong_secret",
      nowMs,
    ),
    false,
  );
  assert.equal(
    verifyStripeWebhookSignature(body, null, TEST_WEBHOOK_SECRET, nowMs),
    false,
  );
  assert.equal(
    verifyStripeWebhookSignature(
      body,
      `t=${nowSec},v1=not-hex`,
      TEST_WEBHOOK_SECRET,
      nowMs,
    ),
    false,
  );
});

test("createBoardCheckout と createBoardPortal は権限・顧客再利用・重複契約409・リダイレクトURL検証を守る", async () => {
  const { sqlite, db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  const agentRes = await manage(db, owner, ["agents"], "POST", {
    name: "Billing AI",
  });
  assert.ok("id" in agentRes);
  const aiActor = { boardId: owner.boardId, agentId: agentRes.id };
  const env = stripeEnv();
  const origin = "https://taka.example.org";

  const calls: { method: string; url: string; body: string; idem: string | null }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "manual");
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    const headers = new Headers(init?.headers);
    calls.push({ method, url, body, idem: headers.get("idempotency-key") });
    if (new URL(url).pathname === "/v1/subscriptions") {
      return Response.json({ data: [] });
    }
    if (url.endsWith("/v1/customers")) {
      return Response.json({ id: "cus_owner_1" });
    }
    if (url.endsWith("/v1/checkout/sessions")) {
      return Response.json({ url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    }
    if (url.endsWith("/v1/billing_portal/sessions")) {
      return Response.json({ url: "https://billing.stripe.com/p/session/bps_test_1" });
    }
    throw new Error(`Unexpected Stripe fetch: ${method} ${url}`);
  };

  // Rejects portal before any customer exists.
  await assert.rejects(
    createBoardPortal(db, owner, {}, env, origin, fakeFetch),
    { status: 400 },
  );

  // Rejects invalid planId, unknown field, invalid returnTo, AI key, foreign board, unavailable/direct modes.
  await assert.rejects(
    createBoardCheckout(
      db,
      owner,
      { email: "owner@example.test", name: "Owner" },
      { planId: "free" },
      env,
      origin,
      new Date("2026-06-01T00:00:00Z"),
      fakeFetch,
    ),
    { status: 400 },
  );
  await assert.rejects(
    createBoardCheckout(
      db,
      owner,
      { email: "owner@example.test", name: "Owner" },
      { planId: "pro", returnTo: "https://evil.example" },
      env,
      origin,
      new Date("2026-06-01T00:00:00Z"),
      fakeFetch,
    ),
    { status: 400 },
  );
  await assert.rejects(
    createBoardCheckout(
      db,
      aiActor,
      { email: "owner@example.test", name: "Owner" },
      { planId: "pro" },
      env,
      origin,
      new Date("2026-06-01T00:00:00Z"),
      fakeFetch,
    ),
    { status: 403 },
  );
  await assert.rejects(
    createBoardCheckout(
      db,
      owner,
      { email: "owner@example.test", name: "Owner" },
      { planId: "pro", boardId: other.boardId },
      env,
      origin,
      new Date("2026-06-01T00:00:00Z"),
      fakeFetch,
    ),
    { status: 403 },
  );
  await assert.rejects(
    createBoardCheckout(
      db,
      owner,
      { email: "owner@example.test", name: "Owner" },
      { planId: "pro" },
      { TAKA_STAGE: "prd" },
      origin,
      new Date("2026-06-01T00:00:00Z"),
      fakeFetch,
    ),
    { status: 503 },
  );
  await assert.rejects(
    createBoardCheckout(
      db,
      owner,
      { email: "owner@example.test", name: "Owner" },
      { planId: "pro" },
      { TAKA_STAGE: "dev" },
      origin,
      new Date("2026-06-01T00:00:00Z"),
      fakeFetch,
    ),
    { status: 400 },
  );

  // First checkout creates Stripe customer with board idempotency key and returns safe Stripe URL.
  const first = await createBoardCheckout(
    db,
    owner,
    { email: "owner@example.test", name: "Owner" },
    { planId: "standard", boardId: owner.boardId },
    env,
    origin,
    new Date("2026-06-01T00:00:00Z"),
    fakeFetch,
  );
  assert.equal(first.url, "https://checkout.stripe.com/c/pay/cs_test_1");
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.idem, `taka-customer-${owner.boardId}`);
  const firstCheckoutParams = new URLSearchParams(calls[1]!.body);
  assert.equal(firstCheckoutParams.get("customer"), "cus_owner_1");
  assert.equal(firstCheckoutParams.get("line_items[0][price]"), TEST_STANDARD_PRICE);
  assert.equal(
    firstCheckoutParams.get("success_url"),
    `${origin}/app?billing=success#plan`,
  );
  assert.equal(
    firstCheckoutParams.get("cancel_url"),
    `${origin}/app?billing=cancel#plan`,
  );

  // Second checkout reuses saved customerId without calling /v1/customers again, and supports returnTo="account".
  const second = await createBoardCheckout(
    db,
    owner,
    { email: "owner@example.test", name: "Owner" },
    { planId: "pro", returnTo: "account" },
    env,
    origin,
    new Date("2026-06-01T00:01:00Z"),
    fakeFetch,
  );
  assert.equal(second.url, "https://checkout.stripe.com/c/pay/cs_test_1");
  assert.equal(calls.length, 4);
  assert.equal(new URL(calls[2]!.url).searchParams.get("customer"), "cus_owner_1");
  const secondCheckoutParams = new URLSearchParams(calls[3]!.body);
  assert.equal(secondCheckoutParams.get("line_items[0][price]"), TEST_PRO_PRICE);
  assert.equal(
    secondCheckoutParams.get("success_url"),
    `${origin}/account?billing=success`,
  );

  // Portal session works once customer exists, and passes configuration + return_url.
  const portal = await createBoardPortal(
    db,
    owner,
    { boardId: owner.boardId, returnTo: "plan" },
    env,
    origin,
    fakeFetch,
  );
  assert.equal(portal.url, "https://billing.stripe.com/p/session/bps_test_1");
  const portalParams = new URLSearchParams(calls[4]!.body);
  assert.equal(portalParams.get("customer"), "cus_owner_1");
  assert.equal(portalParams.get("configuration"), TEST_PORTAL_CONFIG);
  assert.equal(portalParams.get("return_url"), `${origin}/app?billing=portal#plan`);

  // Unsafe non-Stripe redirect URL from upstream is rejected with 502.
  const evilFetch: typeof fetch = async () =>
    Response.json({ url: "https://evil.example.test/phish" });
  await assert.rejects(
    createBoardPortal(db, owner, {}, env, origin, evilFetch),
    { status: 502 },
  );

  // Suspended user cannot open Checkout or Portal.
  sqlite.exec(
    `INSERT INTO user_restriction(user_id, kind, since, reason) VALUES ('u', 'suspended', 100, 'test')`,
  );
  await assert.rejects(
    createBoardCheckout(
      db,
      owner,
      { email: "owner@example.test", name: "Owner" },
      { planId: "standard" },
      env,
      origin,
      new Date("2026-06-01T00:02:00Z"),
      fakeFetch,
    ),
    { status: 403 },
  );
  await assert.rejects(
    createBoardPortal(db, owner, {}, env, origin, fakeFetch),
    { status: 403 },
  );
});

test("processStripeWebhook は決済完了・プラン変更・支払い遅延・重複・順不同・旧契約遅延・退会自動解約を整合処理する", async () => {
  const { sqlite, db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const withdrawnOwner = await resolveActor(db, null, async () => "w");
  const env = stripeEnv();
  const baseSec = 1_760_000_000;
  const now = new Date(baseSec * 1000);

  const subsById = new Map<string, Record<string, unknown>>([
    [
      "sub_1",
      {
        id: "sub_1",
        customer: "cus_1",
        status: "active",
        current_period_end: baseSec + 30 * 86400,
        cancel_at_period_end: false,
        metadata: { board_id: owner.boardId },
        items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
      },
    ],
  ]);
  const canceledSubs: string[] = [];
  let retrieveCalls = 0;

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.includes("/v1/subscriptions/")) {
      retrieveCalls++;
      const subId = decodeURIComponent(url.split("/v1/subscriptions/")[1]!.split("?")[0]!);
      const found = subsById.get(subId);
      if (!found) return new Response("not found", { status: 404 });
      return Response.json(found);
    }
    if (method === "DELETE" && url.includes("/v1/subscriptions/")) {
      const subId = url.split("/v1/subscriptions/")[1]!;
      canceledSubs.push(subId);
      if (subId === "sub_missing") {
        return new Response("not found", { status: 404 });
      }
      return Response.json({ id: subId, status: "canceled" });
    }
    throw new Error(`Unexpected Stripe fetch: ${method} ${url}`);
  };

  async function deliver(event: Record<string, unknown>, secret = TEST_WEBHOOK_SECRET) {
    const raw = JSON.stringify(event);
    const sig = signWebhook(raw, secret, baseSec);
    return processStripeWebhook(db, raw, sig, env, now, fakeFetch);
  }

  // Invalid signature returns 400; unavailable mode returns 503.
  await assert.rejects(
    deliver({ id: "evt_bad_sig", type: "invoice.paid", data: { object: {} } }, "wrong"),
    { status: 400 },
  );
  await assert.rejects(
    processStripeWebhook(db, "{}", "t=1,v1=abc", { TAKA_STAGE: "prd" }, now, fakeFetch),
    { status: 503 },
  );

  // 1. checkout.session.completed activates Standard.
  const checkoutRes = await deliver({
    id: "evt_checkout_1",
    type: "checkout.session.completed",
    created: baseSec + 10,
    data: {
      object: {
        mode: "subscription",
        subscription: "sub_1",
        client_reference_id: owner.boardId,
      },
    },
  });
  assert.deepEqual(checkoutRes, {
    received: true,
    boardId: owner.boardId,
    planId: "standard",
  });
  assert.equal(retrieveCalls, 1);
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "standard");
  const summaryAfterStandard = await getBoardBillingSummary(db, owner.boardId, env);
  assert.equal(summaryAfterStandard.mode, "stripe");
  assert.equal(summaryAfterStandard.status, "active");
  assert.equal(summaryAfterStandard.managedByStripe, true);
  assert.equal(summaryAfterStandard.hasCustomer, true);
  assert.equal(summaryAfterStandard.cancelAtPeriodEnd, false);

  // Duplicate active subscription checkout is blocked with 409.
  await assert.rejects(
    createBoardCheckout(
      db,
      owner,
      { email: "owner@example.test", name: "Owner" },
      { planId: "pro" },
      env,
      "https://taka.example.org",
      now,
      fakeFetch,
    ),
    { status: 409 },
  );

  // 2. Duplicate event.id is a safe idempotent no-op without calling Stripe API again.
  const dupRes = await deliver({
    id: "evt_checkout_1",
    type: "checkout.session.completed",
    created: baseSec + 10,
    data: { object: { mode: "subscription", subscription: "sub_1" } },
  });
  assert.deepEqual(dupRes, { received: true, duplicate: true });
  assert.equal(retrieveCalls, 1);

  // 3. customer.subscription.updated fetches live Stripe state (Pro + cancel_at_period_end: true).
  subsById.set("sub_1", {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    current_period_end: baseSec + 60 * 86400,
    cancel_at_period_end: true,
    items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
  });
  const updRes = await deliver({
    id: "evt_sub_pro",
    type: "customer.subscription.updated",
    created: baseSec + 20,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "active",
        current_period_end: baseSec + 60 * 86400,
        cancel_at_period_end: true,
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
      },
    },
  });
  assert.deepEqual(updRes, {
    received: true,
    boardId: owner.boardId,
    planId: "pro",
  });
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");
  const summaryAfterPro = await getBoardBillingSummary(db, owner.boardId, env);
  assert.equal(summaryAfterPro.cancelAtPeriodEnd, true);

  // 3b. Same-second out-of-order event carrying a stale snapshot (Standard / cancel_at_period_end: false)
  // re-fetches live Stripe state so newer Pro / cancel_at_period_end: true is NEVER rolled back.
  const sameSecondRes = await deliver({
    id: "evt_sub_same_second_stale",
    type: "customer.subscription.updated",
    created: baseSec + 20,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "active",
        current_period_end: baseSec + 30 * 86400,
        cancel_at_period_end: false,
        items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
      },
    },
  });
  assert.equal(sameSecondRes.planId, "pro");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");
  assert.equal(
    (await getBoardBillingSummary(db, owner.boardId, env)).cancelAtPeriodEnd,
    true,
  );

  // 3c. Mismatched customer in live Stripe response is rejected with StripeApiError(502).
  subsById.set("sub_1", {
    id: "sub_1",
    customer: "cus_hijack",
    status: "active",
    items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
  });
  await assert.rejects(
    deliver({
      id: "evt_sub_customer_mismatch",
      type: "customer.subscription.updated",
      created: baseSec + 25,
      data: {
        object: {
          id: "sub_1",
          customer: "cus_1",
          status: "active",
          items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
        },
      },
    }),
    (err: unknown) => err instanceof StripeApiError && err.status === 502,
  );
  // Restore valid live state for sub_1 before testing out-of-order stale event handling.
  subsById.set("sub_1", {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    current_period_end: baseSec + 60 * 86400,
    cancel_at_period_end: true,
    items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
  });

  // 4. Stale out-of-order event (created < lastEventCreated) is ignored WITHOUT calling Stripe API.
  const retrieveBeforeStale = retrieveCalls;
  const staleRes = await deliver({
    id: "evt_stale_standard",
    type: "customer.subscription.updated",
    created: baseSec + 15,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "canceled",
        cancel_at_period_end: false,
        items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
      },
    },
  });
  assert.deepEqual(staleRes, { received: true, ignored: true });
  assert.equal(retrieveCalls, retrieveBeforeStale);
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");
  assert.equal(
    (await getBoardBillingSummary(db, owner.boardId, env)).status,
    "active",
  );

  // 5. invoice.payment_failed sets status to past_due while keeping Pro until Stripe cancels.
  subsById.set("sub_1", {
    id: "sub_1",
    customer: "cus_1",
    status: "past_due",
    current_period_end: baseSec + 60 * 86400,
    cancel_at_period_end: true,
    items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
  });
  const pastDueRes = await deliver({
    id: "evt_inv_failed",
    type: "invoice.payment_failed",
    created: baseSec + 30,
    data: { object: { subscription: "sub_1" } },
  });
  assert.equal(pastDueRes.planId, "pro");
  assert.equal(
    (await getBoardBillingSummary(db, owner.boardId, env)).status,
    "past_due",
  );

  // 6. Late canceled event for an older superseded subscription does NOT overwrite active sub_1 (even when Stripe returns 404).
  const supersededRes = await deliver({
    id: "evt_old_sub_canceled",
    type: "customer.subscription.deleted",
    created: baseSec + 35,
    data: {
      object: {
        id: "sub_0_old",
        customer: "cus_1",
        status: "canceled",
        items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
      },
    },
  });
  assert.deepEqual(supersededRes, { received: true, ignored: true });
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");

  // 7. Unknown price ID fails closed to Free.
  subsById.set("sub_1", {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    items: { data: [{ price: { id: "price_unrecognized" } }] },
  });
  const unknownPriceRes = await deliver({
    id: "evt_unknown_price",
    type: "customer.subscription.updated",
    created: baseSec + 40,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "active",
        items: { data: [{ price: { id: "price_unrecognized" } }] },
      },
    },
  });
  assert.equal(unknownPriceRes.planId, "free");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "free");

  // Restore Standard then cancel via customer.subscription.deleted -> Free (including 404 fallback).
  subsById.set("sub_1", {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
  });
  await deliver({
    id: "evt_restore_standard",
    type: "customer.subscription.updated",
    created: baseSec + 45,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "active",
        items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
      },
    },
  });
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "standard");

  subsById.delete("sub_1");
  const deletedRes = await deliver({
    id: "evt_deleted",
    type: "customer.subscription.deleted",
    created: baseSec + 50,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "canceled",
        items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
      },
    },
  });
  assert.equal(deletedRes.planId, "free");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "free");
  const summaryAfterCancel = await getBoardBillingSummary(db, owner.boardId, env);
  assert.equal(summaryAfterCancel.status, "canceled");
  assert.equal(summaryAfterCancel.managedByStripe, false);
  assert.equal(summaryAfterCancel.hasCustomer, true);

  // 8. Withdrawn owner receiving an active subscription webhook triggers automatic cancellation.
  sqlite.exec(
    `INSERT INTO user_restriction(user_id, kind, since, reason) VALUES ('w', 'withdrawn', 100, '退会')`,
  );
  subsById.set("sub_withdrawn_1", {
    id: "sub_withdrawn_1",
    customer: "cus_withdrawn_1",
    status: "active",
    metadata: { board_id: withdrawnOwner.boardId },
    items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
  });
  const withdrawnRes = await deliver({
    id: "evt_withdrawn_sub",
    type: "customer.subscription.created",
    created: baseSec + 60,
    data: {
      object: {
        id: "sub_withdrawn_1",
        customer: "cus_withdrawn_1",
        status: "active",
        metadata: { board_id: withdrawnOwner.boardId },
        items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
      },
    },
  });
  assert.equal(withdrawnRes.planId, "free");
  assert.deepEqual(canceledSubs, ["sub_withdrawn_1"]);
  assert.equal((await getBoardPlan(db, withdrawnOwner.boardId)).id, "free");
  assert.equal(
    (await getBoardBillingSummary(db, withdrawnOwner.boardId, env)).status,
    "canceled",
  );
});

test("cancelBoardSubscriptionForUser は退会時に有効契約を Stripe 解約して無料へ戻し、404 や未契約も安全に扱う", async () => {
  const { db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  const env = stripeEnv();
  const baseSec = 1_760_000_000;
  const now = new Date(baseSec * 1000);

  // No-op when user has no subscription.
  const none = await cancelBoardSubscriptionForUser(db, "v", env, now);
  assert.deepEqual(none, { canceled: false, subscriptionId: null });

  const canceled: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.includes("/v1/subscriptions/sub_to_cancel")) {
      return Response.json({
        id: "sub_to_cancel",
        customer: "cus_to_cancel",
        status: "active",
        metadata: { board_id: owner.boardId },
        items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
      });
    }
    if (method === "GET" && url.includes("/v1/subscriptions/sub_already_gone")) {
      return Response.json({
        id: "sub_already_gone",
        customer: "cus_404",
        status: "active",
        metadata: { board_id: other.boardId },
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
      });
    }
    if (method === "DELETE" && url.includes("/v1/subscriptions/")) {
      const subId = url.split("/v1/subscriptions/")[1]!;
      canceled.push(subId);
      if (subId === "sub_already_gone") {
        return new Response("missing", { status: 404 });
      }
      return Response.json({ id: subId, status: "canceled" });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  // Seed active Standard subscription via webhook.
  const raw = JSON.stringify({
    id: "evt_seed_cancel",
    type: "customer.subscription.created",
    created: baseSec + 1,
    data: {
      object: {
        id: "sub_to_cancel",
        customer: "cus_to_cancel",
        status: "active",
        metadata: { board_id: owner.boardId },
        items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
      },
    },
  });
  await processStripeWebhook(
    db,
    raw,
    signWebhook(raw, TEST_WEBHOOK_SECRET, baseSec),
    env,
    now,
    fakeFetch,
  );
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "standard");

  const result = await cancelBoardSubscriptionForUser(
    db,
    "u",
    env,
    new Date(baseSec * 1000 + 1000),
    fakeFetch,
  );
  assert.deepEqual(result, { canceled: true, subscriptionId: "sub_to_cancel" });
  assert.deepEqual(canceled, ["sub_to_cancel"]);
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "free");
  assert.equal(
    (await getBoardBillingSummary(db, owner.boardId, env)).status,
    "canceled",
  );

  // Second call is a no-op because subscription is already canceled.
  assert.deepEqual(
    await cancelBoardSubscriptionForUser(db, "u", env, now, fakeFetch),
    { canceled: false, subscriptionId: null },
  );

  // Handles Stripe 404 (already deleted upstream) gracefully.
  const raw404 = JSON.stringify({
    id: "evt_seed_404",
    type: "customer.subscription.created",
    created: baseSec + 2,
    data: {
      object: {
        id: "sub_already_gone",
        customer: "cus_404",
        status: "active",
        metadata: { board_id: other.boardId },
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
      },
    },
  });
  await processStripeWebhook(
    db,
    raw404,
    signWebhook(raw404, TEST_WEBHOOK_SECRET, baseSec),
    env,
    now,
    fakeFetch,
  );
  const goneRes = await cancelBoardSubscriptionForUser(
    db,
    "v",
    env,
    now,
    fakeFetch,
  );
  assert.deepEqual(goneRes, { canceled: true, subscriptionId: "sub_already_gone" });
  assert.equal((await getBoardPlan(db, other.boardId)).id, "free");
});

test("stripe-client は redirect:'manual' で 3xx を拒否し、安全なエラーコードのみ記録する", async () => {
  const resolved = resolveBillingConfig(stripeEnv());
  assert.equal(resolved.mode, "stripe");
  const config = resolved.config!;
  const input = {
    email: "owner@example.test",
    name: "Owner",
    boardId: "board-redirect-test",
    userId: "u",
  };

  // 3xx redirect must fail with code "redirect" without parsing redirect JSON body.
  await assert.rejects(
    createStripeCustomer(config, input, async (_url, init) => {
      assert.equal(init?.redirect, "manual");
      return new Response(
        JSON.stringify({ error: { code: "should_not_be_read" } }),
        {
          status: 302,
          headers: { Location: "https://evil.example/steal" },
        },
      );
    }),
    (err: unknown) =>
      err instanceof StripeApiError && err.status === 302 && err.code === "redirect",
  );

  // Safe allowlisted Stripe error code is preserved; raw message is never exposed in code.
  await assert.rejects(
    createStripeCustomer(config, input, async () =>
      Response.json(
        {
          error: {
            type: "invalid_request_error",
            code: "permissions_error",
            message: "secret@example.test",
          },
        },
        { status: 403 },
      ),
    ),
    (err: unknown) =>
      err instanceof StripeApiError &&
      err.status === 403 &&
      err.code === "permissions_error",
  );

  // Unsafe error code falls back to allowlisted error.type or null.
  await assert.rejects(
    createStripeCustomer(config, input, async () =>
      Response.json(
        {
          error: {
            type: "authentication_error",
            code: "bad code with spaces & PII",
          },
        },
        { status: 401 },
      ),
    ),
    (err: unknown) =>
      err instanceof StripeApiError &&
      err.status === 401 &&
      err.code === "authentication_error",
  );

  await assert.rejects(
    createStripeCustomer(config, input, async () => {
      throw new TypeError("network failed");
    }),
    (err: unknown) =>
      err instanceof StripeApiError && err.status === 502 && err.code === "network",
  );
});

test("updateBoardSubscription と createBoardPortal(flow) は権限・past_due・顧客一致を検証し、解約・再開・プラン変更を即時反映する", async () => {
  const { sqlite, db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  const agentRes = await manage(db, owner, ["agents"], "POST", {
    name: "Sub Test AI",
  });
  assert.ok("id" in agentRes);
  const aiActor = { boardId: owner.boardId, agentId: agentRes.id };
  const env = stripeEnv();
  const origin = "https://taka.example.org";
  const now = new Date("2026-06-15T00:00:00Z");

  // Rejects unauthenticated/AI/foreign/invalid input/non-Stripe modes/no active subscription.
  await assert.rejects(
    updateBoardSubscription(db, aiActor, { action: "cancel" }, env, now),
    { status: 403 },
  );
  await assert.rejects(
    updateBoardSubscription(
      db,
      owner,
      { action: "cancel", boardId: other.boardId },
      env,
      now,
    ),
    { status: 403 },
  );
  await assert.rejects(
    updateBoardSubscription(db, owner, { action: "unknown" }, env, now),
    { status: 400 },
  );
  await assert.rejects(
    updateBoardSubscription(
      db,
      owner,
      { action: "cancel", planId: "pro" },
      env,
      now,
    ),
    { status: 400 },
  );
  await assert.rejects(
    updateBoardSubscription(
      db,
      owner,
      { action: "change_plan", planId: "free" },
      env,
      now,
    ),
    { status: 400 },
  );
  await assert.rejects(
    updateBoardSubscription(db, owner, { action: "cancel" }, { TAKA_STAGE: "prd" }, now),
    { status: 503 },
  );
  await assert.rejects(
    updateBoardSubscription(db, owner, { action: "cancel" }, { TAKA_STAGE: "dev" }, now),
    { status: 400 },
  );
  await assert.rejects(
    updateBoardSubscription(db, owner, { action: "cancel" }, env, now),
    { status: 409 },
  );

  // Seed an active Standard subscription via webhook.
  const baseSec = Math.floor(now.getTime() / 1000);
  const seedSub = {
    id: "sub_inapp_1",
    customer: "cus_inapp_1",
    status: "active",
    current_period_end: baseSec + 86400 * 30,
    cancel_at_period_end: false,
    metadata: { board_id: owner.boardId },
    items: { data: [{ id: "si_inapp_1", price: { id: TEST_STANDARD_PRICE } }] },
  };
  const seedRaw = JSON.stringify({
    id: "evt_seed_inapp_1",
    type: "customer.subscription.created",
    created: baseSec,
    data: { object: seedSub },
  });
  await processStripeWebhook(
    db,
    seedRaw,
    signWebhook(seedRaw, TEST_WEBHOOK_SECRET, baseSec),
    env,
    now,
    async () => Response.json(seedSub),
  );

  const calls: { method: string; url: string; body: string }[] = [];
  let currentSub = {
    id: "sub_inapp_1",
    customer: "cus_inapp_1",
    status: "active",
    current_period_end: baseSec + 86400 * 30,
    cancel_at_period_end: false,
    metadata: { board_id: owner.boardId },
    items: { data: [{ id: "si_inapp_1", price: { id: TEST_STANDARD_PRICE } }] },
  };
  let mismatchCustomer = false;

  const fakeFetch: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "manual");
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ method, url, body });
    if (method === "GET" && url.endsWith("/v1/subscriptions/sub_inapp_1?expand[]=discounts")) {
      return Response.json(currentSub);
    }
    if (method === "POST" && url.endsWith("/v1/subscriptions/sub_inapp_1")) {
      const params = new URLSearchParams(body);
      if (params.has("cancel_at_period_end")) {
        currentSub = {
          ...currentSub,
          cancel_at_period_end: params.get("cancel_at_period_end") === "true",
        };
      }
      if (params.get("items[0][price]")) {
        currentSub = {
          ...currentSub,
          items: {
            data: [{ id: "si_inapp_1", price: { id: params.get("items[0][price]")! } }],
          },
        };
      }
      return Response.json({
        ...currentSub,
        customer: mismatchCustomer ? "cus_wrong_owner" : currentSub.customer,
      });
    }
    if (method === "POST" && url.endsWith("/v1/billing_portal/sessions")) {
      return Response.json({ url: "https://billing.stripe.com/p/session/bps_pm_1" });
    }
    throw new Error(`Unexpected Stripe fetch: ${method} ${url}`);
  };

  // 1. Period-end cancel succeeds in-app without advancing last_event_created.
  const canceled = await updateBoardSubscription(
    db,
    owner,
    { action: "cancel", boardId: owner.boardId },
    env,
    new Date(now.getTime() + 5_000),
    fakeFetch,
  );
  assert.equal(canceled.plan.id, "standard");
  assert.equal(canceled.billing.cancelAtPeriodEnd, true);
  assert.equal(canceled.billing.managedByStripe, true);
  const lastEventAfterCancel = sqlite
    .prepare("SELECT last_event_created FROM board_billing WHERE board_id = ?")
    .get(owner.boardId) as { last_event_created: number };
  assert.equal(lastEventAfterCancel.last_event_created, baseSec);

  // 2. Resume clears cancel_at_period_end in-app.
  const resumed = await updateBoardSubscription(
    db,
    owner,
    { action: "resume", boardId: owner.boardId },
    env,
    new Date(now.getTime() + 10_000),
    fakeFetch,
  );
  assert.equal(resumed.billing.cancelAtPeriodEnd, false);

  // 3. Standard -> Pro -> Apex change_plan uses create_prorations and updates D1 immediately.
  const upgraded = await updateBoardSubscription(
    db,
    owner,
    { action: "change_plan", planId: "pro", boardId: owner.boardId },
    env,
    new Date(now.getTime() + 15_000),
    fakeFetch,
  );
  assert.equal(upgraded.plan.id, "pro");
  assert.equal(upgraded.plan.monthlyPriceYen, 1400);
  assert.equal(upgraded.billing.usesPreviousPricing, false);
  assert.equal(upgraded.billing.cancelAtPeriodEnd, false);
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");
  const upgradeParams = new URLSearchParams(calls[calls.length - 1]!.body);
  assert.equal(upgradeParams.get("items[0][id]"), "si_inapp_1");
  assert.equal(upgradeParams.get("discounts[0][coupon]"), null);
  assert.equal(upgradeParams.get("items[0][price]"), TEST_PRO_PRICE);
  assert.equal(upgradeParams.get("proration_behavior"), "create_prorations");
  assert.equal(upgradeParams.get("cancel_at_period_end"), "false");
  assert.equal(upgradeParams.get("metadata[plan_id]"), "pro");

  const toApex = await updateBoardSubscription(
    db,
    owner,
    { action: "change_plan", planId: "apex", boardId: owner.boardId },
    env,
    new Date(now.getTime() + 20_000),
    fakeFetch,
  );
  assert.equal(toApex.plan.id, "apex");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "apex");
  const apexParams = new URLSearchParams(calls[calls.length - 1]!.body);
  assert.equal(apexParams.get("items[0][price]"), TEST_APEX_PRICE);
  assert.equal(apexParams.get("metadata[plan_id]"), "apex");

  // 4. Customer mismatch returned by Stripe is rejected with 502 and does not corrupt DB.
  mismatchCustomer = true;
  await assert.rejects(
    updateBoardSubscription(db, owner, { action: "cancel" }, env, now, fakeFetch),
    { status: 502 },
  );
  mismatchCustomer = false;

  // 5. Portal with flow="payment_method_update" passes Stripe deep-link flow_data; invalid flow fails 400.
  await assert.rejects(
    createBoardPortal(db, owner, { flow: "invalid_flow" }, env, origin, fakeFetch),
    { status: 400 },
  );
  const pmPortal = await createBoardPortal(
    db,
    owner,
    { flow: "payment_method_update", returnTo: "plan" },
    env,
    origin,
    fakeFetch,
  );
  assert.equal(pmPortal.url, "https://billing.stripe.com/p/session/bps_pm_1");
  const pmCall = calls[calls.length - 1]!;
  const pmParams = new URLSearchParams(pmCall.body);
  assert.equal(pmParams.get("flow_data[type]"), "payment_method_update");
  assert.equal(pmParams.get("flow_data[after_completion][type]"), "redirect");
  assert.equal(
    pmParams.get("flow_data[after_completion][redirect][return_url]"),
    `${origin}/app?billing=portal#plan`,
  );

  // 6. past_due blocks plan switching (409) while still allowing cancellation.
  sqlite
    .prepare("UPDATE board_billing SET subscription_status = 'past_due' WHERE board_id = ?")
    .run(owner.boardId);
  await assert.rejects(
    updateBoardSubscription(
      db,
      owner,
      { action: "change_plan", planId: "standard" },
      env,
      now,
      fakeFetch,
    ),
    { status: 409 },
  );
  currentSub = { ...currentSub, status: "past_due" };
  const canceledPastDue = await updateBoardSubscription(
    db,
    owner,
    { action: "cancel" },
    env,
    now,
    fakeFetch,
  );
  assert.equal(canceledPastDue.billing.cancelAtPeriodEnd, true);

  // 7. A canceled subscription (customer/subscription IDs still present) must reject updates with 409.
  sqlite
    .prepare("UPDATE board_billing SET subscription_status = 'canceled' WHERE board_id = ?")
    .run(owner.boardId);
  await assert.rejects(
    updateBoardSubscription(db, owner, { action: "resume" }, env, now, fakeFetch),
    { status: 409 },
  );
  await assert.rejects(
    updateBoardSubscription(
      db,
      owner,
      { action: "change_plan", planId: "standard" },
      env,
      now,
      fakeFetch,
    ),
    { status: 409 },
  );
});

test("getBoardBillingInvoices と共通フォーマッタは請求書一覧・draft除外・URLサニタイズ・カード表示を検証する", async () => {
  const { db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const agentRes = await manage(db, owner, ["agents"], "POST", {
    name: "Invoice AI",
  });
  assert.ok("id" in agentRes);
  const aiActor = { boardId: owner.boardId, agentId: agentRes.id };
  const env = stripeEnv();
  const now = new Date("2026-06-20T00:00:00Z");

  await assert.rejects(getBoardBillingInvoices(db, aiActor, env), { status: 403 });

  // Direct mode and customer-less Stripe board return empty lists cleanly without calling Stripe.
  assert.deepEqual(
    await getBoardBillingInvoices(db, owner, { TAKA_STAGE: "dev" }),
    { mode: "direct", paymentMethod: null, invoices: [] },
  );
  assert.deepEqual(await getBoardBillingInvoices(db, owner, env), {
    mode: "stripe",
    paymentMethod: null,
    invoices: [],
  });

  // Seed customer + subscription.
  const baseSec = Math.floor(now.getTime() / 1000);
  const seedSub = {
    id: "sub_inv_1",
    customer: "cus_inv_1",
    status: "active",
    current_period_end: baseSec + 86400 * 30,
    cancel_at_period_end: false,
    metadata: { board_id: owner.boardId },
    items: { data: [{ id: "si_inv_1", price: { id: TEST_STANDARD_PRICE } }] },
  };
  const seedRaw = JSON.stringify({
    id: "evt_seed_inv_1",
    type: "customer.subscription.created",
    created: baseSec,
    data: { object: seedSub },
  });
  await processStripeWebhook(
    db,
    seedRaw,
    signWebhook(seedRaw, TEST_WEBHOOK_SECRET, baseSec),
    env,
    now,
    async () => Response.json(seedSub),
  );

  const fakeFetch: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "manual");
    const url = String(input);
    if (url.includes("/v1/invoices?customer=cus_inv_1")) {
      return Response.json({
        data: [
          {
            id: "in_draft_ignored",
            status: "draft",
            created: baseSec,
            currency: "jpy",
            total: 350,
          },
          {
            id: "in_paid_1",
            number: "TAKA-2026-0001",
            status: "paid",
            created: baseSec,
            currency: "jpy",
            amount_due: 350,
            amount_paid: 350,
            subtotal: 350,
            total: 350,
            total_taxes: [{ amount: 32 }],
            period_start: baseSec,
            period_end: baseSec + 86400 * 30,
            hosted_invoice_url: "https://invoice.stripe.com/i/acct_test/test_1",
            invoice_pdf: "https://pay.stripe.com/invoice/acct_test/pdf",
            lines: {
              data: [
                {
                  description: "1 × TAKA Standard（月額）",
                  amount: 350,
                  currency: "jpy",
                  period: { start: baseSec, end: baseSec + 86400 * 30 },
                },
              ],
            },
          },
          {
            id: "in_unsafe_url",
            number: "TAKA-2026-0002",
            status: "open",
            created: baseSec - 3600,
            currency: "jpy",
            amount_due: 500,
            amount_paid: 0,
            subtotal: 500,
            total: 500,
            hosted_invoice_url: "https://evil.example/phish",
            invoice_pdf: "javascript:alert(1)",
            lines: { data: [] },
          },
        ],
      });
    }
    if (url.includes("/v1/subscriptions/sub_inv_1?expand[]=default_payment_method")) {
      return Response.json({
        id: "sub_inv_1",
        default_payment_method: {
          id: "pm_1",
          card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 },
        },
      });
    }
    throw new Error(`Unexpected Stripe fetch: ${url}`);
  };

  const result = await getBoardBillingInvoices(db, owner, env, fakeFetch);
  assert.equal(result.mode, "stripe");
  assert.deepEqual(result.paymentMethod, {
    brand: "visa",
    last4: "4242",
    expMonth: 12,
    expYear: 2030,
  });
  assert.equal(result.invoices.length, 2);
  assert.equal(result.invoices[0]!.id, "in_paid_1");
  assert.equal(result.invoices[0]!.tax, 32);
  assert.equal(
    result.invoices[0]!.hostedInvoiceUrl,
    "https://invoice.stripe.com/i/acct_test/test_1",
  );
  assert.equal(
    result.invoices[0]!.invoicePdf,
    "https://pay.stripe.com/invoice/acct_test/pdf",
  );
  assert.equal(result.invoices[1]!.id, "in_unsafe_url");
  assert.equal(result.invoices[1]!.hostedInvoiceUrl, null);
  assert.equal(result.invoices[1]!.invoicePdf, null);

  // Shared formatters
  assert.equal(formatCardBrand("visa"), "Visa");
  assert.equal(formatCardBrand("jcb"), "JCB");
  assert.match(formatBillingCurrencyAmount(350, "jpy"), /350/);
  assert.equal(invoiceStatusLabel("paid"), "支払い済み");
  assert.equal(invoiceStatusLabel("open"), "未払い");
});

test("syncBoardBilling は権限・欠落 Webhook 回復・未完了 Checkout の旧プラン保全・解約反映・異常系を整合処理する", async () => {
  const { sqlite, db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  const agentRes = await manage(db, owner, ["agents"], "POST", {
    name: "sync-bot",
  });
  assert.ok("id" in agentRes);
  const aiActor = { boardId: owner.boardId, agentId: agentRes.id };
  const env = stripeEnv();
  const baseSec = 1_770_000_000;
  const now = new Date(baseSec * 1000);

  // Permission and mode guards.
  await assert.rejects(syncBoardBilling(db, aiActor, {}, env, now), { status: 403 });
  await assert.rejects(
    syncBoardBilling(db, owner, { boardId: other.boardId }, env, now),
    { status: 403 },
  );
  await assert.rejects(
    syncBoardBilling(db, owner, {}, { TAKA_STAGE: "dev" }, now),
    { status: 400 },
  );
  await assert.rejects(
    syncBoardBilling(db, owner, {}, { TAKA_STAGE: "prd" }, now),
    { status: 503 },
  );

  // Without customer row: clean no-op without calling Stripe.
  const noCust = await syncBoardBilling(db, owner, {}, env, now, async () => {
    throw new Error("should not call Stripe when customer missing");
  });
  assert.equal(noCust.synced, false);
  assert.equal(noCust.changed, false);
  assert.equal(noCust.plan.id, "free");

  // 1. Abandoned Checkout on a pre-Stripe legacy Pro board (stripeSubscriptionId=NULL, Stripe has 0 subs)
  // MUST preserve legacy plan (resolved to Standard) instead of wiping it to Free.
  sqlite
    .prepare(
      `INSERT INTO board_plan(board_id, plan_id, tier, updated_at) VALUES (?, 'pro', 'pro', ?)`,
    )
    .run(owner.boardId, baseSec * 1000 - 3600_000);
  sqlite
    .prepare(
      `INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, current_period_end, cancel_at_period_end, last_event_created, updated_at)
       VALUES (?, 'cus_sync_1', NULL, NULL, NULL, NULL, 0, 0, ?)`,
    )
    .run(owner.boardId, baseSec * 1000 - 3600_000);

  // Include a stray cross-customer subscription to verify listCustomerSubscriptions filters strictly by customerId.
  let stripeSubs: Record<string, unknown>[] = [
    {
      id: "sub_foreign_customer",
      customer: "cus_other_board",
      status: "active",
      created: baseSec,
      current_period_end: baseSec + 30 * 86400,
      cancel_at_period_end: false,
      items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
    },
  ];
  let failStripe = false;
  const fakeFetch: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "manual");
    const url = String(input);
    if (failStripe) return new Response("upstream error", { status: 503 });
    if (url.includes("/v1/subscriptions?customer=cus_sync_1")) {
      return Response.json({ data: stripeSubs });
    }
    if (url.includes("/v1/subscriptions/")) {
      return new Response("not found", { status: 404 });
    }
    throw new Error(`Unexpected Stripe fetch: ${url}`);
  };

  const resolvedConfig = resolveBillingConfig(env).config!;
  assert.deepEqual(
    await listCustomerSubscriptions(resolvedConfig, "cus_sync_1", 20, fakeFetch),
    [],
  );

  const preservedLegacy = await syncBoardBilling(
    db,
    owner,
    { boardId: owner.boardId },
    env,
    now,
    fakeFetch,
  );
  assert.equal(preservedLegacy.synced, true);
  assert.equal(preservedLegacy.changed, false);
  assert.equal(preservedLegacy.plan.id, "standard");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "standard");

  // 2. Dropped Checkout webhook: Stripe now has an older canceled sub + a newer active Pro sub.
  stripeSubs = [
    {
      id: "sub_old_canceled",
      customer: "cus_sync_1",
      status: "canceled",
      created: baseSec - 1000,
      current_period_end: baseSec - 500,
      cancel_at_period_end: false,
      items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
    },
    {
      id: "sub_new_pro",
      customer: "cus_sync_1",
      status: "active",
      created: baseSec - 10,
      current_period_end: baseSec + 30 * 86400,
      cancel_at_period_end: false,
      items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
    },
  ];
  const recovered = await syncBoardBilling(db, owner, {}, env, now, fakeFetch);
  assert.equal(recovered.synced, true);
  assert.equal(recovered.changed, true);
  assert.equal(recovered.plan.id, "pro");
  assert.equal(recovered.billing.status, "active");
  assert.equal(recovered.billing.managedByStripe, true);

  // Syncing again with identical state reports changed: false and leaves last_event_created untouched.
  const unchanged = await syncBoardBilling(db, owner, {}, env, now, fakeFetch);
  assert.equal(unchanged.synced, true);
  assert.equal(unchanged.changed, false);
  const billingRow = sqlite
    .prepare(
      `SELECT stripe_subscription_id, last_event_created FROM board_billing WHERE board_id = ?`,
    )
    .get(owner.boardId) as {
    stripe_subscription_id: string;
    last_event_created: number;
  };
  assert.equal(billingRow.stripe_subscription_id, "sub_new_pro");
  assert.equal(billingRow.last_event_created, 0);

  // 3. Dropped period-end cancellation webhook: Stripe now has only canceled subscriptions -> reverts to Free.
  stripeSubs = [
    {
      id: "sub_new_pro",
      customer: "cus_sync_1",
      status: "canceled",
      created: baseSec - 10,
      current_period_end: baseSec - 1,
      cancel_at_period_end: false,
      items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
    },
  ];
  const canceled = await syncBoardBilling(db, owner, {}, env, now, fakeFetch);
  assert.equal(canceled.changed, true);
  assert.equal(canceled.plan.id, "free");
  assert.equal(canceled.billing.status, "canceled");
  assert.equal(canceled.billing.managedByStripe, false);

  // 4. Upstream Stripe failure returns sanitized 502.
  failStripe = true;
  await assert.rejects(syncBoardBilling(db, owner, {}, env, now, fakeFetch), {
    status: 502,
  });
});

test("reconcileBillingSubscriptions は期限切れ・遅延・退会済み有効契約を優先して自動修復し、失敗を分離して巡回する", async () => {
  const { sqlite, db } = setup();
  const ownerExpired = await resolveActor(db, null, async () => "u");
  const ownerStale = await resolveActor(db, null, async () => "v");
  const ownerWithdrawn = await resolveActor(db, null, async () => "w");
  const env = stripeEnv();
  const baseSec = 1_780_000_000;
  const now = new Date(baseSec * 1000);

  // Non-stripe mode is a safe zero-work no-op.
  assert.deepEqual(
    await reconcileBillingSubscriptions(db, { TAKA_STAGE: "dev" }, { now }),
    { checked: 0, updated: 0, failed: 0, remaining: 0 },
  );

  // Unit-check selectAuthoritativeSubscription precedence.
  const picked = selectAuthoritativeSubscription(
    [
      {
        id: "sub_c",
        customer: "cus_x",
        status: "canceled",
        itemId: null,
        priceId: TEST_STANDARD_PRICE,
        couponIds: [],
        createdSec: 300,
        currentPeriodEndMs: null,
        cancelAtPeriodEnd: false,
        metadataBoardId: null,
      },
      {
        id: "sub_a_old",
        customer: "cus_x",
        status: "active",
        itemId: null,
        priceId: TEST_STANDARD_PRICE,
        couponIds: [],
        createdSec: 100,
        currentPeriodEndMs: null,
        cancelAtPeriodEnd: false,
        metadataBoardId: null,
      },
      {
        id: "sub_a_new",
        customer: "cus_x",
        status: "active",
        itemId: null,
        priceId: TEST_PRO_PRICE,
        couponIds: [],
        createdSec: 200,
        currentPeriodEndMs: null,
        cancelAtPeriodEnd: false,
        metadataBoardId: null,
      },
    ],
    "sub_a_old",
  );
  assert.equal(picked?.id, "sub_a_new");

  // Seed 3 boards:
  // (1) ownerExpired: active Standard in D1 with period ended 1h ago (urgent!) -> canceled in Stripe
  // (2) ownerWithdrawn: withdrawn user with active Standard in D1 (urgent!) -> auto-canceled on Stripe
  // (3) ownerStale: active Standard updated 8h ago (routine stale) -> unchanged on Stripe
  sqlite.exec(
    `INSERT INTO user_restriction(user_id, kind, since, reason) VALUES ('w', 'withdrawn', 100, '退会')`,
  );
  for (const [bId, custId, subId, periodEndMs, updatedAtMs] of [
    [
      ownerExpired.boardId,
      "cus_rec_expired",
      "sub_rec_expired",
      now.getTime() - 3600_000,
      now.getTime() - 600_000,
    ],
    [
      ownerWithdrawn.boardId,
      "cus_rec_withdrawn",
      "sub_rec_withdrawn",
      now.getTime() + 10 * 86400_000,
      now.getTime() - 1200_000,
    ],
    [
      ownerStale.boardId,
      "cus_rec_stale",
      "sub_rec_stale",
      now.getTime() + 20 * 86400_000,
      now.getTime() - 8 * 3600_000,
    ],
  ] as const) {
    sqlite
      .prepare(
        `INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, plan_code, updated_at) VALUES (?, 'pro', 'pro', 'pro', 'standard', ?)`,
      )
      .run(bId, updatedAtMs);
    sqlite
      .prepare(
        `INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, current_period_end, cancel_at_period_end, last_event_created, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, 0, 100, ?)`,
      )
      .run(bId, custId, subId, TEST_STANDARD_PRICE, periodEndMs, updatedAtMs);
  }

  const visitedCustomers: string[] = [];
  const deletedSubs: string[] = [];
  let failStale = true;
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "DELETE" && url.includes("/v1/subscriptions/")) {
      const subId = url.split("/v1/subscriptions/")[1]!;
      deletedSubs.push(subId);
      return Response.json({ id: subId, status: "canceled" });
    }
    if (method === "GET" && url.includes("/v1/subscriptions?customer=")) {
      const customer = new URL(url).searchParams.get("customer")!;
      visitedCustomers.push(customer);
      if (customer === "cus_rec_expired") {
        // Customer vanished / subscription canceled on Stripe -> 404 safe fallback.
        return new Response("not found", { status: 404 });
      }
      if (customer === "cus_rec_withdrawn") {
        return Response.json({
          data: [
            {
              id: "sub_rec_withdrawn",
              customer,
              status: "active",
              created: baseSec - 1000,
              current_period_end: Math.floor((now.getTime() + 10 * 86400_000) / 1000),
              cancel_at_period_end: false,
              items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
            },
          ],
        });
      }
      if (customer === "cus_rec_stale") {
        if (failStale) return new Response("rate limit", { status: 429 });
        return Response.json({
          data: [
            {
              id: "sub_rec_stale",
              customer,
              status: "active",
              created: baseSec - 2000,
              current_period_end: Math.floor((now.getTime() + 20 * 86400_000) / 1000),
              cancel_at_period_end: false,
              items: { data: [{ price: { id: TEST_STANDARD_PRICE } }] },
            },
          ],
        });
      }
    }
    if (method === "GET" && url.includes("/v1/subscriptions/sub_rec_expired")) {
      return new Response("not found", { status: 404 });
    }
    throw new Error(`Unexpected Stripe fetch: ${method} ${url}`);
  };

  // Run 1: Urgent boards run BEFORE routine stale board; stale board fails (429) without blocking the first two.
  const firstRun = await reconcileBillingSubscriptions(
    db,
    env,
    { limit: 10, now },
    fakeFetch,
  );
  assert.deepEqual(firstRun, {
    checked: 2,
    updated: 2,
    failed: 1,
    remaining: 1,
  });
  assert.equal(visitedCustomers[2], "cus_rec_stale");
  assert.deepEqual(deletedSubs, ["sub_rec_withdrawn"]);
  assert.equal((await getBoardPlan(db, ownerExpired.boardId)).id, "free");
  assert.equal(
    (await getBoardBillingSummary(db, ownerExpired.boardId, env)).status,
    "canceled",
  );
  assert.equal((await getBoardPlan(db, ownerWithdrawn.boardId)).id, "free");
  assert.equal(
    (await getBoardBillingSummary(db, ownerWithdrawn.boardId, env)).status,
    "canceled",
  );

  // Run 2 (1 minute later, Stripe healthy): only previously failed stale board is retried.
  failStale = false;
  visitedCustomers.length = 0;
  const secondRun = await reconcileBillingSubscriptions(
    db,
    env,
    { limit: 10, now: new Date(now.getTime() + 60_000) },
    fakeFetch,
  );
  assert.deepEqual(secondRun, {
    checked: 1,
    updated: 0,
    failed: 0,
    remaining: 0,
  });
  assert.deepEqual(visitedCustomers, ["cus_rec_stale"]);

  // Run 3 (2 minutes later): all boards are fresh -> 0 Stripe API calls.
  visitedCustomers.length = 0;
  const thirdRun = await reconcileBillingSubscriptions(
    db,
    env,
    { limit: 10, now: new Date(now.getTime() + 120_000) },
    fakeFetch,
  );
  assert.deepEqual(thirdRun, {
    checked: 0,
    updated: 0,
    failed: 0,
    remaining: 0,
  });
  assert.deepEqual(visitedCustomers, []);
});

test("新規契約は30%OFF、旧契約はプラン変更・解約予約取消後も50%OFFを継続し、解約後の再申込には通常料金を適用する", async () => {
  const LEGACY_STANDARD = "price_legacy_standard_300";
  const LEGACY_PRO = "price_legacy_pro_500";
  const LEGACY_APEX = "price_legacy_apex_1000";
  const LEGACY_RELEASE_COUPON = "coupon_release_half_off_v1";
  const RELEASE_COUPON = "coupon_release_30";
  const PREVIOUS_COUPON = "coupon_release_half_off_all";
  const PREVIOUS_STANDARD = "price_previous_standard_600";
  const PREVIOUS_PRO = "price_previous_pro_1000";
  const PREVIOUS_APEX = "price_previous_apex_2000";
  const previous = {
    STRIPE_PREVIOUS_PRICE_STANDARD_MONTHLY: PREVIOUS_STANDARD,
    STRIPE_PREVIOUS_PRICE_PRO_MONTHLY: PREVIOUS_PRO,
    STRIPE_PREVIOUS_PRICE_APEX_MONTHLY: PREVIOUS_APEX,
    STRIPE_PREVIOUS_RELEASE_COUPON_ID: PREVIOUS_COUPON,
  };

  for (const overrides of [
    { STRIPE_INTRO_COUPON_ID: "" },
    { STRIPE_PREVIOUS_PRICE_PRO_MONTHLY: "" },
    { STRIPE_PREVIOUS_RELEASE_COUPON_ID: "" },
    { STRIPE_PREVIOUS_PRICE_STANDARD_MONTHLY: TEST_STANDARD_PRICE },
    { STRIPE_PREVIOUS_RELEASE_COUPON_ID: RELEASE_COUPON },
  ]) {
    assert.equal(resolveBillingConfig(stripeEnv({
      ...previous, STRIPE_INTRO_COUPON_ID: RELEASE_COUPON, ...overrides,
    })).mode, "unavailable");
  }

  // 1. Config parsing: active regular prices, legacy prices, legacy release coupon, and all-plans release coupon.
  const resolved = resolveBillingConfig(
    stripeEnv({
      ...previous,
      STRIPE_LEGACY_PRICE_STANDARD_MONTHLY: `${LEGACY_STANDARD}, ${TEST_STANDARD_PRICE}, ${LEGACY_STANDARD}`,
      STRIPE_LEGACY_PRICE_PRO_MONTHLY: LEGACY_PRO,
      STRIPE_LEGACY_PRICE_APEX_MONTHLY: LEGACY_APEX,
      STRIPE_INTRO_COUPON_ID: RELEASE_COUPON,
      STRIPE_LEGACY_RELEASE_COUPON_ID: `${LEGACY_RELEASE_COUPON}, ${RELEASE_COUPON}, ${LEGACY_RELEASE_COUPON}`,
    }),
  );
  assert.equal(resolved.mode, "stripe");
  assert.equal(resolved.config.releaseCouponId, RELEASE_COUPON);
  assert.deepEqual(resolved.config.legacyReleaseCouponIds, [LEGACY_RELEASE_COUPON]);
  assert.deepEqual(resolved.config.legacyStandardMonthlyPriceIds, [PREVIOUS_STANDARD, LEGACY_STANDARD]);
  assert.deepEqual(resolved.config.legacyProMonthlyPriceIds, [PREVIOUS_PRO, LEGACY_PRO]);
  assert.deepEqual(resolved.config.legacyApexMonthlyPriceIds, [PREVIOUS_APEX, LEGACY_APEX]);
  assert.equal(planIdForPriceId(resolved.config, TEST_STANDARD_PRICE), "standard");
  assert.equal(planIdForPriceId(resolved.config, TEST_PRO_PRICE), "pro");
  assert.equal(planIdForPriceId(resolved.config, TEST_APEX_PRICE), "apex");
  assert.equal(planIdForPriceId(resolved.config, LEGACY_STANDARD), "standard");
  assert.equal(planIdForPriceId(resolved.config, LEGACY_PRO), "pro");
  assert.equal(planIdForPriceId(resolved.config, LEGACY_APEX), "apex");
  assert.equal(isLegacyPriceId(resolved.config, TEST_STANDARD_PRICE), false);
  assert.equal(isLegacyPriceId(resolved.config, TEST_APEX_PRICE), false);
  assert.equal(isLegacyPriceId(resolved.config, LEGACY_STANDARD), true);
  assert.equal(isLegacyPriceId(resolved.config, LEGACY_PRO), true);
  assert.equal(isLegacyPriceId(resolved.config, LEGACY_APEX), true);
  assert.equal(isLegacyPriceId(resolved.config, "price_unknown"), false);
  assert.equal(isLegacyReleaseCouponId(resolved.config, LEGACY_RELEASE_COUPON), true);
  assert.equal(isLegacyReleaseCouponId(resolved.config, RELEASE_COUPON), false);
  assert.equal(isLegacyReleaseCouponId(resolved.config, "coupon_other"), false);
  assert.equal(
    effectivePlanForSubscription(resolved.config, "active", LEGACY_STANDARD, "free"),
    "standard",
  );
  assert.equal(
    effectivePlanForSubscription(resolved.config, "active", LEGACY_PRO, "free"),
    "pro",
  );
  assert.equal(
    effectivePlanForSubscription(resolved.config, "active", LEGACY_APEX, "free"),
    "apex",
  );
  // Partial config with only STRIPE_INTRO_COUPON_ID or STRIPE_LEGACY_RELEASE_COUPON_ID must fail closed.
  assert.equal(
    resolveBillingConfig({ TAKA_STAGE: "dev", STRIPE_INTRO_COUPON_ID: RELEASE_COUPON }).mode,
    "unavailable",
  );
  assert.equal(
    resolveBillingConfig({
      TAKA_STAGE: "dev",
      STRIPE_LEGACY_RELEASE_COUPON_ID: LEGACY_RELEASE_COUPON,
    }).mode,
    "unavailable",
  );

  const { db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const env = stripeEnv({
    ...previous,
    STRIPE_LEGACY_PRICE_STANDARD_MONTHLY: LEGACY_STANDARD,
    STRIPE_LEGACY_PRICE_PRO_MONTHLY: LEGACY_PRO,
    STRIPE_LEGACY_PRICE_APEX_MONTHLY: LEGACY_APEX,
    STRIPE_INTRO_COUPON_ID: RELEASE_COUPON,
    STRIPE_LEGACY_RELEASE_COUPON_ID: LEGACY_RELEASE_COUPON,
  });

  // 2. New Checkout sessions always use the current regular Price and 30% offer.
  for (const [planId, expectedPriceId] of [
    ["standard", TEST_STANDARD_PRICE], ["pro", TEST_PRO_PRICE], ["apex", TEST_APEX_PRICE],
  ] as const) {
    let checkoutParams: URLSearchParams | null = null;
    const checkoutRes = await createBoardCheckout(
      db,
      owner,
      { email: "owner@example.test", name: "Owner" },
      { planId, boardId: owner.boardId },
      env,
      "https://taka.example",
      new Date("2026-12-25T00:00:00Z"),
      async (input, init) => {
        const url = String(input);
        if (new URL(url).pathname === "/v1/subscriptions") return Response.json({ data: [] });
        if (url.endsWith("/v1/customers")) {
          return Response.json({ id: "cus_rel_1" });
        }
        if (url.endsWith("/v1/checkout/sessions")) {
          checkoutParams = new URLSearchParams(String(init?.body ?? ""));
          return Response.json({
            id: "cs_rel_1",
            url: "https://checkout.stripe.com/c/pay/cs_rel_1",
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
    );
    assert.equal(checkoutRes.url, "https://checkout.stripe.com/c/pay/cs_rel_1");
    assert.equal(checkoutParams!.get("line_items[0][price]"), expectedPriceId);
    assert.equal(checkoutParams!.get("discounts[0][coupon]"), RELEASE_COUPON);
    assert.equal(checkoutParams!.get("subscription_data[metadata][taka_offer]"), "intro");
    const message = checkoutParams!.get("custom_text[submit][message]")!;
    assert.match(message, /初回6か月.*7か月目から通常料金/);
    assert.ok(message.endsWith(STRIPE_CHECKOUT_REFUND_NOTICE));
  }

  // 3. Legacy-price Standard subscription is recognized by sync without downgrading to Free.
  const nowSec = Math.floor(Date.now() / 1000);
  let liveSub: Record<string, unknown> = {
    id: "sub_legacy_1",
    customer: "cus_rel_1",
    status: "active",
    created: nowSec - 1000,
    current_period_end: nowSec + 86400 * 30,
    cancel_at_period_end: true,
    items: { data: [{ id: "si_legacy_1", price: { id: LEGACY_STANDARD } }] },
    discounts: [],
  };
  const updateRequests: URLSearchParams[] = [];
  const stripeMock: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.includes("/v1/subscriptions?customer=cus_rel_1")) {
      return Response.json({ data: [liveSub] });
    }
    if (method === "GET" && url.endsWith("/v1/subscriptions/sub_legacy_1?expand[]=discounts")) {
      return Response.json(liveSub);
    }
    if (method === "POST" && url.endsWith("/v1/subscriptions/sub_legacy_1")) {
      const params = new URLSearchParams(String(init?.body ?? ""));
      updateRequests.push(params);
      if (params.has("cancel_at_period_end")) {
        liveSub = {
          ...liveSub,
          cancel_at_period_end: params.get("cancel_at_period_end") === "true",
        };
      }
      if (params.get("items[0][price]")) {
        liveSub = {
          ...liveSub,
          items: {
            data: [{ id: "si_legacy_1", price: { id: params.get("items[0][price]") } }],
          },
        };
      }
      if (params.get("discounts[0][coupon]")) {
        liveSub = {
          ...liveSub,
          discounts: [{ coupon: { id: params.get("discounts[0][coupon]") } }],
        };
      }
      return Response.json(liveSub);
    }
    if (method === "GET" && url.includes("/v1/invoices?customer=cus_rel_1")) {
      return Response.json({
        data: [
          {
            id: "in_rel_1",
            number: "TAKA-REL-0001",
            status: "paid",
            created: nowSec,
            currency: "jpy",
            amount_due: 300,
            amount_paid: 300,
            subtotal: 600,
            total: 300,
            total_discount_amounts: [{ amount: 300 }],
            lines: {
              data: [
                {
                  description: "1 × TAKA Standard（月額・通常価格）",
                  amount: 600,
                  currency: "jpy",
                  period: { start: nowSec, end: nowSec + 86400 * 30 },
                },
              ],
            },
          },
        ],
      });
    }
    if (method === "GET" && url.includes("default_payment_method")) {
      return Response.json({ default_payment_method: null });
    }
    if (method === "GET" && url.includes("/v1/customers/cus_rel_1")) {
      return Response.json({ invoice_settings: { default_payment_method: null } });
    }
    if (method === "GET" && url.includes("/v1/payment_methods")) {
      return Response.json({ data: [] });
    }
    throw new Error(`Unexpected Stripe fetch: ${method} ${url}`);
  };

  const synced = await syncBoardBilling(db, owner, { boardId: owner.boardId }, env, new Date(), stripeMock);
  assert.equal(synced.plan.id, "standard");
  assert.equal(synced.billing.cancelAtPeriodEnd, true);
  assert.equal(synced.billing.usesPreviousPricing, true);
  assert.equal(synced.plan.monthlyPriceYen, 300);
  assert.deepEqual(synced.plans.map(p => p.monthlyPriceYen), [0, 300, 500, 1000]);
  assert.deepEqual(synced.plans.map(p => p.regularMonthlyPriceYen), [0, 600, 1000, 2000]);

  // 4. Same-plan change_plan on a cancel-scheduled legacy Standard subscription only clears cancel_at_period_end (keeps legacy price).
  const resumedSamePlan = await updateBoardSubscription(
    db,
    owner,
    { action: "change_plan", planId: "standard", boardId: owner.boardId },
    env,
    new Date(),
    stripeMock,
  );
  assert.equal(resumedSamePlan.plan.id, "standard");
  assert.equal(resumedSamePlan.billing.cancelAtPeriodEnd, false);
  assert.equal(updateRequests.length, 1);
  assert.equal(updateRequests[0].get("cancel_at_period_end"), "false");
  assert.equal(updateRequests[0].get("items[0][price]"), null);

  // Stripe may have changed since the last webhook. Never guess a price or
  // overwrite a discount when its coupon could not be identified.
  const activeStandard = liveSub;
  for (const changes of [
    { status: "past_due" },
    { status: "canceled" },
    { items: { data: [{ id: "si_legacy_1", price: "unknown" }] } },
    { discounts: ["di_unexpanded"] },
    { discounts: [{ source: {} }] },
  ]) {
    liveSub = { ...activeStandard, ...changes };
    await assert.rejects(updateBoardSubscription(
      db, owner, { action: "change_plan", planId: "pro" }, env, new Date(), stripeMock,
    ), { status: 409 });
  }
  assert.equal(updateRequests.length, 1);
  liveSub = activeStandard;

  // 5. Switching legacy Standard (with existing custom coupon) to Pro must NOT overwrite existing coupon.
  liveSub = {
    ...liveSub,
    discounts: [{ coupon: { id: "coupon_custom_existing" } }],
  };
  await updateBoardSubscription(
    db,
    owner,
    { action: "change_plan", planId: "pro", boardId: owner.boardId },
    env,
    new Date(),
    stripeMock,
  );
  assert.equal(updateRequests.length, 2);
  assert.equal(updateRequests[1].get("items[0][price]"), PREVIOUS_PRO);
  assert.equal(updateRequests[1].get("discounts[0][coupon]"), null);

  // 5b. Switching regular Pro carrying ONLY the legacy Standard/Pro release coupon to Apex
  // upgrades discounts[0][coupon] to the all-plans release coupon so 50% OFF stays active on Apex.
  liveSub = {
    ...liveSub,
    items: { data: [{ id: "si_legacy_1", price: { id: PREVIOUS_PRO } }] },
    discounts: [{ source: { coupon: LEGACY_RELEASE_COUPON } }],
  };
  const upgradedToApex = await updateBoardSubscription(
    db,
    owner,
    { action: "change_plan", planId: "apex", boardId: owner.boardId },
    env,
    new Date(),
    stripeMock,
  );
  assert.equal(upgradedToApex.plan.id, "apex");
  assert.equal(upgradedToApex.plan.monthlyPriceYen, 1000);
  assert.equal(upgradedToApex.plan.discount?.percentOff, 50);
  assert.equal(updateRequests.length, 3);
  assert.equal(updateRequests[2].get("items[0][price]"), PREVIOUS_APEX);
  assert.equal(updateRequests[2].get("discounts[0][coupon]"), PREVIOUS_COUPON);

  // 5c. Switching when BOTH legacy release coupon and a custom coupon exist must NOT overwrite coupons.
  liveSub = {
    ...liveSub,
    items: { data: [{ id: "si_legacy_1", price: { id: PREVIOUS_PRO } }] },
    discounts: [
      { coupon: { id: LEGACY_RELEASE_COUPON } },
      { coupon: { id: "coupon_custom_stack" } },
    ],
  };
  await updateBoardSubscription(
    db,
    owner,
    { action: "change_plan", planId: "apex", boardId: owner.boardId },
    env,
    new Date(),
    stripeMock,
  );
  assert.equal(updateRequests.length, 4);
  assert.equal(updateRequests[3].get("items[0][price]"), PREVIOUS_APEX);
  assert.equal(updateRequests[3].get("discounts[0][coupon]"), null);

  // 6. Switching legacy Standard (no coupon) to Pro migrates to regular Pro Price AND attaches release 50% OFF coupon.
  liveSub = {
    ...liveSub,
    items: { data: [{ id: "si_legacy_1", price: { id: LEGACY_STANDARD } }] },
    discounts: [],
  };
  const migrated = await updateBoardSubscription(
    db,
    owner,
    { action: "change_plan", planId: "pro", boardId: owner.boardId },
    env,
    new Date(),
    stripeMock,
  );
  assert.equal(migrated.plan.id, "pro");
  assert.equal(migrated.plan.monthlyPriceYen, 500);
  assert.equal(updateRequests.length, 5);
  assert.equal(updateRequests[4].get("items[0][price]"), PREVIOUS_PRO);
  assert.equal(updateRequests[4].get("discounts[0][coupon]"), PREVIOUS_COUPON);

  // 7. Subsequent regular Pro -> regular Standard switch preserves subscription-level forever coupon without re-sending discounts.
  await updateBoardSubscription(
    db,
    owner,
    { action: "change_plan", planId: "standard", boardId: owner.boardId },
    env,
    new Date(),
    stripeMock,
  );
  assert.equal(updateRequests.length, 6);
  assert.equal(updateRequests[5].get("items[0][price]"), PREVIOUS_STANDARD);
  assert.equal(updateRequests[5].get("discounts[0][coupon]"), null);

  // 8. Invoice parsing extracts total_discount_amounts into discountAmount.
  const invoiceRes = await getBoardBillingInvoices(db, owner, env, stripeMock);
  assert.equal(invoiceRes.invoices.length, 1);
  assert.equal(invoiceRes.invoices[0].subtotal, 600);
  assert.equal(invoiceRes.invoices[0].discountAmount, 300);
  assert.equal(invoiceRes.invoices[0].total, 300);

  // 9. A cancellation ends the old offer even if Stripe still returns the old Price.
  liveSub = { ...liveSub, status: "canceled" };
  const canceled = await syncBoardBilling(db, owner, {}, env, new Date(), stripeMock);
  assert.equal(canceled.plan.id, "free");
  assert.equal(canceled.billing.usesPreviousPricing, false);
  assert.equal(canceled.billing.offer, "regular");
  assert.deepEqual(canceled.plans.map(p => p.monthlyPriceYen), [0, 500, 2000, 6000]);
  let params: URLSearchParams | null = null;
  await createBoardCheckout(
    db, owner, { email: "owner@example.test", name: "Owner" }, { planId: "pro" },
    env, "https://taka.example", new Date(), async (input, init) => {
      if (new URL(String(input)).pathname === "/v1/subscriptions") return Response.json({ data: [liveSub] });
      assert.ok(String(input).endsWith("/v1/checkout/sessions"));
      params = new URLSearchParams(String(init?.body));
      return Response.json({ id: "cs_new", url: "https://checkout.stripe.com/c/pay/cs_new" });
    },
  );
  assert.equal(params!.get("line_items[0][price]"), TEST_PRO_PRICE);
  assert.equal(params!.get("discounts[0][coupon]"), null);
  assert.equal(params!.get("subscription_data[metadata][taka_offer]"), "regular");
  assert.match(params!.get("custom_text[submit][message]")!, /通常料金¥2,000／月/);
});

test("Webhook 未着でも有料契約の二重申込や初回割引の取り直しを拒み、同期で回復する", async (t) => {
  const { sqlite, db } = setup();
  t.after(() => sqlite.close());
  const owner = await resolveActor(db, null, async () => "u");
  const env = stripeEnv();
  sqlite.prepare(`INSERT INTO board_billing(board_id,stripe_customer_id,updated_at)
    VALUES (?, 'cus_delay', 1)`).run(owner.boardId);
  const prior = {
    id: "sub_delay", customer: "cus_delay", status: "canceled", created: 1,
    items: { data: [{ price: TEST_STANDARD_PRICE }] },
  };
  const attempt = { ...prior, id: "sub_attempt", status: "incomplete", created: 2 };
  const requests: URLSearchParams[] = [];
  const stripe: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname === "/v1/subscriptions") return Response.json({ data: [attempt, prior] });
    requests.push(new URLSearchParams(String(init?.body)));
    return Response.json({ url: "https://checkout.stripe.com/c/pay/cs_new" });
  };
  const checkout = () => createBoardCheckout(db, owner, { email: "owner@example.test", name: "Owner" },
    { planId: "standard" }, env, "https://taka.example", new Date(), stripe);
  const paths: string[] = [];
  await assert.rejects(createBoardCheckout(db, owner, { email: "owner@example.test", name: "Owner" },
    { planId: "standard" }, env, "https://taka.example", new Date(), async (input) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      return path === "/v1/subscriptions"
        ? Response.json({})
        : Response.json({ url: "https://checkout.stripe.com/c/pay/cs_unexpected" });
    }), { status: 502 });
  assert.deepEqual(paths, ["/v1/subscriptions"]);
  await assert.rejects(checkout(), { status: 409 });
  assert.equal((await syncBoardBilling(db, owner, {}, env, new Date(), stripe)).billing.offer, "regular");
  prior.status = "active";
  await assert.rejects(checkout(), { status: 409 });
  assert.equal(requests.length, 0);
  prior.status = "canceled";
  await checkout();
  assert.equal(requests[0].has("discounts[0][coupon]"), false);
});

test("初回の6か月はStripeの終了日を使用し、変更・更新・再同期でも延長しない", async (t) => {
  const { sqlite, db } = setup();
  t.after(() => sqlite.close());
  const owner = await resolveActor(db, null, async () => "u");
  const env = stripeEnv();
  const now = new Date("2027-01-31T12:00:00Z");
  const end = Date.parse("2027-07-31T12:00:00Z");
  const sub = {
    id: "sub_intro", customer: "cus_intro", status: "active",
    created: now.getTime() / 1000, current_period_end: Date.parse("2027-02-28T12:00:00Z") / 1000,
    metadata: { board_id: owner.boardId, taka_offer: "intro" },
    items: { data: [{ id: "si_intro", price: TEST_STANDARD_PRICE }] },
    cancel_at_period_end: false,
    discounts: [
      { source: { coupon: env.STRIPE_INTRO_COUPON_ID }, end: end / 1000 },
      { source: { coupon: "custom" }, end: end / 1000 + 3000 },
    ],
  };
  let listExpansion: string | null = null;
  const stripe: typeof fetch = async (req, init) => {
    const url = new URL(String(req));
    if (url.pathname === "/v1/subscriptions") {
      listExpansion = url.searchParams.get("expand[]");
      return Response.json({ data: [sub] });
    }
    assert.equal(url.pathname, "/v1/subscriptions/sub_intro");
    if (init?.method === "GET") {
      assert.equal(url.searchParams.get("expand[]"), "discounts");
    } else {
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.has("discounts[0][coupon]"), false);
      sub.cancel_at_period_end = body.get("cancel_at_period_end") === "true";
      sub.items.data[0].price = body.get("items[0][price]") ?? sub.items.data[0].price;
    }
    return Response.json(sub);
  };
  const deliver = async () => {
    const raw = JSON.stringify({ id: "evt_intro", type: "customer.subscription.created", created: now.getTime() / 1000, data: { object: sub } });
    return processStripeWebhook(db, raw, signWebhook(raw, TEST_WEBHOOK_SECRET, now.getTime() / 1000), env, now, stripe);
  };
  assert.equal((await getBoardBillingSummary(db, owner.boardId, env)).offer, "eligible");
  await deliver();
  assert.equal((await deliver()).duplicate, true);
  const initial = await getBoardPlanAndBilling(db, owner.boardId, env, now);
  assert.equal(initial.billing.offer, "intro");
  assert.equal(initial.billing.introEndsAt, new Date(end).toISOString());
  assert.equal(initial.plan.monthlyPriceYen, 350);
  const updated = await updateBoardSubscription(db, owner, { action: "change_plan", planId: "pro" }, env, now, stripe);
  assert.equal(updated.plan.monthlyPriceYen, 1400);
  await updateBoardSubscription(db, owner, { action: "cancel" }, env, now, stripe);
  const resumed = await updateBoardSubscription(db, owner, { action: "resume" }, env, now, stripe);
  assert.equal(resumed.billing.introEndsAt, initial.billing.introEndsAt);
  sqlite.prepare("UPDATE board_billing SET intro_ends_at = NULL WHERE board_id = ?").run(owner.boardId);
  const synced = await syncBoardBilling(db, owner, {}, env, new Date(end - 1), stripe);
  assert.equal(listExpansion, "data.discounts");
  assert.equal(synced.billing.introEndsAt, initial.billing.introEndsAt);
  assert.equal(synced.plan.monthlyPriceYen, 1400);
  const regular = await getBoardPlanAndBilling(db, owner.boardId, env, new Date(end));
  assert.equal(regular.billing.offer, "regular");
  assert.equal(regular.plan.monthlyPriceYen, 2000);
  assert.equal(regular.plan.discount, null);
  assert.deepEqual(regular.plans.map(p => p.monthlyPriceYen), [0, 500, 2000, 6000]);
  sub.discounts = [];
  assert.equal((await syncBoardBilling(db, owner, {}, env, new Date(end + 1), stripe)).billing.offer, "regular");
  sub.status = "canceled";
  assert.equal((await syncBoardBilling(db, owner, {}, env, new Date(end + 2), stripe)).billing.offer, "regular");
  sub.status = "incomplete";
  sub.id = "sub_unpaid";
  sub.metadata.taka_offer = "regular";
  assert.equal((await syncBoardBilling(db, owner, {}, env, new Date(end + 3), stripe)).billing.offer, "regular");
});

test("従来の30%継続割引は期限を設けず、初回の未決済は割引を消費しない", async (t) => {
  const { sqlite, db } = setup();
  t.after(() => sqlite.close());
  const owner = await resolveActor(db, null, async () => "u");
  const env = stripeEnv();
  sqlite.prepare(`INSERT INTO board_billing(board_id,stripe_customer_id,stripe_subscription_id,stripe_price_id,subscription_status,updated_at)
    VALUES (?, 'cus_v3', 'sub_v3', ?, 'incomplete_expired', 1)`).run(owner.boardId, TEST_STANDARD_PRICE);
  assert.equal((await getBoardBillingSummary(db, owner.boardId, env)).offer, "eligible");
  sqlite.exec("UPDATE board_billing SET subscription_status='active'");
  assert.equal((await getBoardBillingSummary(db, owner.boardId, env)).offer, "continuing");
  const later = await syncBoardBilling(db, owner, {}, env, new Date("2030-12-01"), async () =>
    Response.json({ data: [{
      id: "sub_v3", customer: "cus_v3", status: "active", created: 1,
      items: { data: [{ price: TEST_STANDARD_PRICE }] }, discounts: [{ coupon: "old_forever", end: null }],
    }] }));
  assert.equal(later.billing.offer, "continuing");
  assert.equal(later.billing.introEndsAt, null);
  assert.equal(later.plan.monthlyPriceYen, 350);
});

test("割引終了30日前に所有者だけに案内し、失敗後の再試行・並行実行・解約予約を扱う", async (t) => {
  const { sqlite, db } = setup();
  t.after(() => sqlite.close());
  const owner = await resolveActor(db, null, async () => "u");
  const env = stripeEnv();
  const end = Date.parse("2027-07-01T15:00:00Z");
  const due = end - 30 * 86_400_000;
  sqlite.exec("ALTER TABLE user ADD COLUMN emailVerified INTEGER DEFAULT 1");
  sqlite.prepare(`INSERT INTO board_billing(board_id,stripe_customer_id,stripe_subscription_id,stripe_price_id,subscription_status,paid_offer,intro_ends_at,updated_at)
    VALUES (?, 'cus_notice', 'sub_notice', ?, 'active','intro',?,1)`).run(owner.boardId, TEST_PRO_PRICE, end);
  const sent: { to: string; text: string }[] = [];
  const send = (at: number, fail = false) => deliverIntroNotices(db, env, {
    now: new Date(at), origin: "https://example.test", authSchema: "local",
    send: async (mail) => {
      if (fail) throw new Error("temporary");
      sent.push(mail);
    },
  });
  await send(due - 1);
  await send(end);
  sqlite.exec("UPDATE board_billing SET cancel_at_period_end=1");
  await send(due);
  sqlite.exec("UPDATE board_billing SET cancel_at_period_end=0, paid_offer='continuing'");
  await send(due);
  sqlite.exec("UPDATE board_billing SET paid_offer='intro',subscription_status='canceled'");
  await send(due);
  sqlite.exec("UPDATE board_billing SET subscription_status='active'; UPDATE user SET emailVerified=0");
  await send(due);
  sqlite.exec("UPDATE user SET emailVerified=1; INSERT INTO user_restriction(user_id,kind,reason,since) VALUES ('u','withdrawn',NULL,1)");
  await send(due);
  sqlite.exec("DELETE FROM user_restriction");
  assert.equal(sent.length, 0);
  assert.equal((await send(due, true)).retry, 1);
  await send(due + 1);
  assert.equal(sent.length, 0);
  const retry = due + 3_600_000;
  await Promise.all([send(retry), send(retry)]);
  await send(end - 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "owner@example.test");
  assert.match(sent[0].text, /2027年7月2日/);
  assert.match(sent[0].text, /Pro.*\n.*¥2,000／月/);
  assert.match(sent[0].text, /https:\/\/example.test\/app#plan/);
});
