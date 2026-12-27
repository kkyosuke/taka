import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import type { BillingEnv } from "../../src/server/billing/config.ts";
import * as billingService from "../../src/server/billing/service.ts";
import { getBoardPlan } from "../../src/server/plans/service.ts";
import { manageSchedule, saveSchedule } from "../../src/server/schedules/service.ts";
import * as identity from "../../src/server/tasks/identity.ts";
import {
  runInstructionLearningOnComplete,
  setInstructionLearningSetting,
} from "../../src/server/tasks/instruction-learning.ts";
import { getInstructions } from "../../src/server/tasks/instructions.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  assignTask,
  completeOwnTask,
  controlTask,
  listTasks,
  recordEvent,
  saveRequest,
  writeTask,
} from "../../src/server/tasks/service.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";

// Synthetic keys constructed dynamically so static secret scanners never false-positive.
const TEST_SECRET_KEY = ["sk", "test", "9".repeat(24)].join("_");
const TEST_WEBHOOK_SECRET = ["whsec", "test", "8".repeat(24)].join("_");
const TEST_STANDARD_PRICE = "price_standard_monthly_test";
const TEST_PRO_PRICE = "price_pro_monthly_test";
const TEST_APEX_PRICE = "price_apex_monthly_test";
const TEST_PORTAL_CONFIG = "bpc_test_123";

