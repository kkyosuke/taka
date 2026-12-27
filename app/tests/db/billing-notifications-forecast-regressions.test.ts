import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { getForecast } from "../../src/server/forecast.ts";
import { deliverIntroNotices } from "../../src/server/billing/intro-notice.ts";
import * as billingService from "../../src/server/billing/service.ts";
import type { BillingEnv } from "../../src/server/billing/config.ts";
import { getBoardPlan } from "../../src/server/plans/service.ts";
import { deliverPending, type Mail } from "../../src/server/notifications/delivery.ts";
import { setChannelPreference, setPreference } from "../../src/server/notifications/preferences.ts";
import { configurePush, deliverPush } from "../../src/server/notifications/push.ts";
import { claimMemberPush, pendingMemberPush } from "../../src/server/notifications/member-push.ts";
import { saveSchedule } from "../../src/server/schedules/service.ts";
import { recordEvent, saveRequest, writeTask } from "../../src/server/tasks/service.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";

// Synthetic keys constructed dynamically so static secret scanners never false-positive.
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

function signWebhook(rawBody: string, secret: string, timestampSec: number): string {
  const sig = createHmac("sha256", secret)
    .update(`${timestampSec}.${rawBody}`, "utf8")
    .digest("hex");
  return `t=${timestampSec},v1=${sig}`;
}

