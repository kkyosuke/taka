import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localAttachments } from "../../src/server/attachments/local.ts";
import { deleteAttachment, readAttachment, saveAttachment, submitArtifact } from "../../src/server/attachments/service.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { runHayate } from "../../src/server/intake-runner/runner.ts";
import { accept, consentStatus } from "../../src/server/legal.ts";
import {
  allowsAttachmentStorageChange as allows,
  allowsCountAddition,
  releaseDiscount,
  discountedPriceYen,
  formatDurationSeconds,
  formatPlanPriceYen,
  formatStorageBytes,
  hasPlanDiscount,
  jstMonth,
  jstMonthBounds,
  liveVoicePlanPolicy,
  nextUpgradePlanId,
  planCatalog,
  planUsageStatus,
  planVisualSpec,
  resolveBoardPlan,
  resolveLiveVoicePolicy,
  supportsInstructionLearning,
} from "../../src/server/plans/policy.ts";
import {
  boardPlanLiveUsageQuery,
  boardPlanOverview,
  getBoardPlan,
  reclaimExpiredLiveSessions,
  releaseAiCall,
  releaseLiveSeconds,
  reserveAiCall,
  reserveLiveSeconds,
  settleLiveSessionUsage,
  updateBoardPlan,
} from "../../src/server/plans/service.ts";
import { generateDay, saveSchedule } from "../../src/server/schedules/service.ts";
import { askBoard } from "../../src/server/tasks/ask.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import { recordEvent, saveRequest, writeTask } from "../../src/server/tasks/service.ts";