const appDir = join(import.meta.dirname, "../..");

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
      ('u3', 'Unaccepted', 'u3@example.test', 1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b1','u1',0),('b2','u2',0),('b3','u3',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES ('a1','b1','AI1',0);
    INSERT INTO legal_acceptance(user_id,kind,version,accepted_at)
      SELECT u.id, l.kind, max(l.version), 1
      FROM user u CROSS JOIN legal_document l
      WHERE u.id IN ('u1','u2')
      GROUP BY u.id, l.kind;
  `);
  return { sqlite, db: localDatabase(sqlite) };
}

function setPlan(sqlite: DatabaseSync, boardId: string, planId: "free" | "standard" | "pro" | "apex", now: Date) {
  const legacyPlanId = planId === "free" ? "free" : "pro";
  const legacyTier = planId === "free" ? "free" : planId === "standard" ? "pro" : "premium";
  const legacyPlanTier = planId === "standard" ? "pro" : planId === "pro" ? "premium" : planId;
  sqlite
    .prepare(
      `INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, plan_code, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(board_id) DO UPDATE SET plan_id=excluded.plan_id, tier=excluded.tier, plan_tier=excluded.plan_tier, plan_code=excluded.plan_code, updated_at=excluded.updated_at`,
    )
    .run(boardId, legacyPlanId, legacyTier, legacyPlanTier, planId, now.getTime());
}

function fakeGeminiEnv(
  handler: (payload: unknown) => Promise<Response> | Response,
) {
  return {
    TAKA_STAGE: "dev",
    INTAKE_GATEWAY: "taka-intake-dev",
    GEMINI_API_KEY: "test-key",
    AI_LIMIT: { limit: async () => ({ success: true }) },
    AI: {
      gateway: () => ({
        run: async (request: { query?: unknown }) => {
          const query = request.query as { contents?: { parts?: { text?: string }[] }[] } | undefined;
          const rawText = query?.contents?.[0]?.parts?.[0]?.text ?? "{}";
          return handler(JSON.parse(rawText));
        },
      }),
    },
  };
}

function geminiJson(body: unknown) {
  return Response.json({
    candidates: [
      {
        finishReason: "STOP",
        content: { parts: [{ text: JSON.stringify(body) }] },
      },
    ],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 },
  });
}

test("createBoardCheckout は Stripe 冪等キーで同一 customerId が返った競合でも既存契約や Stripe 履歴を検出し二重決済を防ぐ", async (t) => {
  const { sqlite, db } = setupDb(t);
  const env = stripeEnv();
  const now = new Date("2026-06-01T00:00:00Z");

  // Case 1a: Competing checkout already inserted board_billing with the SAME cus_same + active sub in DB.
  let checkoutSessionsCreated = 0;
  const fetchDbActive: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/v1/customers")) {
      sqlite.prepare(
        `INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, cancel_at_period_end, last_event_created, updated_at)
         VALUES ('b1', 'cus_same_1', 'sub_active_1', ?, 'active', 0, 100, ?)`,
      ).run(TEST_PRO_PRICE, now.getTime());
      return Response.json({ id: "cus_same_1" });
    }
    if (url.endsWith("/v1/checkout/sessions")) {
      checkoutSessionsCreated++;
      return Response.json({ id: "cs_dup", url: "https://checkout.stripe.com/dup" });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  await assert.rejects(
    billingService.createBoardCheckout(
      db,
      { boardId: "b1", userId: "u1" },
      { email: "u1@example.test", name: "Owner" },
      { planId: "pro" },
      env,
      "https://taka.example",
      now,
      fetchDbActive,
    ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  assert.equal(checkoutSessionsCreated, 0);

  // Case 1b: Competing checkout inserted board_billing with SAME cus_same (no sub yet in DB),
  // while Stripe already has a completed active subscription before webhook arrives.
  let listedSubs = 0;
  const fetchStripeActive: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/v1/customers")) {
      sqlite.prepare(
        `INSERT INTO board_billing(board_id, stripe_customer_id, cancel_at_period_end, last_event_created, updated_at)
         VALUES ('b2', 'cus_same_2', 0, 0, ?)`,
      ).run(now.getTime());
      return Response.json({ id: "cus_same_2" });
    }
    if (url.includes("/v1/subscriptions?customer=cus_same_2")) {
      listedSubs++;
      return Response.json({
        data: [
          {
            id: "sub_stripe_active_2",
            customer: "cus_same_2",
            status: "active",
            cancel_at_period_end: false,
            items: { data: [{ price: { id: TEST_PRO_PRICE }, current_period_end: 1800000000 }] },
          },
        ],
      });
    }
    if (url.endsWith("/v1/checkout/sessions")) {
      checkoutSessionsCreated++;
      return Response.json({ id: "cs_dup2", url: "https://checkout.stripe.com/dup2" });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  await assert.rejects(
    billingService.createBoardCheckout(
      db,
      { boardId: "b2", userId: "u2" },
      { email: "u2@example.test", name: "Member" },
      { planId: "pro" },
      env,
      "https://taka.example",
      now,
      fetchStripeActive,
    ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  assert.equal(listedSubs, 1);
  assert.equal(checkoutSessionsCreated, 0);
});

test("processStripeWebhook は同一秒の incomplete/incomplete_expired で active 契約を上書きせず、重複 eventId 並列到達でも既存状態を上書きしない", async (t) => {
  const { sqlite, db } = setupDb(t);
  const env = stripeEnv();
  const baseSec = 1_780_000_000;
  const now = new Date(baseSec * 1000);

  sqlite.prepare(
    `INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, cancel_at_period_end, paid_offer, last_event_created, updated_at)
     VALUES ('b1', 'cus_wh_1', 'sub_wh_1', ?, 'active', 0, 'intro', ?, ?)`,
  ).run(TEST_PRO_PRICE, baseSec, now.getTime());
  setPlan(sqlite, "b1", "pro", now);

  // Case 2a: Out-of-order incomplete_expired with SAME created timestamp & SAME subscription id.
  for (const staleStatus of ["incomplete", "incomplete_expired"] as const) {
    const payload = JSON.stringify({
      id: `evt_stale_${staleStatus}`,
      type: "customer.subscription.updated",
      created: baseSec,
      data: {
        object: {
          id: "sub_wh_1",
          customer: "cus_wh_1",
          status: staleStatus,
          cancel_at_period_end: false,
          metadata: { board_id: "b1" },
          items: { data: [{ price: { id: TEST_PRO_PRICE }, current_period_end: baseSec + 86400 }] },
        },
      },
    });
    const sig = signWebhook(payload, TEST_WEBHOOK_SECRET, baseSec);
    const mockSubFetch: typeof fetch = async () =>
      Response.json({
        id: "sub_wh_1",
        customer: "cus_wh_1",
        status: staleStatus,
        cancel_at_period_end: false,
        metadata: { board_id: "b1" },
        items: { data: [{ price: { id: TEST_PRO_PRICE }, current_period_end: baseSec + 86400 }] },
      });
    await billingService.processStripeWebhook(db, payload, sig, env, now, mockSubFetch);
    const billingRow = sqlite
      .prepare("SELECT subscription_status FROM board_billing WHERE board_id = 'b1'")
      .get() as { subscription_status: string };
    assert.equal(billingRow.subscription_status, "active", `${staleStatus} must not overwrite active status`);
    const plan = await getBoardPlan(db, "b1");
    assert.equal(plan.id, "pro", `${staleStatus} must not downgrade pro plan to free`);
  }

  // Case 2b: Concurrent duplicate eventId race — another worker inserts eventId & updates board to apex
  // right after the pre-check SELECT and before db.batch runs.
  const dupEventId = "evt_concurrent_dup_1";
  const dupPayload = JSON.stringify({
    id: dupEventId,
    type: "customer.subscription.deleted",
    created: baseSec + 10,
    data: {
      object: {
        id: "sub_wh_1",
        customer: "cus_wh_1",
        status: "canceled",
        cancel_at_period_end: false,
        metadata: { board_id: "b1" },
        items: { data: [{ price: { id: TEST_PRO_PRICE }, current_period_end: baseSec + 86400 }] },
      },
    },
  });
  const dupSig = signWebhook(dupPayload, TEST_WEBHOOK_SECRET, baseSec + 10);

  let raced = false;
  const racingDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return (...args: Parameters<typeof target.batch>) => {
          if (!raced) {
            raced = true;
            // Simulate winning worker already recording dupEventId and a concurrent same-second upgrade to apex.
            sqlite.prepare(
              "INSERT INTO stripe_webhook_event(event_id, event_type, received_at) VALUES (?, 'customer.subscription.deleted', ?)",
            ).run(dupEventId, now.getTime());
            sqlite.prepare(
              `UPDATE board_billing
                 SET stripe_price_id = ?, subscription_status = 'active', last_event_created = ?
               WHERE board_id = 'b1'`,
            ).run(TEST_APEX_PRICE, baseSec + 10);
            sqlite.prepare(
              "UPDATE board_plan SET plan_id = 'pro', tier = 'premium', plan_tier = 'apex', plan_code = 'apex' WHERE board_id = 'b1'",
            ).run();
          }
          return target.batch(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const dupSubFetch: typeof fetch = async () =>
    Response.json({
      id: "sub_wh_1",
      customer: "cus_wh_1",
      status: "canceled",
      cancel_at_period_end: false,
      metadata: { board_id: "b1" },
      items: { data: [{ price: { id: TEST_PRO_PRICE }, current_period_end: baseSec + 86400 }] },
    });
  const res = await billingService.processStripeWebhook(
    racingDb,
    dupPayload,
    dupSig,
    env,
    new Date((baseSec + 10) * 1000),
    dupSubFetch,
  );
  assert.equal(res.duplicate, true);
  const afterBilling = sqlite
    .prepare("SELECT subscription_status, stripe_price_id FROM board_billing WHERE board_id = 'b1'")
    .get() as { subscription_status: string; stripe_price_id: string };
  assert.equal(afterBilling.subscription_status, "active");
  assert.equal(afterBilling.stripe_price_id, TEST_APEX_PRICE);
  assert.equal((await getBoardPlan(db, "b1")).id, "apex");
});

test("reconcileBoardWithStripe は同期中の Webhook 先行更新を上書きせず、退会済みユーザーの複数アクティブ契約をすべて解約する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const env = stripeEnv();
  const t1 = new Date("2026-06-01T00:00:00Z");
  const t2 = new Date("2026-06-01T00:01:00Z");

  // Case 3a: syncBoardBilling reads stale free/canceled row; while Stripe HTTP is in flight,
  // a webhook updates the board to pro/active. Reconcile must not overwrite the newer row.
  sqlite.prepare(
    `INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, cancel_at_period_end, last_event_created, updated_at)
     VALUES ('b1', 'cus_sync_1', 'sub_old', ?, 'canceled', 0, 100, ?)`,
  ).run(TEST_PRO_PRICE, t1.getTime());
  setPlan(sqlite, "b1", "free", t1);

  const staleFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/v1/subscriptions?customer=cus_sync_1")) {
      // Concurrent webhook commits a newer active subscription while HTTP is in flight.
      sqlite.prepare(
        `UPDATE board_billing
           SET stripe_subscription_id = 'sub_new_pro',
               stripe_price_id = ?,
               subscription_status = 'active',
               last_event_created = 200,
               updated_at = ?
         WHERE board_id = 'b1'`,
      ).run(TEST_PRO_PRICE, t2.getTime());
      sqlite.prepare(
        `INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, plan_code, updated_at)
         VALUES ('b1', 'pro', 'premium', 'premium', 'pro', ?)
         ON CONFLICT(board_id) DO UPDATE SET plan_id='pro', tier='premium', plan_tier='premium', plan_code='pro', updated_at=excluded.updated_at`,
      ).run(t2.getTime());
      return Response.json({
        data: [
          {
            id: "sub_old",
            customer: "cus_sync_1",
            status: "canceled",
            cancel_at_period_end: false,
            items: { data: [{ price: { id: TEST_PRO_PRICE }, current_period_end: 1780000000 }] },
          },
        ],
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const syncRes = await billingService.syncBoardBilling(
    db,
    { boardId: "b1", userId: "u1" },
    {},
    env,
    new Date("2026-06-01T00:02:00Z"),
    staleFetch,
  );
  assert.equal(syncRes.changed, false);
  assert.equal(syncRes.plan.id, "pro");
  assert.equal(syncRes.billing.status, "active");
  const billingAfterSync = sqlite
    .prepare("SELECT stripe_subscription_id, subscription_status FROM board_billing WHERE board_id = 'b1'")
    .get() as { stripe_subscription_id: string; subscription_status: string };
  assert.equal(billingAfterSync.stripe_subscription_id, "sub_new_pro");
  assert.equal(billingAfterSync.subscription_status, "active");

  // Case 3b: Withdrawn user has 2 active subscriptions on Stripe -> reconcile cancels ALL of them.
  const t3 = new Date("2026-06-02T00:00:00Z");
  sqlite.prepare("UPDATE board_billing SET updated_at = ? WHERE board_id = 'b1'").run(t3.getTime());
  sqlite.prepare(
    `INSERT INTO user_restriction(user_id, kind, reason, since) VALUES ('u2', 'withdrawn', 'self', ?)`,
  ).run(t1.getTime());
  sqlite.prepare(
    `INSERT INTO board_billing(board_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, subscription_status, cancel_at_period_end, last_event_created, updated_at)
     VALUES ('b2', 'cus_withdrawn_2', 'sub_w1', ?, 'active', 0, 100, ?)`,
  ).run(TEST_PRO_PRICE, t1.getTime());
  setPlan(sqlite, "b2", "pro", t1);

  const canceledIds: string[] = [];
  const withdrawnFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/v1/subscriptions?customer=cus_withdrawn_2")) {
      return Response.json({
        data: [
          {
            id: "sub_w1",
            customer: "cus_withdrawn_2",
            status: "active",
            cancel_at_period_end: false,
            items: { data: [{ price: { id: TEST_PRO_PRICE }, current_period_end: 1780000000 }] },
          },
          {
            id: "sub_w2",
            customer: "cus_withdrawn_2",
            status: "trialing",
            cancel_at_period_end: false,
            items: { data: [{ price: { id: TEST_APEX_PRICE }, current_period_end: 1780000000 }] },
          },
        ],
      });
    }
    if (init?.method === "DELETE" && url.includes("/v1/subscriptions/")) {
      const subId = url.split("/v1/subscriptions/")[1]!;
      canceledIds.push(subId);
      return Response.json({ id: subId, status: "canceled" });
    }
    throw new Error(`unexpected fetch: ${init?.method ?? "GET"} ${url}`);
  };

  const counts = await billingService.reconcileBillingSubscriptions(
    db,
    env,
    { now: new Date("2026-06-02T00:00:00Z") },
    withdrawnFetch,
  );
  assert.equal(counts.failed, 0);
  assert.deepEqual(canceledIds.sort(), ["sub_w1", "sub_w2"]);
  assert.equal((await getBoardPlan(db, "b2")).id, "free");
});

test("task_blocker 永久デッドロックの 4 経路（retry / 定期再開・TOCTOU / 直列未完了過去回・手動人担当回 / saveRequest TOCTOU）をすべて防止する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const agentA = { boardId: "b1", agentId: "a1" };
  const at = (h: number) => new Date(Date.UTC(2026, 5, 1, Math.floor(h), Math.round((h % 1) * 60)));

  // Gap A: controlTask("retry") must reject when a copied prerequisite became assigned_to_owner = 1.
  const prereqA = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "先行タスクA",
    description: "先行",
  });
  const dependentA = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "後続タスクA",
    description: "後続",
    dependencyIds: [prereqA.id],
  });
  const cancelledA = await controlTask(db, owner, dependentA.id, "cancel", { version: dependentA.version });
  await assignTask(db, owner, prereqA.id, { assignedToOwner: true, assignmentVersion: prereqA.assignmentVersion });
  await assert.rejects(
    controlTask(db, owner, cancelledA.id, "retry", { version: cancelledA.version }),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  // Gap A2: controlTask("retry") TOCTOU — prerequisite flipped to assigned_to_owner = 1 right before INSERT.
  const prereqA2 = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "先行タスクA2",
    description: "先行",
  });
  const dependentA2 = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "後続タスクA2",
    description: "後続",
    dependencyIds: [prereqA2.id],
  });
  const cancelledA2 = await controlTask(db, owner, dependentA2.id, "cancel", { version: dependentA2.version });
  let flippedA2 = false;
  const racingRetryDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "insert") {
        return (...args: Parameters<typeof target.insert>) => {
          if (!flippedA2) {
            flippedA2 = true;
            sqlite.prepare("UPDATE task SET assigned_to_owner = 1 WHERE id = ?").run(prereqA2.id);
          }
          return target.insert(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  await assert.rejects(
    controlTask(racingRetryDb, owner, cancelledA2.id, "retry", { version: cancelledA2.version }),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );

  // Gap B1: saveSchedule resume must re-validate depends_on when schedule was paused and prerequisite became owner-assigned.
  const prereqB = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "先行タスクB",
    description: "先行",
  });
  const schedB = await manageSchedule(db, owner, {
    title: "依存付き定期B",
    brief: { goal: "確認", work: "作業", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
    agentId: "a1",
    workflow: { overlap: "parallel", steps: [], depends_on: [prereqB.id] },
  }, at(1));
  const pausedB = await manageSchedule(db, owner, {
    schedule_id: schedB.id,
    version: schedB.version,
    enabled: false,
  }, at(1.1));
  await assignTask(db, owner, prereqB.id, { assignedToOwner: true, assignmentVersion: prereqB.assignmentVersion });
  await assert.rejects(
    manageSchedule(db, owner, {
      schedule_id: pausedB.id,
      version: pausedB.version,
      enabled: true,
    }, at(1.2)),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );

  // Gap B2: saveSchedule create TOCTOU — prereq flipped to assigned_to_owner = 1 right before db.batch.
  const prereqB2 = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "先行タスクB2",
    description: "先行",
  });
  let flippedB2 = false;
  const racingScheduleDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return (...args: Parameters<typeof target.batch>) => {
          if (!flippedB2) {
            flippedB2 = true;
            sqlite.prepare("UPDATE task SET assigned_to_owner = 1 WHERE id = ?").run(prereqB2.id);
          }
          return target.batch(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  await assert.rejects(
    saveSchedule(racingScheduleDb, agentA, {
      title: "TOCTOU 定期B2",
      brief: { goal: "確認", work: "作業", done: "完了" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 10, minute: 0 },
      workflow: { overlap: "parallel", steps: [], depends_on: [prereqB2.id] },
    }, at(2)),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );

  // Gap C: Serial owner schedule -> AI switch must reject when an uncompleted past human run exists
  // (before owner completes it!), because children() will leave that past run as assigned_to_owner = 1.
  const serialC = await manageSchedule(db, owner, {
    title: "直列未完了過去回C",
    brief: { goal: "直列", work: "順番に確認", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 0 },
    assignee: "owner",
    workflow: { overlap: "serial", steps: [], depends_on: [] },
  }, at(10));
  const serialCRuns = (await listTasks(db, owner, new URLSearchParams(), undefined, false, at(11.1)))
    .filter((r) => r.scheduleId === serialC.id)
    .sort((x, y) => x.scheduledAt!.getTime() - y.scheduledAt!.getTime());
  assert.ok(serialCRuns.length >= 2);
  assert.equal(serialCRuns[0].ownerCompletedAt, null);
  await assert.rejects(
    manageSchedule(db, owner, {
      schedule_id: serialC.id,
      version: serialC.version,
      agentId: "a1",
    }, at(11.1)),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );

  // Switching to parallel at the same time still succeeds cleanly.
  const parallelC = await manageSchedule(db, owner, {
    schedule_id: serialC.id,
    version: serialC.version,
    agentId: "a1",
    workflow: { overlap: "parallel", steps: [], depends_on: [] },
  }, at(11.1));
  assert.equal(parallelC.workflow?.overlap, "parallel");

  // Also test future manually-overridden human run (assignment_version > 0, assigned_to_owner = 1).
  const serialC2 = await manageSchedule(db, owner, {
    title: "直列手動人担当C2",
    brief: { goal: "直列", work: "順番に確認", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 0 },
    assignee: "owner",
    workflow: { overlap: "serial", steps: [], depends_on: [] },
  }, at(10.05));
  const c2Runs = (await listTasks(db, owner, new URLSearchParams(), undefined, false, at(10.1)))
    .filter((r) => r.scheduleId === serialC2.id)
    .sort((x, y) => x.scheduledAt!.getTime() - y.scheduledAt!.getTime());
  assert.ok(c2Runs[0].scheduledAt!.getTime() > at(10.2).getTime());
  await assignTask(db, owner, c2Runs[0].id, {
    assignedToOwner: true,
    assignmentVersion: c2Runs[0].assignmentVersion,
  });
  await assert.rejects(
    manageSchedule(db, owner, {
      schedule_id: serialC2.id,
      version: serialC2.version,
      agentId: "a1",
    }, at(10.2)),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );

  // Gap E: saveRequest create & update TOCTOU when dependency becomes assigned_to_owner = 1 after taskFields.
  const prereqE1 = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "先行タスクE1",
    description: "先行",
  });
  let flippedE1 = false;
  const racingCreateDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "insert") {
        return (...args: Parameters<typeof target.insert>) => {
          if (!flippedE1) {
            flippedE1 = true;
            sqlite.prepare("UPDATE task SET assigned_to_owner = 1 WHERE id = ?").run(prereqE1.id);
          }
          return target.insert(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  await assert.rejects(
    saveRequest(racingCreateDb, owner, {
      requestId: randomUUID(),
      title: "TOCTOU 作成E1",
      description: "確認",
      dependencyIds: [prereqE1.id],
    }),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  assert.equal(flippedE1, true);

  const prereqE2 = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "先行タスクE2",
    description: "先行",
  });
  const editableE2 = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "編集対象E2",
    description: "確認",
  });
  let flippedE2 = false;
  const racingUpdateDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "update") {
        return (...args: Parameters<typeof target.update>) => {
          if (!flippedE2) {
            flippedE2 = true;
            sqlite.prepare("UPDATE task SET assigned_to_owner = 1 WHERE id = ?").run(prereqE2.id);
          }
          return target.update(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  await assert.rejects(
    saveRequest(
      racingUpdateDb,
      owner,
      {
        requestVersion: editableE2.requestUpdatedAt!.getTime(),
        dependencyIds: [prereqE2.id],
      },
      editableE2.id,
    ),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  assert.equal(flippedE2, true);
  // Ensure completeOwnTask helper is also sanity-checked without unused import warning.
  const ownTask = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "自分完了確認",
    description: "確認",
    assignedToOwner: true,
  });
  const doneOwn = await completeOwnTask(db, owner, ownTask.id, { assignmentVersion: ownTask.assignmentVersion });
  assert.equal(doneOwn.status, "completed");
});

test("自動学習 auto モードは instruction_revision と auto_applied 提案を 1 バッチで原子的に書き込み、提案挿入失敗時はルール更新もロールバックする", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const ai = { boardId: "b1", agentId: "a1" };
  const now = new Date("2026-06-01T00:00:00Z");

  setPlan(sqlite, "b1", "pro", now);
  await setInstructionLearningSetting(db, owner, { boardId: "b1", mode: "auto" }, now);
  const proj = await saveProject(db, owner, { name: "自動学習テストPJ", color: "#2563eb" });

  // Create & complete a task with a request_changes reply so learning extracts a suggestion.
  const makeReviewedTask = async (projectId: string | null) => {
    const created = await writeTask(db, ai, {
      title: "修正依頼テスト",
      description: "内容",
      ...(projectId ? { projectId } : {}),
    });
    let state = await recordEvent(db, ai, created.id, "claim", { assignedOnly: false });
    state = await recordEvent(db, ai, created.id, "questions", {
      version: state.version,
      message: "確認お願いします",
      questionType: "review",
      reviewRequired: true,
    });
    const qId = state.events.at(-1)!.id;
    state = await recordEvent(db, owner, created.id, "replies", {
      version: state.version,
      questionId: qId,
      reviewDecision: "request_changes",
      message: "毎回箇条書きで要点を先頭に書いてください",
    });
    state = await recordEvent(db, ai, created.id, "resume", {
      version: state.version,
      message: "反映します",
    });
    state = await recordEvent(db, ai, created.id, "questions", {
      version: state.version,
      message: "最終確認をお願いします",
      questionType: "review",
      reviewRequired: true,
    });
    const finalQId = state.events.at(-1)!.id;
    state = await recordEvent(db, owner, created.id, "replies", {
      version: state.version,
      questionId: finalQId,
      reviewDecision: "approve",
      message: "承認します",
    });
    state = await recordEvent(db, ai, created.id, "resume", {
      version: state.version,
      message: "完了します",
    });
    await recordEvent(db, ai, created.id, "complete", {
      version: state.version,
      message: "反映しました",
    });
    return created.id;
  };

  // Failure case: simulate proposal insert abort -> instruction_revision MUST roll back atomically!
  const t1 = await makeReviewedTask(null);
  sqlite.exec(`
    CREATE TRIGGER test_fail_auto_proposal BEFORE INSERT ON instruction_learning_proposal
    WHEN NEW.status = 'auto_applied'
    BEGIN
      SELECT RAISE(ABORT, 'simulated proposal failure');
    END;
  `);
  const envFail = fakeGeminiEnv(() =>
    geminiJson({
      items: [
        {
          scope: "board",
          hook: "on_claim",
          reason: "要点整理の修正依頼があったため",
          policy: "箇条書きで要点を先頭に書く",
          appliedInstructions: "必ず箇条書きで要点を先頭に書いてください。",
        },
      ],
    }),
  );
  const outcomeFail = await runInstructionLearningOnComplete(db, "b1", t1, envFail, { now });
  assert.equal(outcomeFail, "fallback_confirm");
  const afterFailInstr = await getInstructions(db, owner, { hook: "on_claim" });
  assert.equal(afterFailInstr.version, 0, "instruction_revision must roll back when proposal insert fails");
  assert.equal(afterFailInstr.instructions, "");
  const pendingRows = (
    sqlite
      .prepare("SELECT status FROM instruction_learning_proposal WHERE task_id = ?")
      .all(t1) as { status: string }[]
  ).map((r) => ({ status: r.status }));
  assert.deepEqual(pendingRows, [{ status: "pending" }]);

  // Success case (project on_claim + board on_complete): both commit revision and auto_applied atomically.
  sqlite.exec("DROP TRIGGER test_fail_auto_proposal;");
  const t2 = await makeReviewedTask(proj.id);
  const envOk = fakeGeminiEnv(() =>
    geminiJson({
      items: [
        {
          scope: "project",
          hook: "on_claim",
          reason: "プロジェクト固有の体裁",
          policy: "先頭に要約を書く",
          appliedInstructions: "先頭に要約を3行以内で書く。",
        },
        {
          scope: "board",
          hook: "on_complete",
          reason: "完了報告の体裁",
          policy: "完了報告に確認観点を添える",
          appliedInstructions: "完了報告に確認観点を箇条書きで添える。",
        },
      ],
    }),
  );
  const outcomeOk = await runInstructionLearningOnComplete(db, "b1", t2, envOk, { now });
  assert.equal(outcomeOk, "applied");
  const projInstr = await getInstructions(db, owner, { project_id: proj.id, hook: "on_claim" });
  const boardInstr = await getInstructions(db, owner, { hook: "on_complete" });
  assert.equal(projInstr.instructions, "先頭に要約を3行以内で書く。");
  assert.equal(boardInstr.instructions, "完了報告に確認観点を箇条書きで添える。");
  const appliedProposals = (
    sqlite
      .prepare("SELECT hook, project_id, status, applied_version FROM instruction_learning_proposal WHERE task_id = ? ORDER BY applied_version")
      .all(t2) as { hook: string; project_id: string | null; status: string; applied_version: number }[]
  ).map((r) => ({
    hook: r.hook,
    project_id: r.project_id,
    status: r.status,
    applied_version: r.applied_version,
  }));
  assert.deepEqual(appliedProposals, [
    { hook: "on_claim", project_id: proj.id, status: "auto_applied", applied_version: 1 },
    { hook: "on_complete", project_id: null, status: "auto_applied", applied_version: 2 },
  ]);
});

test("GitHub 連携およびプロフィール画像 API のアクセス制御は user_restriction を拒否する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const checkActiveUserConsent = (identity as Record<string, unknown>).checkActiveUserConsent as
    | ((d: typeof db, userId: string) => Promise<"ok" | "restricted" | "consent_required">)
    | undefined;
  assert.equal(typeof checkActiveUserConsent, "function", "checkActiveUserConsent must be exported from identity.ts");

  assert.equal(await checkActiveUserConsent!(db, "u1"), "ok");
  assert.equal(await checkActiveUserConsent!(db, "u3"), "consent_required");

  sqlite.prepare("INSERT INTO user_restriction(user_id, kind, reason, since) VALUES ('u1', 'suspended', 'abuse', 1)").run();
  assert.equal(await checkActiveUserConsent!(db, "u1"), "restricted");

  sqlite.prepare("INSERT INTO user_restriction(user_id, kind, reason, since) VALUES ('u3', 'withdrawn', 'self', 1)").run();
  assert.equal(await checkActiveUserConsent!(db, "u3"), "restricted");

  const githubAccessSrc = readFileSync(join(appDir, "src/app/api/account/github/access.ts"), "utf8");
  assert.match(githubAccessSrc, /\bcheckActiveUserConsent\(db, userId\)/);
  assert.match(githubAccessSrc, /if \(status === "restricted"\) return new Response\(null, \{ status: 403, headers: privateHeaders \}\)/);
  const profileIconRouteSrc = readFileSync(join(appDir, "src/app/api/account/profile-icon/route.ts"), "utf8");
  assert.match(profileIconRouteSrc, /\buserRestrictionQuery\(db, userId\)/);
  assert.match(profileIconRouteSrc, /if \(blocked \|\| !isAccepted\(acceptedRows\)\) return empty\(403\)/);
  assert.match(profileIconRouteSrc, /if \(\(await checkActiveUserConsent\(db, userId\)\) !== "ok"\) return empty\(403\)/);
});
