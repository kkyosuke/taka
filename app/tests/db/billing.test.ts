import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import {
  effectivePlanForSubscription,
  isActiveStripeSubscription,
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
  processStripeWebhook,
  updateBoardSubscription,
} from "../../src/server/billing/service.ts";
import {
  createStripeCustomer,
  StripeApiError,
  verifyStripeWebhookSignature,
} from "../../src/server/billing/stripe-client.ts";
import {
  formatBillingCurrencyAmount,
  formatCardBrand,
  invoiceStatusLabel,
} from "../../src/shared/billing.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { getBoardPlan } from "../../src/server/plans/service.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";

// Construct synthetic Stripe keys dynamically so static secret scanners never false-positive.
const TEST_SECRET_KEY = ["sk", "test", "0".repeat(24)].join("_");
const TEST_WEBHOOK_SECRET = ["whsec", "test", "1".repeat(24)].join("_");
const TEST_PRO_PRICE = "price_pro_monthly_test";
const TEST_PREMIUM_PRICE = "price_premium_monthly_test";
const TEST_PORTAL_CONFIG = "bpc_test_123";

function stripeEnv(overrides: Partial<BillingEnv> = {}): BillingEnv {
  return {
    TAKA_STAGE: "dev",
    STRIPE_SECRET_KEY: TEST_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    STRIPE_PRICE_PRO_MONTHLY: TEST_PRO_PRICE,
    STRIPE_PRICE_PREMIUM_MONTHLY: TEST_PREMIUM_PRICE,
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
  assert.equal(priceIdForPlan(full.config!, "pro"), TEST_PRO_PRICE);
  assert.equal(priceIdForPlan(full.config!, "premium"), TEST_PREMIUM_PRICE);
  assert.equal(planIdForPriceId(full.config!, TEST_PRO_PRICE), "pro");
  assert.equal(planIdForPriceId(full.config!, TEST_PREMIUM_PRICE), "premium");
  assert.equal(planIdForPriceId(full.config!, "price_unknown"), null);
  assert.equal(planIdForPriceId(full.config!, null), null);

  // Partial configuration fails closed even on dev/local.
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
    effectivePlanForSubscription(full.config!, "active", TEST_PRO_PRICE, "free"),
    "pro",
  );
  assert.equal(
    effectivePlanForSubscription(
      full.config!,
      "past_due",
      TEST_PREMIUM_PRICE,
      "free",
    ),
    "premium",
  );
  assert.equal(
    effectivePlanForSubscription(full.config!, "active", "price_other", "pro"),
    "free",
  );
  assert.equal(
    effectivePlanForSubscription(
      full.config!,
      "incomplete",
      TEST_PRO_PRICE,
      "free",
    ),
    "free",
  );
  assert.equal(
    effectivePlanForSubscription(
      full.config!,
      "incomplete",
      TEST_PREMIUM_PRICE,
      "pro",
    ),
    "pro",
  );
  assert.equal(
    effectivePlanForSubscription(
      full.config!,
      "canceled",
      TEST_PREMIUM_PRICE,
      "premium",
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
    { planId: "pro", boardId: owner.boardId },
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
  assert.equal(firstCheckoutParams.get("line_items[0][price]"), TEST_PRO_PRICE);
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
    { planId: "premium", returnTo: "account" },
    env,
    origin,
    new Date("2026-06-01T00:01:00Z"),
    fakeFetch,
  );
  assert.equal(second.url, "https://checkout.stripe.com/c/pay/cs_test_1");
  assert.equal(calls.length, 3);
  const secondCheckoutParams = new URLSearchParams(calls[2]!.body);
  assert.equal(secondCheckoutParams.get("line_items[0][price]"), TEST_PREMIUM_PRICE);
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
  const portalParams = new URLSearchParams(calls[3]!.body);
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
      { planId: "pro" },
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

  let latestSubFromApi: Record<string, unknown> = {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    current_period_end: baseSec + 30 * 86400,
    cancel_at_period_end: false,
    metadata: { board_id: owner.boardId },
    items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
  };
  const canceledSubs: string[] = [];
  let retrieveCalls = 0;

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.includes("/v1/subscriptions/")) {
      retrieveCalls++;
      return Response.json(latestSubFromApi);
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

  // 1. checkout.session.completed activates Pro.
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
    planId: "pro",
  });
  assert.equal(retrieveCalls, 1);
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");
  const summaryAfterPro = await getBoardBillingSummary(db, owner.boardId, env);
  assert.equal(summaryAfterPro.mode, "stripe");
  assert.equal(summaryAfterPro.status, "active");
  assert.equal(summaryAfterPro.managedByStripe, true);
  assert.equal(summaryAfterPro.hasCustomer, true);
  assert.equal(summaryAfterPro.cancelAtPeriodEnd, false);

  // Duplicate active subscription checkout is blocked with 409.
  await assert.rejects(
    createBoardCheckout(
      db,
      owner,
      { email: "owner@example.test", name: "Owner" },
      { planId: "premium" },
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

  // 3. customer.subscription.updated upgrades Pro -> Premium and schedules cancel_at_period_end.
  const updRes = await deliver({
    id: "evt_sub_premium",
    type: "customer.subscription.updated",
    created: baseSec + 20,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "active",
        current_period_end: baseSec + 60 * 86400,
        cancel_at_period_end: true,
        items: { data: [{ price: { id: TEST_PREMIUM_PRICE } }] },
      },
    },
  });
  assert.deepEqual(updRes, {
    received: true,
    boardId: owner.boardId,
    planId: "premium",
  });
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "premium");
  const summaryAfterPremium = await getBoardBillingSummary(db, owner.boardId, env);
  assert.equal(summaryAfterPremium.cancelAtPeriodEnd, true);

  // 4. Stale out-of-order event (created < lastEventCreated) is ignored and preserves Premium.
  const staleRes = await deliver({
    id: "evt_stale_pro",
    type: "customer.subscription.updated",
    created: baseSec + 15,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "canceled",
        cancel_at_period_end: false,
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
      },
    },
  });
  assert.deepEqual(staleRes, { received: true, ignored: true });
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "premium");
  assert.equal(
    (await getBoardBillingSummary(db, owner.boardId, env)).status,
    "active",
  );

  // 5. invoice.payment_failed sets status to past_due while keeping Premium until Stripe cancels.
  latestSubFromApi = {
    id: "sub_1",
    customer: "cus_1",
    status: "past_due",
    current_period_end: baseSec + 60 * 86400,
    cancel_at_period_end: true,
    items: { data: [{ price: { id: TEST_PREMIUM_PRICE } }] },
  };
  const pastDueRes = await deliver({
    id: "evt_inv_failed",
    type: "invoice.payment_failed",
    created: baseSec + 30,
    data: { object: { subscription: "sub_1" } },
  });
  assert.equal(pastDueRes.planId, "premium");
  assert.equal(
    (await getBoardBillingSummary(db, owner.boardId, env)).status,
    "past_due",
  );

  // 6. Late canceled event for an older superseded subscription does NOT overwrite active sub_1.
  const supersededRes = await deliver({
    id: "evt_old_sub_canceled",
    type: "customer.subscription.deleted",
    created: baseSec + 35,
    data: {
      object: {
        id: "sub_0_old",
        customer: "cus_1",
        status: "canceled",
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
      },
    },
  });
  assert.deepEqual(supersededRes, { received: true, ignored: true });
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "premium");

  // 7. Unknown price ID fails closed to Free.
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

  // Restore Pro then cancel via customer.subscription.deleted -> Free.
  await deliver({
    id: "evt_restore_pro",
    type: "customer.subscription.updated",
    created: baseSec + 45,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "active",
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
      },
    },
  });
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");

  const deletedRes = await deliver({
    id: "evt_deleted",
    type: "customer.subscription.deleted",
    created: baseSec + 50,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "canceled",
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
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
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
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
    if (init?.method === "DELETE" && url.includes("/v1/subscriptions/")) {
      const subId = url.split("/v1/subscriptions/")[1]!;
      canceled.push(subId);
      if (subId === "sub_already_gone") {
        return new Response("missing", { status: 404 });
      }
      return Response.json({ id: subId, status: "canceled" });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  // Seed active Pro subscription via webhook.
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
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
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
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");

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
        items: { data: [{ price: { id: TEST_PREMIUM_PRICE } }] },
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

  // Seed an active Pro subscription via webhook.
  const baseSec = Math.floor(now.getTime() / 1000);
  const seedRaw = JSON.stringify({
    id: "evt_seed_inapp_1",
    type: "customer.subscription.created",
    created: baseSec,
    data: {
      object: {
        id: "sub_inapp_1",
        customer: "cus_inapp_1",
        status: "active",
        current_period_end: baseSec + 86400 * 30,
        cancel_at_period_end: false,
        metadata: { board_id: owner.boardId },
        items: { data: [{ id: "si_inapp_1", price: { id: TEST_PRO_PRICE } }] },
      },
    },
  });
  await processStripeWebhook(
    db,
    seedRaw,
    signWebhook(seedRaw, TEST_WEBHOOK_SECRET, baseSec),
    env,
    now,
  );

  const calls: { method: string; url: string; body: string }[] = [];
  let currentSub = {
    id: "sub_inapp_1",
    customer: "cus_inapp_1",
    status: "active",
    current_period_end: baseSec + 86400 * 30,
    cancel_at_period_end: false,
    metadata: { board_id: owner.boardId },
    items: { data: [{ id: "si_inapp_1", price: { id: TEST_PRO_PRICE } }] },
  };
  let mismatchCustomer = false;

  const fakeFetch: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "manual");
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ method, url, body });
    if (method === "GET" && url.endsWith("/v1/subscriptions/sub_inapp_1")) {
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
  assert.equal(canceled.plan.id, "pro");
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

  // 3. Pro -> Premium change_plan uses create_prorations and updates D1 immediately.
  const upgraded = await updateBoardSubscription(
    db,
    owner,
    { action: "change_plan", planId: "premium", boardId: owner.boardId },
    env,
    new Date(now.getTime() + 15_000),
    fakeFetch,
  );
  assert.equal(upgraded.plan.id, "premium");
  assert.equal(upgraded.billing.cancelAtPeriodEnd, false);
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "premium");
  const upgradeParams = new URLSearchParams(calls[calls.length - 1]!.body);
  assert.equal(upgradeParams.get("items[0][id]"), "si_inapp_1");
  assert.equal(upgradeParams.get("items[0][price]"), TEST_PREMIUM_PRICE);
  assert.equal(upgradeParams.get("proration_behavior"), "create_prorations");
  assert.equal(upgradeParams.get("cancel_at_period_end"), "false");
  assert.equal(upgradeParams.get("metadata[plan_id]"), "premium");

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
      { action: "change_plan", planId: "pro" },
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
      { action: "change_plan", planId: "pro" },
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
  const seedRaw = JSON.stringify({
    id: "evt_seed_inv_1",
    type: "customer.subscription.created",
    created: baseSec,
    data: {
      object: {
        id: "sub_inv_1",
        customer: "cus_inv_1",
        status: "active",
        current_period_end: baseSec + 86400 * 30,
        cancel_at_period_end: false,
        metadata: { board_id: owner.boardId },
        items: { data: [{ id: "si_inv_1", price: { id: TEST_PRO_PRICE } }] },
      },
    },
  });
  await processStripeWebhook(
    db,
    seedRaw,
    signWebhook(seedRaw, TEST_WEBHOOK_SECRET, baseSec),
    env,
    now,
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
            total: 300,
          },
          {
            id: "in_paid_1",
            number: "TAKA-2026-0001",
            status: "paid",
            created: baseSec,
            currency: "jpy",
            amount_due: 300,
            amount_paid: 300,
            subtotal: 300,
            total: 300,
            total_taxes: [{ amount: 27 }],
            period_start: baseSec,
            period_end: baseSec + 86400 * 30,
            hosted_invoice_url: "https://invoice.stripe.com/i/acct_test/test_1",
            invoice_pdf: "https://pay.stripe.com/invoice/acct_test/pdf",
            lines: {
              data: [
                {
                  description: "1 × TAKA Pro（月額）",
                  amount: 300,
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
  assert.equal(result.invoices[0]!.tax, 27);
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
  assert.match(formatBillingCurrencyAmount(300, "jpy"), /300/);
  assert.equal(invoiceStatusLabel("paid"), "支払い済み");
  assert.equal(invoiceStatusLabel("open"), "未払い");
});