function setupDb(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT, emailVerified INTEGER NOT NULL DEFAULT 1);
    INSERT INTO user VALUES
      ('u1', 'Owner', 'u1@example.test', 1),
      ('u2', 'Member', 'u2@example.test', 1),
      ('u3', 'Third', 'u3@example.test', 1),
      ('u4', 'Fourth', 'u4@example.test', 1),
      ('u5', 'Fifth', 'u5@example.test', 1),
      ('u6', 'Sixth', 'u6@example.test', 1),
      ('u7', 'Seventh', 'u7@example.test', 1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES
      ('b1','u1',0),('b2','u2',0),('b3','u3',0),('b4','u4',0),('b5','u5',0),('b6','u6',0),('b7','u7',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES ('a1','b1','AI1',0);
    INSERT INTO legal_acceptance(user_id,kind,version,accepted_at)
      SELECT u.id, l.kind, max(l.version), 1
      FROM user u CROSS JOIN legal_document l
      GROUP BY u.id, l.kind;
  `);
  return { sqlite, db: localDatabase(sqlite) };
}

test("getForecast は redirect: manual を使い、非 2xx / リダイレクト応答の body をキャンセルして null を返す", async () => {
  let receivedRedirect: RequestRedirect | undefined;
  let canceled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("redirect body"));
    },
    cancel() {
      canceled = true;
    },
  });
  const res = await getForecast(
    "130000",
    new Date("2026-12-18T15:00:00Z"),
    async (_input, init) => {
      receivedRedirect = init?.redirect;
      return new Response(body, { status: 302, headers: { location: "https://example.test/" } });
    },
    false,
  );
  assert.equal(res, null);
  assert.equal(receivedRedirect, "manual");
  assert.equal(canceled, true);
});

test("getBoardPlanAndBilling は渡された now を boardPlanOverview に引き継いで月次使用量を集計する", async (t) => {
  const { sqlite, db } = setupDb(t);
  sqlite.exec(`
    INSERT INTO board_ai_usage(board_id, month, used_count, updated_at) VALUES ('b1', '2026-08', 7, 1000);
    INSERT INTO board_live_usage(board_id, month, used_seconds, updated_at) VALUES ('b1', '2026-08', 120, 1000);
  `);
  const res = await billingService.getBoardPlanAndBilling(
    db,
    "b1",
    stripeEnv(),
    new Date("2026-08-15T00:00:00Z"),
  );
  assert.equal(res.usage.monthlyAiCallsMonth, "2026-08");
  assert.equal(res.usage.monthlyAiCalls, 7);
  assert.equal(res.usage.monthlyLiveSecondsMonth, "2026-08");
  assert.equal(res.usage.monthlyLiveSeconds, 120);
});

test("createBoardCheckout は並行競合で回復した既存顧客の有効契約・過去決済履歴を検証し二重契約や初回割引再付与を防ぐ", async (t) => {
  const { sqlite, db } = setupDb(t);
  const env = stripeEnv();
  const owner1 = { boardId: "b1", userId: "u1" };
  const owner2 = { boardId: "b2", userId: "u2" };
  const now = new Date("2026-08-01T00:00:00Z");

  // 1. 競合先がすでに有効契約を登録していた場合は 409 を返し Checkout を作らない
  let checkoutCreated = 0;
  await assert.rejects(
    billingService.createBoardCheckout(
      db,
      owner1,
      { email: "u1@example.test", name: "Owner" },
      { planId: "pro" },
      env,
      "https://taka.example.test",
      now,
      async (input, init) => {
        const url = String(input);
        if (init?.method === "POST" && url.endsWith("/v1/customers")) {
          sqlite.exec(`
            INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, paid_offer, cancel_at_period_end, last_event_created, updated_at)
            VALUES ('b1', 'cus_winner_1', 'sub_winner_1', '${TEST_PRO_PRICE}', 'active', 'intro', 0, 100, 1000)
          `);
          return Response.json({ id: "cus_loser_1" });
        }
        if (url.includes("/v1/checkout/sessions")) {
          checkoutCreated++;
          return Response.json({ url: "https://checkout.stripe.com/c/pay/cs_dup" });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
    ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  assert.equal(checkoutCreated, 0);

  // 2. 競合先が顧客を作成し Stripe 側に過去決済履歴がある場合、listCustomerSubscriptions を確認して 409 で止める
  let listedCustomer: string | null = null;
  await assert.rejects(
    billingService.createBoardCheckout(
      db,
      owner2,
      { email: "u2@example.test", name: "Member" },
      { planId: "pro" },
      env,
      "https://taka.example.test",
      now,
      async (input, init) => {
        const url = String(input);
        if (init?.method === "POST" && url.endsWith("/v1/customers")) {
          sqlite.exec(`
            INSERT INTO board_billing(board_id, stripe_customer_id, cancel_at_period_end, last_event_created, updated_at)
            VALUES ('b2', 'cus_winner_2', 0, 0, 1000)
          `);
          return Response.json({ id: "cus_loser_2" });
        }
        if (url.includes("/v1/subscriptions?customer=")) {
          listedCustomer = new URL(url).searchParams.get("customer");
          return Response.json({
            data: [
              {
                id: "sub_past_paid",
                customer: "cus_winner_2",
                status: "canceled",
                created: 1_780_000_000,
                items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
              },
            ],
          });
        }
        if (url.includes("/v1/checkout/sessions")) {
          checkoutCreated++;
          return Response.json({ url: "https://checkout.stripe.com/c/pay/cs_second_intro" });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
    ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  assert.equal(listedCustomer, "cus_winner_2");
  assert.equal(checkoutCreated, 0);
});

test("updateBoardSubscription は DB 書込直前に別契約へ切り替わっていた場合 board_plan を上書きしない", async (t) => {
  const { sqlite, db } = setupDb(t);
  const env = stripeEnv();
  const owner = { boardId: "b1", userId: "u1" };
  const now = new Date("2026-08-01T00:00:00Z");

  sqlite.exec(`
    INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, updated_at) VALUES ('b1', 'pro', 'pro', 'pro', 1000);
    INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, cancel_at_period_end, last_event_created, updated_at)
    VALUES ('b1', 'cus_u1', 'sub_old', '${TEST_PRO_PRICE}', 'active', 0, 100, 1000);
  `);

  await billingService.updateBoardSubscription(
    db,
    owner,
    { action: "cancel" },
    env,
    now,
    async (input) => {
      const url = String(input);
      if (url.includes("/v1/subscriptions/sub_old")) {
        // 並行して新契約 sub_new (apex) に切り替わった状況を再現
        sqlite.exec(`
          UPDATE board_billing SET stripe_subscription_id = 'sub_new', stripe_price_id = '${TEST_APEX_PRICE}', subscription_status = 'active', cancel_at_period_end = 0 WHERE board_id = 'b1';
          UPDATE board_plan SET plan_id = 'pro', tier = 'premium', plan_tier = 'apex' WHERE board_id = 'b1';
        `);
        return Response.json({
          id: "sub_old",
          customer: "cus_u1",
          status: "canceled",
          cancel_at_period_end: false,
          items: { data: [{ id: "si_old", price: { id: TEST_PRO_PRICE } }] },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  );

  const plan = await getBoardPlan(db, "b1");
  assert.equal(plan.id, "apex");
  const billingRow = sqlite
    .prepare("SELECT stripe_subscription_id, subscription_status FROM board_billing WHERE board_id = 'b1'")
    .get() as { stripe_subscription_id: string; subscription_status: string };
  assert.equal(billingRow.stripe_subscription_id, "sub_new");
  assert.equal(billingRow.subscription_status, "active");
});

test("processStripeWebhook は並行して新有効契約へ更新された後に届いた旧契約解約 Webhook で上書き・ダウングレードしない", async (t) => {
  const { sqlite, db } = setupDb(t);
  const env = stripeEnv();
  const baseSec = 1_780_000_000;
  const now = new Date(baseSec * 1000);

  sqlite.exec(`
    INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, updated_at) VALUES ('b1', 'pro', 'pro', 'pro', 1000);
    INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, cancel_at_period_end, last_event_created, updated_at)
    VALUES ('b1', 'cus_u1', 'sub_old', '${TEST_PRO_PRICE}', 'active', 0, ${baseSec - 100}, 1000);
  `);

  const payload = JSON.stringify({
    id: "evt_old_canceled_race",
    type: "customer.subscription.deleted",
    created: baseSec,
    data: {
      object: {
        id: "sub_old",
        customer: "cus_u1",
        status: "canceled",
        cancel_at_period_end: false,
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
      },
    },
  });
  const sig = signWebhook(payload, TEST_WEBHOOK_SECRET, baseSec);

  await billingService.processStripeWebhook(db, payload, sig, env, now, async (input) => {
    const url = String(input);
    if (url.includes("/v1/subscriptions/sub_old")) {
      // retrieveSubscription 待機中に別処理で sub_new (apex, active) が確立（last_event_created は据え置き）
      sqlite.exec(`
        UPDATE board_billing SET stripe_subscription_id = 'sub_new', stripe_price_id = '${TEST_APEX_PRICE}', subscription_status = 'active', cancel_at_period_end = 0 WHERE board_id = 'b1';
        UPDATE board_plan SET plan_id = 'pro', tier = 'premium', plan_tier = 'apex' WHERE board_id = 'b1';
      `);
      return Response.json({
        id: "sub_old",
        customer: "cus_u1",
        status: "canceled",
        cancel_at_period_end: false,
        items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const plan = await getBoardPlan(db, "b1");
  assert.equal(plan.id, "apex");
  const billingRow = sqlite
    .prepare("SELECT stripe_subscription_id, subscription_status FROM board_billing WHERE board_id = 'b1'")
    .get() as { stripe_subscription_id: string; subscription_status: string };
  assert.equal(billingRow.stripe_subscription_id, "sub_new");
  assert.equal(billingRow.subscription_status, "active");
});

test("reconcileBillingSubscriptions は直近更新の past_due/incomplete/期限超過をクールダウンし unpaid を緊急扱いせず退会済み有効契約は即処理する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const env = stripeEnv();
  const baseSec = 1_780_000_000;
  const now = new Date(baseSec * 1000);
  const twoMinAgo = now.getTime() - 2 * 60_000;
  const tenMinAgo = now.getTime() - 10 * 60_000;

  // b1: past_due (2分前更新 -> クールダウン中なので対象外)
  // b2: incomplete (2分前更新 -> クールダウン中なので対象外)
  // b3: unpaid (10分前更新 -> 緊急ではないため 6時間以内は対象外)
  // b4: active + 期限超過 (2分前更新 -> クールダウン中なので対象外)
  // b5: withdrawn + active (2分前更新 -> 退会済み有効契約は即座に緊急対象!)
  sqlite.exec(`
    INSERT INTO user_restriction(user_id, kind, since, reason) VALUES ('u5', 'withdrawn', 100, '退会');
    INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, updated_at) VALUES
      ('b1','pro','pro','pro',1000),('b2','free','free','free',1000),('b3','free','free','free',1000),('b4','pro','pro','pro',1000),('b5','pro','pro','pro',1000);
    INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, current_period_end, cancel_at_period_end, last_event_created, updated_at) VALUES
      ('b1','cus_b1','sub_b1','${TEST_PRO_PRICE}','past_due',${now.getTime() + 86400_000},0,1,${twoMinAgo}),
      ('b2','cus_b2','sub_b2','${TEST_PRO_PRICE}','incomplete',${now.getTime() + 86400_000},0,1,${twoMinAgo}),
      ('b3','cus_b3','sub_b3','${TEST_PRO_PRICE}','unpaid',${now.getTime() - 3600_000},0,1,${tenMinAgo}),
      ('b4','cus_b4','sub_b4','${TEST_PRO_PRICE}','active',${now.getTime() - 3600_000},0,1,${twoMinAgo}),
      ('b5','cus_b5','sub_b5','${TEST_PRO_PRICE}','active',${now.getTime() + 86400_000},0,1,${twoMinAgo});
  `);

  const visited: string[] = [];
  const counts = await billingService.reconcileBillingSubscriptions(
    db,
    env,
    { limit: 10, now },
    async (input, init) => {
      const url = String(input);
      if (init?.method === "DELETE" && url.includes("/v1/subscriptions/sub_b5")) {
        return Response.json({ id: "sub_b5", status: "canceled" });
      }
      if (url.includes("/v1/subscriptions?customer=")) {
        const cus = new URL(url).searchParams.get("customer")!;
        visited.push(cus);
        return Response.json({
          data: [
            {
              id: `sub_${cus.slice(4)}`,
              customer: cus,
              status: "active",
              created: baseSec - 1000,
              current_period_end: baseSec + 86400,
              cancel_at_period_end: false,
              items: { data: [{ price: { id: TEST_PRO_PRICE } }] },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  );
  assert.deepEqual(visited, ["cus_b5"]);
  assert.deepEqual(counts, { checked: 1, updated: 1, failed: 0, remaining: 0 });
});

test("cancelBoardSubscriptionForUser は billing mode が unavailable のときに DB だけ解約せず 503 で失敗する", async (t) => {
  const { sqlite, db } = setupDb(t);
  sqlite.exec(`
    INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, plan_code, updated_at) VALUES ('b1', 'pro', 'premium', 'premium', 'pro', 1000);
    INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, cancel_at_period_end, last_event_created, updated_at)
    VALUES ('b1', 'cus_u1', 'sub_u1', '${TEST_PRO_PRICE}', 'active', 0, 100, 1000);
  `);

  await assert.rejects(
    billingService.cancelBoardSubscriptionForUser(
      db,
      "u1",
      { TAKA_STAGE: "prd" },
      new Date("2026-08-01T00:00:00Z"),
    ),
    (err: unknown) => err instanceof TaskError && err.status === 503,
  );
  // DB 上の契約とプランは勝手に解約されていないこと
  assert.equal((await getBoardPlan(db, "b1")).id, "pro");
  const row = sqlite
    .prepare("SELECT subscription_status FROM board_billing WHERE board_id = 'b1'")
    .get() as { subscription_status: string };
  assert.equal(row.subscription_status, "active");
});

test("deliverIntroNotices は stripe_price_id が NULL の不完全行が 5 件あっても後続の有効行を飢餓させない", async (t) => {
  const { sqlite, db } = setupDb(t);
  const env = stripeEnv();
  const now = new Date("2026-08-01T00:00:00Z");
  const soon = now.getTime() + 5 * 86400_000;

  for (let i = 1; i <= 5; i++) {
    sqlite
      .prepare(
        `INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, paid_offer, intro_ends_at, cancel_at_period_end, last_event_created, updated_at)
         VALUES (?, ?, ?, NULL, 'active', 'intro', ?, 0, 1, 1000)`,
      )
      .run(`b${i}`, `cus_null_${i}`, `sub_null_${i}`, soon + i * 1000);
  }
  sqlite
    .prepare(
      `INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, paid_offer, intro_ends_at, cancel_at_period_end, last_event_created, updated_at)
       VALUES ('b6', 'cus_valid_6', 'sub_valid_6', ?, 'active', 'intro', ?, 0, 1, 1000)`,
    )
    .run(TEST_PRO_PRICE, soon + 60_000);

  const sent: Mail[] = [];
  const counts = await deliverIntroNotices(db, env, {
    now,
    authSchema: "local",
    origin: "https://taka.example.test",
    send: async (mail) => {
      sent.push(mail);
    },
  });
  assert.equal(counts.sent, 1);
  assert.deepEqual(
    sent.map((m) => m.to),
    ["u6@example.test"],
  );
});

test("readStripeWebhookRequest は非 stripe・署名欠落時に本文を読まず拒否し、サイズ超過ストリームは途中で打ち切る", async () => {
  let chunksPulled = 0;
  const makeStream = (chunkCount: number, chunkSize: number, onCancel?: () => void) =>
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (chunksPulled >= chunkCount) {
            controller.close();
            return;
          }
          chunksPulled++;
          controller.enqueue(new Uint8Array(chunkSize).fill(97));
        },
        cancel() {
          onCancel?.();
        },
      },
      new CountQueuingStrategy({ highWaterMark: 0 }),
    );

  // 1. 非 stripe モードは本文を読まず 503
  chunksPulled = 0;
  const reqNonStripe = new Request("https://taka.example.test/api/billing/webhook", {
    method: "POST",
    headers: { "stripe-signature": "t=1,v1=0" },
    body: makeStream(10, 1024),
    duplex: "half",
  } as RequestInit);
  await assert.rejects(
    billingService.readStripeWebhookRequest(reqNonStripe, { TAKA_STAGE: "dev" }, 1024),
    (err: unknown) => err instanceof TaskError && err.status === 503,
  );
  assert.equal(chunksPulled, 0);
  assert.equal(reqNonStripe.bodyUsed, false);

  // 2. stripe-signature 欠落は本文を読まず 400
  chunksPulled = 0;
  const reqNoSig = new Request("https://taka.example.test/api/billing/webhook", {
    method: "POST",
    body: makeStream(10, 1024),
    duplex: "half",
  } as RequestInit);
  await assert.rejects(
    billingService.readStripeWebhookRequest(reqNoSig, stripeEnv(), 1024),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  assert.equal(chunksPulled, 0);
  assert.equal(reqNoSig.bodyUsed, false);

  // 3. chunked サイズ超過ストリームは上限到達時点で即 cancel して 413（全チャンクを読まない）
  chunksPulled = 0;
  let canceled = false;
  await assert.rejects(
    billingService.readStripeWebhookRequest(
      new Request("https://taka.example.test/api/billing/webhook", {
        method: "POST",
        headers: { "stripe-signature": "t=1,v1=0" },
        body: makeStream(100, 512, () => {
          canceled = true;
        }),
        duplex: "half",
      } as RequestInit),
      stripeEnv(),
      1024,
    ),
    (err: unknown) => err instanceof TaskError && err.status === 413,
  );
  assert.equal(canceled, true);
  assert.ok(chunksPulled <= 3, `expected early abort, pulled ${chunksPulled} chunks`);

  // 4. 上限内のマルチチャンク UTF-8 本文と署名は欠損なく読み取れる
  const payloadBytes = new TextEncoder().encode('{"ok":true,"note":"日本語テスト"}');
  const splitStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(payloadBytes.subarray(0, 18));
      controller.enqueue(payloadBytes.subarray(18));
      controller.close();
    },
  });
  const ok = await billingService.readStripeWebhookRequest(
    new Request("https://taka.example.test/api/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=123,v1=abc" },
      body: splitStream,
      duplex: "half",
    } as RequestInit),
    stripeEnv(),
    1024,
  );
  assert.deepEqual(ok, {
    rawBody: '{"ok":true,"note":"日本語テスト"}',
    signature: "t=123,v1=abc",
  });
});

test("push と member-push は claim 直前のスヌーズ競合時に送信せず next_at を保持して解除後に配信できる", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const ai = { boardId: "b1", agentId: "a1" };
  const secret = JSON.stringify(
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }),
  );
  const ownerEndpoint = "https://fcm.googleapis.com/fcm/send/owner-race";
  const memberEndpoint = "https://fcm.googleapis.com/fcm/send/member-race";
  const proj = await saveProject(db, owner, { name: "共有案件", color: "#2563eb" });
  sqlite
    .prepare(
      `INSERT INTO project_member(project_id, board_id, user_id, role, invited_by, joined_at, updated_at)
       VALUES (?, 'b1', 'u2', 'editor', 'u1', 0, 0)`,
    )
    .run(proj.id);

  await configurePush(db, owner, secret, { endpoint: ownerEndpoint, enabled: true });
  await configurePush(db, { boardId: "b2", userId: "u2" }, secret, { endpoint: memberEndpoint, enabled: true });
  sqlite.exec("UPDATE push_subscription SET registered_at = 0");

  const reqTask = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "スヌーズ競合テスト",
    projectId: proj.id,
  });
  await recordEvent(db, ai, reqTask.id, "claim", { assignedOnly: false });
  const q = await recordEvent(db, ai, reqTask.id, "questions", { version: 1, message: "確認事項" });
  const now = Date.now() + 60_000;

  // 1. 共有メンバー push: pending 取得直後に user_task_snooze が挿入されても claimMemberPush は送信せず next_at を消さない
  const pendingMembers = await pendingMemberPush(db, now);
  assert.equal(pendingMembers.length, 1);
  sqlite
    .prepare("INSERT INTO user_task_snooze(user_id, question_id, until) VALUES ('u2', ?, ?)")
    .run(q.latestEventId, now + 300_000);
  const claimedMember = await claimMemberPush(db, pendingMembers[0], now);
  assert.equal(claimedMember, undefined);
  const memberRow = sqlite
    .prepare("SELECT next_at FROM member_push_delivery WHERE id = ?")
    .get(pendingMembers[0].job.id) as { next_at: number | null };
  assert.notEqual(memberRow.next_at, null, "member_push_delivery.next_at must be preserved during snooze");

  // スヌーズ期限後は配信対象に戻り claim できる
  const afterSnoozePending = await pendingMemberPush(db, now + 300_001);
  assert.equal(afterSnoozePending.length, 1);
  const afterSnoozeClaim = await claimMemberPush(db, afterSnoozePending[0], now + 300_001);
  assert.ok(afterSnoozeClaim);

  // 2. 所有者質問 push: jobs 取得後〜claim UPDATE 直前に task_snooze が挿入されても送信せず next_at を保持する
  const origPrepare = sqlite.prepare.bind(sqlite);
  let injectedSnooze = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!injectedSnooze && /update [`"]push_subscription[`"]/i.test(sqlText)) {
      injectedSnooze = true;
      origPrepare("INSERT INTO task_snooze(question_id, until) VALUES (?, ?)").run(
        q.latestEventId,
        now + 300_000,
      );
    }
    return stmt;
  }) as typeof sqlite.prepare;
  t.after(() => {
    sqlite.prepare = origPrepare;
  });

  let sentCount = 0;
  const counts = await deliverPush(
    db,
    secret,
    "https://taka.example.test",
    async () => {
      sentCount++;
      return new Response(null, { status: 201 });
    },
    now,
  );
  sqlite.prepare = origPrepare;
  assert.equal(injectedSnooze, true);
  assert.equal(sentCount, 0);
  assert.equal(counts.sent, 0);
  const subRow = sqlite
    .prepare("SELECT next_at FROM push_subscription WHERE endpoint = ?")
    .get(ownerEndpoint) as { next_at: number | null };
  assert.notEqual(subRow.next_at, null, "push_subscription.next_at must be preserved during snooze");

  // スヌーズ期限後は送信成功する
  const laterCounts = await deliverPush(
    db,
    secret,
    "https://taka.example.test",
    async () => {
      sentCount++;
      return new Response(null, { status: 201 });
    },
    now + 300_001,
  );
  assert.equal(laterCounts.sent, 1);
  assert.equal(sentCount, 1);
});