function setup() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, email TEXT);
    INSERT INTO user VALUES ('u', 'u@example.test'), ('v', 'v@example.test');
  `);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  return { sqlite, db };
}

function fakeAskEnv(answer = "はい、確認しました。", fail = false) {
  let calls = 0;
  const env = {
    TAKA_STAGE: "dev",
    GEMINI_API_KEY: "test-key",
    INTAKE_GATEWAY: "taka-intake-dev",
    AI_LIMIT: { limit: async () => ({ success: true }) },
    AI: {
      gateway: () => ({
        run: async () => {
          calls++;
          if (fail) return new Response("error", { status: 502 });
          return Response.json({
            candidates: [{ finishReason: "STOP", content: { parts: [{ text: answer }] } }],
          });
        },
      }),
    },
  };
  return { env, calls: () => calls };
}

async function addAgent(
  db: ReturnType<typeof localDatabase>,
  owner: Awaited<ReturnType<typeof resolveActor>>,
  name: string,
): Promise<{ id: string }> {
  const res = await manage(db, owner, ["agents"], "POST", { name });
  assert.ok("id" in res);
  return res;
}

test("無料・Standard・Pro・Apex の上限値、残り・使用率の丸め、JST 月境界を検証する", () => {
  const free = resolveBoardPlan();
  assert.deepEqual(free, {
    id: "free",
    name: "無料",
    summary: planCatalog.free.summary,
    regularMonthlyPriceYen: 0,
    monthlyPriceYen: 0,
    discount: null,
    attachmentStorageLimitBytes: 50 * 1024 * 1024,
    monthlyAiCallsLimit: 30,
    monthlyLiveSecondsLimit: 180,
    liveSessionMaxSeconds: 180,
    monthlyScheduledTasksLimit: 10,
    activeAgentLimit: 2,
    sharedProjectsLimit: 1,
    projectMembersLimit: 2,
  });
  const standard = resolveBoardPlan("standard");
  assert.deepEqual(standard, {
    id: "standard",
    name: "Standard",
    summary: planCatalog.standard.summary,
    regularMonthlyPriceYen: 500,
    monthlyPriceYen: 350,
    discount: releaseDiscount,
    attachmentStorageLimitBytes: 5 * 1024 * 1024 * 1024,
    monthlyAiCallsLimit: 30,
    monthlyLiveSecondsLimit: 180,
    liveSessionMaxSeconds: 180,
    monthlyScheduledTasksLimit: null,
    activeAgentLimit: 25,
    sharedProjectsLimit: null,
    projectMembersLimit: 50,
  });
  const pro = resolveBoardPlan("pro");
  assert.deepEqual(pro, {
    id: "pro",
    name: "Pro",
    summary: planCatalog.pro.summary,
    regularMonthlyPriceYen: 2000,
    monthlyPriceYen: 1400,
    discount: releaseDiscount,
    attachmentStorageLimitBytes: 10 * 1024 * 1024 * 1024,
    monthlyAiCallsLimit: 150,
    monthlyLiveSecondsLimit: 900,
    liveSessionMaxSeconds: 300,
    monthlyScheduledTasksLimit: null,
    activeAgentLimit: 25,
    sharedProjectsLimit: null,
    projectMembersLimit: 50,
  });
  const apex = resolveBoardPlan("apex");
  assert.deepEqual(apex, {
    id: "apex",
    name: "Apex",
    summary: planCatalog.apex.summary,
    regularMonthlyPriceYen: 6000,
    monthlyPriceYen: 4200,
    discount: releaseDiscount,
    attachmentStorageLimitBytes: 20 * 1024 * 1024 * 1024,
    monthlyAiCallsLimit: 450,
    monthlyLiveSecondsLimit: 2700,
    liveSessionMaxSeconds: 600,
    monthlyScheduledTasksLimit: null,
    activeAgentLimit: 25,
    sharedProjectsLimit: null,
    projectMembersLimit: 50,
  });

  assert.equal(releaseDiscount.percentOff, 30);
  assert.equal(releaseDiscount.shortLabel, "30% OFF");
  assert.equal(formatPlanPriceYen(0), "無料");
  assert.equal(formatPlanPriceYen(350), "¥350／月");
  assert.equal(formatPlanPriceYen(500), "¥500／月");
  assert.equal(formatPlanPriceYen(600), "¥600／月");
  assert.equal(formatPlanPriceYen(1000), "¥1,000／月");
  assert.equal(formatPlanPriceYen(2000), "¥2,000／月");

  assert.equal(formatDurationSeconds(null), "無制限");
  assert.equal(formatDurationSeconds(0), "0 分");
  assert.equal(formatDurationSeconds(45), "45 秒");
  assert.equal(formatDurationSeconds(60), "1 分");
  assert.equal(formatDurationSeconds(90), "1 分 30 秒");
  assert.equal(formatDurationSeconds(180), "3 分");
  assert.equal(formatDurationSeconds(2700), "45 分");
  assert.equal(formatDurationSeconds(-5), "0 分");
  assert.equal(formatDurationSeconds(Number.NaN), "0 分");

  assert.equal(planVisualSpec("free"), "標準");
  assert.equal(planVisualSpec("standard"), "星バッジ・オーロラ演出");
  assert.equal(planVisualSpec("pro"), "王冠バッジ・豪華オーロラ演出");
  assert.equal(planVisualSpec("apex"), "頂点クレスト・プリズム最上位演出");

  assert.equal(discountedPriceYen(500, 30), 350);
  assert.equal(discountedPriceYen(600, 50), 300);
  assert.equal(discountedPriceYen(1000, 50), 500);
  assert.equal(discountedPriceYen(2000, 50), 1000);
  assert.equal(discountedPriceYen(0, 50), 0);
  assert.equal(discountedPriceYen(600, 0), 600);
  assert.equal(discountedPriceYen(600, 100), 0);
  assert.equal(hasPlanDiscount(planCatalog.free), false);
  assert.equal(hasPlanDiscount(planCatalog.standard), true);
  assert.equal(hasPlanDiscount(planCatalog.pro), true);
  assert.equal(hasPlanDiscount(planCatalog.apex), true);
  for (const paid of [planCatalog.standard, planCatalog.pro, planCatalog.apex]) {
    assert.equal(
      discountedPriceYen(paid.regularMonthlyPriceYen, paid.discount!.percentOff),
      paid.monthlyPriceYen,
    );
  }

  assert.equal(nextUpgradePlanId("free"), "standard");
  assert.equal(nextUpgradePlanId("standard"), "pro");
  assert.equal(nextUpgradePlanId("pro"), "apex");
  assert.equal(nextUpgradePlanId("apex"), null);
  assert.equal(supportsInstructionLearning("free"), false);
  assert.equal(supportsInstructionLearning("standard"), false);
  assert.equal(supportsInstructionLearning("pro"), true);
  assert.equal(supportsInstructionLearning("apex"), true);

  const unlimited = resolveBoardPlan("free", { attachmentStorageLimitBytes: null });
  assert.equal(allows(unlimited, Number.MAX_SAFE_INTEGER, 1), true);

  const bounded = resolveBoardPlan("free", { attachmentStorageLimitBytes: 10 });
  assert.equal(allows(bounded, 7, 3), true);
  assert.equal(allows(bounded, 7, 4), false);
  assert.equal(allows(bounded, 10, 1), false);
  assert.equal(allows(bounded, 10, 0), true);
  assert.equal(allows(bounded, 11, 0), true);
  assert.equal(allows(bounded, 11, -1), true);
  assert.equal(allows(bounded, 11, 1), false);
  assert.equal(allows(resolveBoardPlan("free", { attachmentStorageLimitBytes: Number.MAX_SAFE_INTEGER }), Number.MAX_SAFE_INTEGER, 1), false);
  assert.equal(allows(resolveBoardPlan("free", { attachmentStorageLimitBytes: 0 }), 0, 1), false);

  assert.equal(allowsCountAddition(2, 1, 1), true);
  assert.equal(allowsCountAddition(2, 2, 1), false);
  assert.equal(allowsCountAddition(2, 3, 0), true);
  assert.equal(allowsCountAddition(2, 3, -1), true);
  assert.equal(allowsCountAddition(null, 100, 1), true);

  // Storage formatting never rounds up to the next threshold before reaching it.
  assert.equal(formatStorageBytes(null), "未設定");
  assert.equal(formatStorageBytes(0), "0 バイト");
  assert.equal(formatStorageBytes(1023), "1,023 バイト");
  assert.equal(formatStorageBytes(1024), "1 KB");
  assert.equal(formatStorageBytes(50 * 1024 * 1024 - 10), "49.9 MB");
  assert.equal(formatStorageBytes(50 * 1024 * 1024), "50 MB");
  assert.equal(formatStorageBytes(1 * 1024 * 1024 * 1024), "1 GB");
  assert.equal(formatStorageBytes(5 * 1024 * 1024 * 1024), "5 GB");
  assert.equal(formatStorageBytes(20 * 1024 * 1024 * 1024), "20 GB");

  // JST calendar month boundaries (UTC+9).
  assert.equal(jstMonth(new Date("2026-03-31T14:59:59.999Z")), "2026-03");
  assert.equal(jstMonth(new Date("2026-03-31T15:00:00.000Z")), "2026-04");
  assert.equal(jstMonth(new Date("2026-12-31T15:00:00.000Z")), "2027-01");
  assert.deepEqual(jstMonthBounds(new Date("2026-12-31T14:59:59.999Z")), {
    month: "2026-12",
    startMs: Date.parse("2026-11-30T15:00:00.000Z"),
    endMs: Date.parse("2026-12-31T15:00:00.000Z"),
  });
  assert.deepEqual(jstMonthBounds(new Date("2026-12-31T15:00:00.000Z")), {
    month: "2027-01",
    startMs: Date.parse("2026-12-31T15:00:00.000Z"),
    endMs: Date.parse("2027-01-31T15:00:00.000Z"),
  });

  // Percentage uses integer floor so <limit never shows 100% and 80% triggers at exact 0.8.
  assert.deepEqual(planUsageStatus(0, 30), { remaining: 30, overBy: 0, percent: 0, state: "ok" });
  assert.deepEqual(planUsageStatus(23, 30), { remaining: 7, overBy: 0, percent: 76, state: "ok" });
  assert.deepEqual(planUsageStatus(24, 30), { remaining: 6, overBy: 0, percent: 80, state: "warning" });
  assert.deepEqual(planUsageStatus(799, 1000), { remaining: 201, overBy: 0, percent: 79, state: "ok" });
  assert.deepEqual(planUsageStatus(800, 1000), { remaining: 200, overBy: 0, percent: 80, state: "warning" });
  assert.deepEqual(planUsageStatus(996, 1000), { remaining: 4, overBy: 0, percent: 99, state: "warning" });
  assert.deepEqual(planUsageStatus(30, 30), { remaining: 0, overBy: 0, percent: 100, state: "reached" });
  assert.deepEqual(planUsageStatus(34, 30), { remaining: 0, overBy: 4, percent: 100, state: "over" });
  assert.deepEqual(planUsageStatus(10, null), { remaining: null, overBy: 0, percent: 0, state: "ok" });
  assert.deepEqual(planUsageStatus(0, 0), { remaining: 0, overBy: 0, percent: 0, state: "reached" });
  assert.deepEqual(planUsageStatus(1, 0), { remaining: 0, overBy: 1, percent: 100, state: "over" });
});

test("プラン ID や上限値・使用量の不正な入力を拒否する", () => {
  assert.throws(() => resolveBoardPlan("enterprise" as never), RangeError);
  for (const invalid of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => resolveBoardPlan("free", { attachmentStorageLimitBytes: invalid }), RangeError);
    assert.throws(() => resolveBoardPlan("free", { monthlyAiCallsLimit: invalid }), RangeError);
    assert.throws(() => resolveBoardPlan("free", { monthlyLiveSecondsLimit: invalid }), RangeError);
    assert.throws(() => resolveBoardPlan("free", { liveSessionMaxSeconds: invalid }), RangeError);
    assert.throws(() => resolveBoardPlan("free", { monthlyScheduledTasksLimit: invalid }), RangeError);
    assert.throws(() => resolveBoardPlan("free", { activeAgentLimit: invalid }), RangeError);
    assert.throws(() => resolveBoardPlan("free", { sharedProjectsLimit: invalid }), RangeError);
    assert.throws(() => resolveBoardPlan("free", { projectMembersLimit: invalid }), RangeError);
  }
  assert.equal(resolveBoardPlan("free", { liveSessionMaxSeconds: 0 }).liveSessionMaxSeconds, 0);
  for (const [usage, added] of [[-1, 0], [0, Infinity], [0.5, 1], [0, -0.5]])
    assert.throws(() => allows(resolveBoardPlan(), usage, added), RangeError);
});

test("ボードプランの取得と変更（無料・Standard・Pro・Apex）は所有者本人に限定され、AI キー・別ボード・利用停止・不正値を拒否する", async () => {
  const { sqlite, db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");

  assert.equal((await getBoardPlan(db, owner.boardId)).id, "free");
  const initial = await boardPlanOverview(db, owner.boardId, new Date("2026-06-10T00:00:00Z"));
  assert.equal(initial.plan.id, "free");
  assert.equal(initial.updatedAt, null);
  assert.equal(initial.plans.length, 4);
  assert.deepEqual(
    initial.plans.map((p) => p.id),
    ["free", "standard", "pro", "apex"],
  );
  assert.deepEqual(initial.usage, {
    attachmentStorageBytes: 0,
    monthlyAiCalls: 0,
    monthlyAiCallsMonth: "2026-06",
    monthlyLiveSeconds: 0,
    monthlyLiveSecondsMonth: "2026-06",
    monthlyScheduledTasks: 0,
    monthlyScheduledTasksMonth: "2026-06",
    activeAgents: 0,
    sharedProjects: 0,
  });

  const ai = await addAgent(db, owner, "Codex");
  const aiActor = { boardId: owner.boardId, agentId: ai.id };
  await assert.rejects(updateBoardPlan(db, aiActor, { planId: "standard" }), { status: 403 });
  await assert.rejects(updateBoardPlan(db, owner, { planId: "standard", boardId: other.boardId }), { status: 403 });
  await assert.rejects(updateBoardPlan(db, { boardId: other.boardId, userId: "u" }, { planId: "standard" }), { status: 403 });
  await assert.rejects(updateBoardPlan(db, owner, { planId: "enterprise" }), { status: 400 });
  await assert.rejects(updateBoardPlan(db, owner, { planId: "premium" }), { status: 400 });
  await assert.rejects(updateBoardPlan(db, owner, { planId: "standard", extra: true }), { status: 400 });

  const toStandard = await updateBoardPlan(db, owner, { planId: "standard", boardId: owner.boardId }, new Date("2026-06-10T01:00:00Z"));
  assert.equal(toStandard.plan.id, "standard");
  assert.equal(toStandard.updatedAt, "2026-06-10T01:00:00.000Z");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "standard");
  assert.equal((await getBoardPlan(db, other.boardId)).id, "free");
  assert.equal(toStandard.plan.monthlyScheduledTasksLimit, null);
  assert.equal(toStandard.plan.activeAgentLimit, 25);
  assert.equal(toStandard.plan.sharedProjectsLimit, null);
  assert.equal(toStandard.plan.projectMembersLimit, 50);
  assert.equal(toStandard.plan.monthlyAiCallsLimit, 30);
  assert.equal(toStandard.plan.monthlyLiveSecondsLimit, 180);
  assert.equal(toStandard.plan.attachmentStorageLimitBytes, 5 * 1024 * 1024 * 1024);

  const toPro = await updateBoardPlan(db, owner, { planId: "pro" }, new Date("2026-06-10T01:30:00Z"));
  assert.equal(toPro.plan.id, "pro");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");
  assert.equal(toPro.plan.monthlyScheduledTasksLimit, null);
  assert.equal(toPro.plan.activeAgentLimit, 25);
  assert.equal(toPro.plan.monthlyAiCallsLimit, 150);
  assert.equal(toPro.plan.monthlyLiveSecondsLimit, 900);
  assert.equal(toPro.plan.attachmentStorageLimitBytes, 10 * 1024 * 1024 * 1024);

  const toApex = await updateBoardPlan(db, owner, { planId: "apex" }, new Date("2026-06-10T01:45:00Z"));
  assert.equal(toApex.plan.id, "apex");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "apex");
  assert.equal(toApex.plan.monthlyScheduledTasksLimit, null);
  assert.equal(toApex.plan.activeAgentLimit, 25);
  assert.equal(toApex.plan.monthlyAiCallsLimit, 450);
  assert.equal(toApex.plan.monthlyLiveSecondsLimit, 2700);
  assert.equal(toApex.plan.attachmentStorageLimitBytes, 20 * 1024 * 1024 * 1024);

  // Restricted owner cannot change board plan even with an existing actor handle.
  sqlite.prepare("INSERT INTO user_restriction(user_id, kind, reason, since) VALUES (?, 'suspended', ?, ?)").run("u", "suspended", Date.now());
  await assert.rejects(updateBoardPlan(db, owner, { planId: "free" }), { status: 403 });
  sqlite.prepare("DELETE FROM user_restriction WHERE user_id = ?").run("u");

  const downgraded = await updateBoardPlan(db, owner, { planId: "free" }, new Date("2026-06-10T02:00:00Z"));
  assert.equal(downgraded.plan.id, "free");
});

test("有効な AI エージェント数カウントと上限（無料 2 / Standard・Pro・Apex 25）の競合・削除・ダウングレードを検証する", async () => {
  const { db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");

  const a1 = await addAgent(db, owner, "AI-1");
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 1);

  // Concurrent creation at 1/2 lets only one win and rejects the other with 429.
  const race = await Promise.allSettled([
    manage(db, owner, ["agents"], "POST", { name: "AI-2A" }),
    manage(db, owner, ["agents"], "POST", { name: "AI-2B" }),
  ]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(race.filter((r) => r.status === "rejected" && (r.reason as { status?: number })?.status === 429).length, 1);
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 2);

  // Another board has its own independent 2-agent quota.
  const foreign = await addAgent(db, other, "Other-1");
  assert.ok(foreign.id);
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 2);

  // Deleting an agent decrements activeAgents (2 -> 1) and frees one slot.
  await manage(db, owner, ["agents", a1.id], "DELETE", {});
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 1);
  const a3 = await addAgent(db, owner, "AI-3");
  assert.ok(a3.id);
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 2);
  await assert.rejects(manage(db, owner, ["agents"], "POST", { name: "AI-over" }), { status: 429 });

  // Upgrading to Standard unlocks the full 25-agent cap, rejecting the 26th.
  await updateBoardPlan(db, owner, { planId: "standard" });
  const paidIds: string[] = [];
  for (let i = 3; i <= 25; i++) {
    let created: { id: string } | undefined;
    await assert.doesNotReject(async () => {
      created = await addAgent(db, owner, `Standard-${i}`);
    });
    assert.ok(created?.id);
    paidIds.push(created.id);
  }
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 25);
  await assert.rejects(manage(db, owner, ["agents"], "POST", { name: "Standard-26" }), { status: 429 });

  // Pro and Apex keep the same 25-agent cap.
  await updateBoardPlan(db, owner, { planId: "pro" });
  await assert.rejects(manage(db, owner, ["agents"], "POST", { name: "Pro-26" }), { status: 429 });
  await updateBoardPlan(db, owner, { planId: "apex" });
  await assert.rejects(manage(db, owner, ["agents"], "POST", { name: "Apex-26" }), { status: 429 });

  // Downgrading Apex -> Free preserves all 25 agents, blocks adding a 26th,
  // and unlocks creation only after dropping below Free's limit of 2.
  await updateBoardPlan(db, owner, { planId: "free" });
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 25);
  await assert.rejects(manage(db, owner, ["agents"], "POST", { name: "Blocked" }), { status: 429 });
  for (const id of [...paidIds, a3.id]) {
    await manage(db, owner, ["agents", id], "DELETE", {});
  }
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 1);
  const replacement = await addAgent(db, owner, "Fresh-2");
  assert.ok(replacement.id);
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 2);
});

test("定期タスクの月間自動作成カウントと上限（無料 10 / Standard 以上 無制限・JST 月跨ぎリセット）を検証する", async () => {
  const { db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  const ai = await addAgent(db, owner, "Runner");
  const otherAi = await addAgent(db, other, "OtherRunner");
  const actor = { boardId: owner.boardId, agentId: ai.id };
  const otherActor = { boardId: other.boardId, agentId: otherAi.id };
  const brief = { goal: "確認", work: "手順を確認する", done: "結果を報告する" };

  // Start of Dec 1, 2026 JST (2026-11-30T15:00:00Z). An hourly schedule has 24 occurrences on Dec 1.
  const dec1Start = new Date("2026-11-30T15:00:00.000Z");
  const hourly = await saveSchedule(
    db,
    actor,
    {
      title: "毎時チェック",
      brief,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "hourly", minute: 0 },
    },
    dec1Start,
  );
  // Free cap is 10/month: saving the hourly schedule creates exactly 10 child tasks, not 24.
  const afterSave = await boardPlanOverview(db, owner.boardId, dec1Start);
  assert.equal(afterSave.usage.monthlyScheduledTasks, 10);
  assert.equal(afterSave.usage.monthlyScheduledTasksMonth, "2026-12");

  // Editing the schedule at 10/10 updates existing unstarted slots without exceeding 10 or throwing.
  const edited = await saveSchedule(
    db,
    actor,
    {
      schedule_id: hourly.id,
      version: hourly.version,
      title: "毎時チェック（改訂）",
    },
    new Date(dec1Start.getTime() + 60_000),
  );
  assert.equal(edited.title, "毎時チェック（改訂）");
  assert.equal((await boardPlanOverview(db, owner.boardId, dec1Start)).usage.monthlyScheduledTasks, 10);

  // Sweeping Dec 2 on Free generates 0 additional tasks without marking the sweep as failed.
  const dec2Sweep = await generateDay(db, "2026-12-02", new Date("2026-12-01T15:05:00.000Z"));
  assert.equal(dec2Sweep.written, 0);
  assert.equal(dec2Sweep.failed, 0);
  assert.equal((await boardPlanOverview(db, owner.boardId, dec1Start)).usage.monthlyScheduledTasks, 10);

  // Another board has its own independent 10/month quota.
  await saveSchedule(
    db,
    otherActor,
    { title: "別ボード毎時", brief, time_zone: "Asia/Tokyo", rule: { frequency: "hourly", minute: 0 } },
    dec1Start,
  );
  assert.equal((await boardPlanOverview(db, other.boardId, dec1Start)).usage.monthlyScheduledTasks, 10);
  assert.equal((await boardPlanOverview(db, owner.boardId, dec1Start)).usage.monthlyScheduledTasks, 10);

  // Upgrading Free -> Standard removes the monthly cap: Dec 2 creates all 24 hourly tasks (10 + 24 = 34).
  await updateBoardPlan(db, owner, { planId: "standard" });
  const dec2Standard = await generateDay(db, "2026-12-02", new Date("2026-12-01T15:10:00.000Z"));
  assert.equal(dec2Standard.written, 24);
  assert.equal(dec2Standard.failed, 0);
  assert.equal((await boardPlanOverview(db, owner.boardId, dec1Start)).usage.monthlyScheduledTasks, 34);

  // Pro keeps unlimited monthly scheduled tasks as well: Dec 3 creates all 24 hourly tasks (34 + 24 = 58).
  await updateBoardPlan(db, owner, { planId: "pro" });
  const dec3Pro = await generateDay(db, "2026-12-03", new Date("2026-12-02T15:10:00.000Z"));
  assert.equal(dec3Pro.written, 24);
  assert.equal(dec3Pro.failed, 0);
  assert.equal((await boardPlanOverview(db, owner.boardId, dec1Start)).usage.monthlyScheduledTasks, 58);

  // Downgrading Pro -> Free preserves all 58 tasks in Dec, blocks further Dec generation,
  // and resets cleanly to 0/10 when JST month rolls over to 2027-01.
  await updateBoardPlan(db, owner, { planId: "free" });
  assert.equal((await boardPlanOverview(db, owner.boardId, dec1Start)).usage.monthlyScheduledTasks, 58);
  const dec4Free = await generateDay(db, "2026-12-04", new Date("2026-12-03T15:05:00.000Z"));
  assert.equal(dec4Free.written, 0);
  assert.equal(dec4Free.failed, 0);

  const jan1Jst = new Date("2026-12-31T15:05:00.000Z"); // 2027-01-01 00:05 JST
  assert.equal((await boardPlanOverview(db, owner.boardId, jan1Jst)).usage.monthlyScheduledTasks, 0);
  assert.equal((await boardPlanOverview(db, owner.boardId, jan1Jst)).usage.monthlyScheduledTasksMonth, "2027-01");
  const jan1Free = await generateDay(db, "2027-01-01", jan1Jst);
  // Both owner's board (10) and other's board (10) get fresh Jan 2027 quotas.
  assert.equal(jan1Free.written, 20);
  assert.equal(jan1Free.failed, 0);
  assert.equal((await boardPlanOverview(db, owner.boardId, jan1Jst)).usage.monthlyScheduledTasks, 10);
  // Prior month count remains isolated from next month's generated tasks (< endMs upper bound).
  assert.equal((await boardPlanOverview(db, owner.boardId, dec1Start)).usage.monthlyScheduledTasks, 58);
});

test("相棒 AI の月間回数カウント・上限（無料・Standard 30 / Pro 150 / Apex 450）・失敗時返却・JST 月跨ぎを検証する", async () => {
  const { db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  const beforeReset = new Date("2026-06-30T14:59:59.000Z"); // 2026-06-30 23:59:59 JST
  const afterReset = new Date("2026-06-30T15:00:00.000Z"); // 2026-07-01 00:00:00 JST

  // Consume 29 of 30 Free calls.
  for (let i = 0; i < 29; i++) {
    const r = await reserveAiCall(db, owner.boardId, beforeReset);
    assert.equal(r.ok, true);
    assert.equal(r.month, "2026-06");
  }
  assert.equal((await boardPlanOverview(db, owner.boardId, beforeReset)).usage.monthlyAiCalls, 29);

  // Concurrent reservation at 29/30 lets only one win.
  const [r1, r2] = await Promise.all([
    reserveAiCall(db, owner.boardId, beforeReset),
    reserveAiCall(db, owner.boardId, beforeReset),
  ]);
  assert.equal(Number(r1.ok) + Number(r2.ok), 1);
  assert.equal((await boardPlanOverview(db, owner.boardId, beforeReset)).usage.monthlyAiCalls, 30);

  // askBoard returns 429 at 30/30 without calling upstream Gemini.
  const okGateway = fakeAskEnv();
  await assert.rejects(
    askBoard(db, owner, { question: "今月の予定は？", consent: true }, okGateway.env, undefined, undefined, undefined, undefined, beforeReset),
    { status: 429 },
  );
  assert.equal(okGateway.calls(), 0);

  // Standard keeps the same 30/month trial AI cap.
  await updateBoardPlan(db, owner, { planId: "standard" }, beforeReset);
  await assert.rejects(
    askBoard(db, owner, { question: "Standard でも上限？", consent: true }, okGateway.env, undefined, undefined, undefined, undefined, beforeReset),
    { status: 429 },
  );
  assert.equal(okGateway.calls(), 0);
  await updateBoardPlan(db, owner, { planId: "free" }, beforeReset);

  // Another board still has full quota.
  const otherRes = await askBoard(db, other, { question: "状況は？", consent: true }, okGateway.env, undefined, undefined, undefined, undefined, beforeReset);
  assert.ok("answer" in otherRes && otherRes.answer === "はい、確認しました。");
  assert.equal((await boardPlanOverview(db, other.boardId, beforeReset)).usage.monthlyAiCalls, 1);

  // Upstream failure refunds the reserved call cleanly.
  await releaseAiCall(db, owner.boardId, "2026-06", beforeReset);
  assert.equal((await boardPlanOverview(db, owner.boardId, beforeReset)).usage.monthlyAiCalls, 29);
  const failing = fakeAskEnv("unused", true);
  await assert.rejects(
    askBoard(db, owner, { question: "失敗テスト", consent: true }, failing.env, undefined, undefined, undefined, undefined, beforeReset),
    { status: 502 },
  );
  assert.equal(failing.calls(), 1);
  assert.equal((await boardPlanOverview(db, owner.boardId, beforeReset)).usage.monthlyAiCalls, 29);

  // Upgrading to Pro lifts limit to 150/month.
  await updateBoardPlan(db, owner, { planId: "pro" }, beforeReset);
  const upgradedRes = await askBoard(db, owner, { question: "Pro で質問", consent: true }, okGateway.env, undefined, undefined, undefined, undefined, beforeReset);
  assert.ok("answer" in upgradedRes && upgradedRes.answer === "はい、確認しました。");
  assert.equal((await boardPlanOverview(db, owner.boardId, beforeReset)).usage.monthlyAiCalls, 30);
  const pro31 = await reserveAiCall(db, owner.boardId, beforeReset);
  assert.equal(pro31.ok, true);
  assert.equal((await boardPlanOverview(db, owner.boardId, beforeReset)).usage.monthlyAiCalls, 31);

  // JST midnight month rollover resets Free counter to 0/30.
  await updateBoardPlan(db, owner, { planId: "free" }, afterReset);
  assert.equal((await boardPlanOverview(db, owner.boardId, afterReset)).usage.monthlyAiCalls, 0);
  const nextMonth = await askBoard(db, owner, { question: "翌月の質問", consent: true }, okGateway.env, undefined, undefined, undefined, undefined, afterReset);
  assert.ok("answer" in nextMonth && nextMonth.answer === "はい、確認しました。");
  assert.equal((await boardPlanOverview(db, owner.boardId, afterReset)).usage.monthlyAiCalls, 1);
});

test("ハヤテの自動振り分けも月間相棒 AI 上限を消費・判定し、上流失敗時は返却する", async () => {
  const { db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const docs = await consentStatus(db, "u");
  await accept(db, "u", {
    subject: "u",
    confirmed: docs.map((d) => d.kind),
    ...Object.fromEntries(docs.map((d) => [d.kind, d.version])),
  });
  const ai = await addAgent(db, owner, "Worker");
  const agentActor = { boardId: owner.boardId, agentId: ai.id };

  for (let i = 0; i < 3; i++) {
    const t = await writeTask(db, agentActor, { title: `画面を修正 ${i}`, description: "UI調整" });
    await recordEvent(db, agentActor, t.id, "claim", { assignedOnly: false });
    await recordEvent(db, agentActor, t.id, "complete", { version: 1, message: "完了" });
  }

  // Fill 30/30 monthly calls.
  const now = new Date();
  for (let i = 0; i < 30; i++) {
    assert.equal((await reserveAiCall(db, owner.boardId, now)).ok, true);
  }
  const skippedTask = await saveRequest(
    db,
    owner,
    { title: "画面を直す", quickText: "UI修正", autoAssign: true, requestId: crypto.randomUUID() },
    undefined,
    () => {},
  );
  let advisorCalls = 0;
  await runHayate(db, owner, skippedTask.id, async () => {
    advisorCalls++;
    return { candidate: "c1" as const, reason: "related_completions" as const };
  });
  assert.equal(advisorCalls, 0);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyAiCalls, 30);

  // Release 1 call, fail advisor -> refunded (still 29).
  await releaseAiCall(db, owner.boardId, jstMonth(now), now);
  const failedTask = await saveRequest(
    db,
    owner,
    { title: "画面を直す（再確認）", quickText: "UI修正", autoAssign: true, requestId: crypto.randomUUID() },
    undefined,
    () => {},
  );
  await runHayate(db, owner, failedTask.id, async () => {
    advisorCalls++;
    return null as never;
  });
  assert.equal(advisorCalls, 1);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyAiCalls, 29);

  // Succeeding advisor consumes the 30th call cleanly.
  const okTask = await saveRequest(
    db,
    owner,
    { title: "画面を直す（最終）", quickText: "UI修正", autoAssign: true, requestId: crypto.randomUUID() },
    undefined,
    () => {},
  );
  await runHayate(db, owner, okTask.id, async () => {
    advisorCalls++;
    return { candidate: "c1" as const, reason: "related_completions" as const };
  });
  assert.equal(advisorCalls, 2);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyAiCalls, 30);
});

test("添付ファイル保存容量カウントは追加・AI提出・削除に連動し、無料 50 MB / Standard 5 GB / ダウングレード保護を検証する", async () => {
  const dir = mkdtempSync(join(tmpdir(), "taka-plan-files-"));
  try {
    const { sqlite, db } = setup();
    const bucket = localAttachments(dir);
    const owner = await resolveActor(db, null, async () => "u");
    const ai = await addAgent(db, owner, "Builder");
    const agentActor = { boardId: owner.boardId, agentId: ai.id };
    const created = await writeTask(db, agentActor, { title: "添付容量確認", description: "確認" });
    await recordEvent(db, agentActor, created.id, "claim", { version: created.version, assignedOnly: false });

    const html = "<p>hello plan storage</p>";
    const upload = (name: string) =>
      new Request("https://taka.invalid/attachments", {
        method: "POST",
        headers: { "x-attachment-name": encodeURIComponent(name), "content-type": "text/html" },
        body: html,
      });

    // Normal upload and AI artifact submission both increase exact attachmentStorageBytes.
    const first = await saveAttachment(db, owner, created.id, upload("first.html"), bucket);
    assert.equal((await boardPlanOverview(db, owner.boardId)).usage.attachmentStorageBytes, first.size);

    const artifact = await submitArtifact(
      db,
      agentActor,
      created.id,
      created.version + 1,
      "artifact.html",
      Buffer.from(html, "utf8").toString("base64"),
      bucket,
    );
    assert.equal((await boardPlanOverview(db, owner.boardId)).usage.attachmentStorageBytes, first.size + artifact.size);

    // Deleting an attachment decreases exact attachmentStorageBytes.
    await deleteAttachment(db, owner, created.id, first.id, bucket);
    assert.equal((await boardPlanOverview(db, owner.boardId)).usage.attachmentStorageBytes, artifact.size);

    // Seed synthetic 50 MB on the board to hit Free's exact 50 MB limit.
    const seedChunk = 500_000;
    const needed = 50 * 1024 * 1024 - artifact.size;
    let remaining = needed;
    let idx = 0;
    while (remaining > 0) {
      const size = Math.min(seedChunk, remaining);
      const key = `attachments/seed-${idx++}`;
      sqlite
        .prepare("INSERT INTO attachment_cleanup(object_key, staged, due_at) VALUES (?, 1, ?)")
        .run(key, Date.now() + 60_000);
      sqlite
        .prepare(
          "INSERT INTO task_attachment(id, board_id, task_id, shared, delete_only, name, media, size, preview, object_key, sha256, migrate_after) VALUES (?, ?, ?, 0, 0, ?, 'text/html', ?, NULL, ?, ?, 0)",
        )
        .run(`00000000-0000-4000-8000-${String(idx).padStart(12, "0")}`, owner.boardId, created.id, `seed-${idx}.html`, size, key, "0".repeat(64));
      remaining -= size;
    }
    assert.equal((await boardPlanOverview(db, owner.boardId)).usage.attachmentStorageBytes, 50 * 1024 * 1024);

    // Upload on Free fails with 413 once at 50 MB.
    await assert.rejects(saveAttachment(db, owner, created.id, upload("over-free.html"), bucket), { status: 413 });

    // Upgrade to Standard (5 GB): upload succeeds and brings total above 50 MB.
    await updateBoardPlan(db, owner, { planId: "standard" });
    const onStandard = await saveAttachment(db, owner, created.id, upload("on-standard.html"), bucket);
    assert.equal((await boardPlanOverview(db, owner.boardId)).usage.attachmentStorageBytes, 50 * 1024 * 1024 + onStandard.size);

    // Downgrade Standard -> Free while over 50 MB: reading and deleting existing files still work, adding fails 413.
    await updateBoardPlan(db, owner, { planId: "free" });
    assert.ok((await readAttachment(db, owner, created.id, onStandard.id, bucket)).bytes.length > 0);
    await assert.rejects(saveAttachment(db, owner, created.id, upload("blocked.html"), bucket), { status: 413 });
    await deleteAttachment(db, owner, created.id, onStandard.id, bucket);
    assert.equal((await boardPlanOverview(db, owner.boardId)).usage.attachmentStorageBytes, 50 * 1024 * 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("DB の CHECK 制約で不正なプラン ID・tier・plan_tier・plan_code や月・負のカウントを拒否する", async () => {
  const { sqlite, db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  assert.throws(
    () => sqlite.prepare("INSERT INTO board_plan(board_id, plan_id, updated_at) VALUES (?, ?, ?)").run(owner.boardId, "enterprise", Date.now()),
    /CHECK/,
  );
  assert.throws(
    () => sqlite.prepare("INSERT INTO board_plan(board_id, plan_id, tier, updated_at) VALUES (?, 'pro', ?, ?)").run(owner.boardId, "enterprise", Date.now()),
    /CHECK/,
  );
  assert.throws(
    () => sqlite.prepare("INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, updated_at) VALUES (?, 'pro', 'premium', ?, ?)").run(owner.boardId, "enterprise", Date.now()),
    /CHECK/,
  );
  assert.throws(
    () => sqlite.prepare("INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, plan_code, updated_at) VALUES (?, 'pro', 'premium', 'premium', ?, ?)").run(owner.boardId, "premium", Date.now()),
    /CHECK/,
  );
  // Legacy 0054 row (tier = NULL, plan_tier = NULL, plan_code = NULL) normalizes legacy 'pro' -> 'standard'.
  sqlite.prepare("INSERT INTO board_plan(board_id, plan_id, updated_at) VALUES (?, 'pro', ?)").run(owner.boardId, Date.now());
  assert.equal((await boardPlanOverview(db, owner.boardId)).plan.id, "standard");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "standard");
  // 0055 tier = 'premium' takes precedence over legacy plan_id = 'pro' and normalizes -> 'pro'.
  sqlite.prepare("UPDATE board_plan SET tier = 'premium' WHERE board_id = ?").run(owner.boardId);
  assert.equal((await boardPlanOverview(db, owner.boardId)).plan.id, "pro");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");
  // 0073 plan_tier = 'apex' takes precedence over legacy tier = 'premium' and plan_id = 'pro'.
  sqlite.prepare("UPDATE board_plan SET plan_tier = 'apex' WHERE board_id = ?").run(owner.boardId);
  assert.equal((await boardPlanOverview(db, owner.boardId)).plan.id, "apex");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "apex");
  // 0086 plan_code takes precedence over all legacy columns.
  sqlite.prepare("UPDATE board_plan SET plan_code = 'pro' WHERE board_id = ?").run(owner.boardId);
  assert.equal((await boardPlanOverview(db, owner.boardId)).plan.id, "pro");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "pro");
  assert.throws(
    () => sqlite.prepare("INSERT INTO board_ai_usage(board_id, month, used_count, updated_at) VALUES (?, ?, ?, ?)").run(owner.boardId, "2026-13", 1, Date.now()),
    /CHECK/,
  );
  assert.throws(
    () => sqlite.prepare("INSERT INTO board_ai_usage(board_id, month, used_count, updated_at) VALUES (?, ?, ?, ?)").run(owner.boardId, "2026-00", 1, Date.now()),
    /CHECK/,
  );
  assert.throws(
    () => sqlite.prepare("INSERT INTO board_ai_usage(board_id, month, used_count, updated_at) VALUES (?, ?, ?, ?)").run(owner.boardId, "2026-06", -1, Date.now()),
    /CHECK/,
  );
});

test("プラン別リアルタイム音声時間ポリシー・秒数予約/精算/期限回収・AI利用枠の境界値とクエリ計画を検証する", async () => {
  assert.deepEqual(liveVoicePlanPolicy.free, { maxDurationSec: 180, monthlySecondsLimit: 180 });
  assert.deepEqual(liveVoicePlanPolicy.standard, { maxDurationSec: 180, monthlySecondsLimit: 180 });
  assert.deepEqual(liveVoicePlanPolicy.pro, { maxDurationSec: 300, monthlySecondsLimit: 900 });
  assert.deepEqual(liveVoicePlanPolicy.apex, { maxDurationSec: 600, monthlySecondsLimit: 2700 });
  assert.deepEqual(resolveLiveVoicePolicy("free"), { maxDurationSec: 180, monthlySecondsLimit: 180 });
  assert.deepEqual(resolveLiveVoicePolicy("standard"), { maxDurationSec: 180, monthlySecondsLimit: 180 });
  assert.deepEqual(resolveLiveVoicePolicy("pro"), { maxDurationSec: 300, monthlySecondsLimit: 900 });
  assert.deepEqual(resolveLiveVoicePolicy("apex"), { maxDurationSec: 600, monthlySecondsLimit: 2700 });
  assert.deepEqual(resolveLiveVoicePolicy("unknown"), { maxDurationSec: 180, monthlySecondsLimit: 180 });

  const { sqlite, db } = setup();
  const owner = await resolveActor(db, null, async () => "u");
  const now = new Date("2026-08-10T03:00:00Z");

  // 1) Weighted AI call reservation & release remain sound for text/intake callers.
  const tooSmall = resolveBoardPlan("free", { monthlyAiCallsLimit: 1 });
  assert.equal((await reserveAiCall(db, owner.boardId, now, tooSmall, 2)).ok, false);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyAiCalls, 0);

  const limit3 = resolveBoardPlan("free", { monthlyAiCallsLimit: 3 });
  const first = await reserveAiCall(db, owner.boardId, now, limit3, 2);
  assert.equal(first.ok, true);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyAiCalls, 2);
  assert.equal((await reserveAiCall(db, owner.boardId, now, limit3, 2)).ok, false);
  assert.equal((await reserveAiCall(db, owner.boardId, now, limit3, 1)).ok, true);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyAiCalls, 3);
  await releaseAiCall(db, owner.boardId, first.month, now, 2);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyAiCalls, 1);
  await releaseAiCall(db, owner.boardId, first.month, now, 2);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyAiCalls, 0);
  await assert.rejects(reserveAiCall(db, owner.boardId, now, limit3, 0), RangeError);
  await assert.rejects(reserveAiCall(db, owner.boardId, now, limit3, 11), RangeError);
  await assert.rejects(releaseAiCall(db, owner.boardId, first.month, now, 0), RangeError);

  // 2) Seconds-based live voice quota: reserve -> settle partial -> refund unused -> settle idempotent -> reclaim expired.
  const freePlan = resolveBoardPlan("free");
  const r1 = await reserveLiveSeconds(db, owner.boardId, now, freePlan);
  assert.equal(r1.ok, true);
  assert.equal(r1.reservedSeconds, 180);
  assert.equal(r1.remainingBeforeSec, 180);
  assert.equal(r1.month, "2026-08");
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyLiveSeconds, 180);

  // At 180/180, second reserve fails without mutating board_live_usage.
  const r2 = await reserveLiveSeconds(db, owner.boardId, now, freePlan);
  assert.equal(r2.ok, false);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyLiveSeconds, 180);

  // Attach a live_session row for r1 and concurrently double-settle with 45s actual -> refunds 135s ONCE (never double-refund).
  sqlite
    .prepare(
      "INSERT INTO live_session(id, user_id, board_id, expires_at, created_at, usage_month, reserved_seconds) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run("ls-1", "u", owner.boardId, now.getTime() + 20_000, now.getTime(), "2026-08", 180);
  await Promise.all([
    settleLiveSessionUsage(db, "ls-1", now.getTime() + 45_000, 45),
    settleLiveSessionUsage(db, "ls-1", now.getTime() + 45_000, 45),
  ]);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyLiveSeconds, 45);
  await settleLiveSessionUsage(db, "ls-1", now.getTime() + 46_000, 0);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyLiveSeconds, 45);

  // Concurrent reserveLiveSeconds at 45/180 lets ONLY ONE win 135s (never overshooting 180s).
  const [raceA, raceB] = await Promise.all([
    reserveLiveSeconds(db, owner.boardId, now, freePlan),
    reserveLiveSeconds(db, owner.boardId, now, freePlan),
  ]);
  assert.equal(Number(raceA.ok) + Number(raceB.ok), 1);
  const winner = raceA.ok ? raceA : raceB;
  assert.equal(winner.ok, true);
  if (winner.ok) assert.equal(winner.reservedSeconds, 135);
  assert.equal((await boardPlanOverview(db, owner.boardId, now)).usage.monthlyLiveSeconds, 180);

  // Expired unconsumed ticket (expires_at <= nowMs) is hidden on read & reclaimed permanently by reclaimExpiredLiveSessions.
  sqlite
    .prepare(
      "INSERT INTO live_session(id, user_id, board_id, expires_at, created_at, usage_month, reserved_seconds) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run("ls-exp", "u", owner.boardId, now.getTime() + 20_000, now.getTime(), "2026-08", 135);
  const afterExpiry = new Date(now.getTime() + 20_001);
  assert.equal((await boardPlanOverview(db, owner.boardId, afterExpiry)).usage.monthlyLiveSeconds, 45);
  await reclaimExpiredLiveSessions(db, owner.boardId, afterExpiry.getTime());
  const reclaimedRow = sqlite
    .prepare("SELECT actual_seconds, settled_at FROM live_session WHERE id = 'ls-exp'")
    .get() as { actual_seconds: number | null; settled_at: number | null };
  assert.equal(reclaimedRow.actual_seconds, 0);
  assert.ok(reclaimedRow.settled_at !== null);

  // Consumed session that crashed past lease_until (< expires_at when remaining < 20s) settles at full reserved_seconds.
  const rShort = await reserveLiveSeconds(db, owner.boardId, afterExpiry, resolveBoardPlan("free", { liveSessionMaxSeconds: 10 }));
  assert.equal(rShort.ok, true);
  assert.equal(rShort.reservedSeconds, 10);
  sqlite
    .prepare(
      "INSERT INTO live_session(id, user_id, board_id, expires_at, consumed_at, lease_until, created_at, usage_month, reserved_seconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run("ls-crash", "u", owner.boardId, afterExpiry.getTime() + 20_000, afterExpiry.getTime(), afterExpiry.getTime() + 10_000, afterExpiry.getTime(), "2026-08", 10);
  await reclaimExpiredLiveSessions(db, owner.boardId, afterExpiry.getTime() + 10_001);
  const crashedRow = sqlite
    .prepare("SELECT actual_seconds, settled_at FROM live_session WHERE id = 'ls-crash'")
    .get() as { actual_seconds: number | null; settled_at: number | null };
  assert.equal(crashedRow.actual_seconds, 10);
  assert.ok(crashedRow.settled_at !== null);
  assert.equal((await boardPlanOverview(db, owner.boardId, new Date(afterExpiry.getTime() + 10_001))).usage.monthlyLiveSeconds, 55);

  // releaseLiveSeconds ignores non-positive values and clamps cleanly at 0.
  await releaseLiveSeconds(db, owner.boardId, "2026-08", -1, afterExpiry);
  assert.equal((await boardPlanOverview(db, owner.boardId, new Date(afterExpiry.getTime() + 10_001))).usage.monthlyLiveSeconds, 55);
  await releaseLiveSeconds(db, owner.boardId, "2026-08", 1000, afterExpiry);
  assert.equal((await boardPlanOverview(db, owner.boardId, afterExpiry)).usage.monthlyLiveSeconds, 0);

  // 3) 0079 CHECK constraints on board_live_usage & live_session.
  assert.throws(
    () => sqlite.prepare("INSERT INTO board_live_usage(board_id, month, used_seconds, updated_at) VALUES (?, '2026-13', 1, 1)").run(owner.boardId),
    /CHECK/,
  );
  assert.throws(
    () => sqlite.prepare("INSERT INTO board_live_usage(board_id, month, used_seconds, updated_at) VALUES (?, '2026-08', -1, 1)").run(owner.boardId),
    /CHECK/,
  );

  // 4) boardPlanLiveUsageQuery uses indexed lookups with zero full table scans.
  const liveQuery = boardPlanLiveUsageQuery(db, owner.boardId, afterExpiry).toSQL();
  const planRows = sqlite
    .prepare("EXPLAIN QUERY PLAN " + liveQuery.sql)
    .all(...(liveQuery.params as (string | number | null)[])) as { detail: string }[];
  const planText = planRows.map((r) => r.detail).join("\n");
  assert.doesNotMatch(planText, /\bSCAN\b/i, `Unexpected SCAN in boardPlanLiveUsageQuery:\n${planText}`);
});