test("notification_preference.updated_at によりメール種別の再有効化で過去イベントを遡及送信せず、冪等保存は進行中配信を阻害しない", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const member = { boardId: "b2", userId: "u2" };
  const ai = { boardId: "b1", agentId: "a1" };

  const proj = await saveProject(db, owner, { name: "共有通知案件", color: "#2563eb" });
  sqlite
    .prepare(
      `INSERT INTO project_member(project_id, board_id, user_id, role, invited_by, joined_at, updated_at)
       VALUES (?, 'b1', 'u2', 'editor', 'u1', 0, 0)`,
    )
    .run(proj.id);

  // schedule_start はデフォルト OFF。メンバーは初期状態で未設定。
  // T1: 定期タスクを実行開始（schedule_start イベント）& 完了（completion はメンバーが T0 で OFF にしておく）
  // 00:00〜00:59 JST の実行でも base - 1h が前日 23 時台（当日スロット 0 件）にならないよう、翌日 12:00 JST（03:00 UTC）を基準にする
  const base = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 86_400_000 + 3 * 3_600_000;
  await setPreference(db, member, { topic: "completion", enabled: false });
  await setChannelPreference(db, owner, { channel: "email", enabled: false }, base - 10_000);

  await saveSchedule(
    db,
    ai,
    {
      title: "定期作業",
      project_id: proj.id,
      brief: { goal: "確認", work: "実行", done: "報告" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "hourly", minute: 0 },
    },
    new Date(base - 3_600_000),
  );
  const schedTask = sqlite
    .prepare("SELECT id FROM task WHERE schedule_id IS NOT NULL ORDER BY scheduled_at LIMIT 1")
    .get() as { id: string };
  await recordEvent(db, ai, schedTask.id, "claim", { assignedOnly: false }, undefined, new Date(base));
  await recordEvent(db, ai, schedTask.id, "complete", { version: 1, message: "完了1" }, undefined, new Date(base + 1_000));

  // T2 (> T1): メンバーが schedule_start と completion を有効化
  const t2 = base + 5_000;
  await setChannelPreference(db, member, { channel: "email", topic: "schedule_start", enabled: true }, t2);
  await setChannelPreference(db, member, { channel: "email", topic: "completion", enabled: true }, t2);

  // T2 より前のイベント (base, base + 1000) は遡及配信されないこと!
  const sent: Mail[] = [];
  await deliverPending(db, {
    origin: "https://taka.example.test",
    authSchema: "local",
    now: () => t2 + 1_000,
    send: async (mail) => {
      sent.push(mail);
    },
  });
  assert.equal(sent.length, 0);
  const preOptInQueued = sqlite
    .prepare("SELECT COUNT(*) AS n FROM member_notification_delivery WHERE user_id = 'u2'")
    .get() as { n: number };
  assert.equal(preOptInQueued.n, 0, "pre-opt-in events must not be enqueued into member_notification_delivery");

  // T3 (> T2): 新規完了イベントが発生
  const t3 = t2 + 2_000;
  const fresh = await writeTask(db, ai, { title: "有効化後の作業", projectId: proj.id });
  await recordEvent(db, ai, fresh.id, "claim", { assignedOnly: false }, undefined, new Date(t3));
  await recordEvent(db, ai, fresh.id, "complete", { version: 1, message: "完了2" }, undefined, new Date(t3 + 500));

  // T4 (> T3): 同じ enabled=true を冪等保存しても updated_at が前進せず T3 の完了メールが配信されること!
  const t4 = t3 + 5_000;
  await setChannelPreference(db, member, { channel: "email", topic: "completion", enabled: true }, t4);
  await deliverPending(db, {
    origin: "https://taka.example.test",
    authSchema: "local",
    now: () => t4 + 1_000,
    send: async (mail) => {
      sent.push(mail);
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "u2@example.test");
  assert.match(sent[0].subject, /完了/);

  // T5: 有効状態で enqueue された後、再試行待ちの間に OFF -> ON へ切り替えたら memberMessage で過去分をスキップする
  const t5 = t4 + 2_000;
  const retryTask = await writeTask(db, ai, { title: "再試行前切替タスク", projectId: proj.id });
  await recordEvent(db, ai, retryTask.id, "claim", { assignedOnly: false }, undefined, new Date(t5));
  await recordEvent(db, ai, retryTask.id, "complete", { version: 1, message: "完了3" }, undefined, new Date(t5 + 500));
  const retryCounts = await deliverPending(db, {
    origin: "https://taka.example.test",
    authSchema: "local",
    now: () => t5 + 1_000,
    send: async () => {
      throw new Error("temporary smtp error");
    },
  });
  assert.equal(retryCounts.retry, 1);

  await setChannelPreference(db, member, { channel: "email", topic: "completion", enabled: false }, t5 + 2_000);
  await setChannelPreference(db, member, { channel: "email", topic: "completion", enabled: true }, t5 + 3_000);
  sent.length = 0;
  const skippedCounts = await deliverPending(db, {
    origin: "https://taka.example.test",
    authSchema: "local",
    now: () => t5 + 120_000,
    send: async (mail) => {
      sent.push(mail);
    },
  });
  assert.equal(skippedCounts.skipped, 1);
  assert.equal(sent.length, 0);
});
