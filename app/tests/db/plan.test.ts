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
  formatStorageBytes,
  jstMonth,
  planCatalog,
  planUsageStatus,
  resolveBoardPlan,
} from "../../src/server/plans/policy.ts";
import {
  boardPlanOverview,
  getBoardPlan,
  releaseAiCall,
  reserveAiCall,
  updateBoardPlan,
} from "../../src/server/plans/service.ts";
import { saveSchedule } from "../../src/server/schedules/service.ts";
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

test("既定プラン（無料）と Pro プランの上限値・表示変換・境界判定を検証する", () => {
  const free = resolveBoardPlan();
  assert.deepEqual(free, {
    id: "free",
    name: "無料",
    summary: planCatalog.free.summary,
    attachmentStorageLimitBytes: 50 * 1024 * 1024,
    monthlyAiCallsLimit: 30,
    activeScheduleLimit: 5,
    activeAgentLimit: 3,
  });
  const pro = resolveBoardPlan("pro");
  assert.deepEqual(pro, {
    id: "pro",
    name: "Pro",
    summary: planCatalog.pro.summary,
    attachmentStorageLimitBytes: 5 * 1024 * 1024 * 1024,
    monthlyAiCallsLimit: 1000,
    activeScheduleLimit: 50,
    activeAgentLimit: 20,
  });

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

  assert.equal(allowsCountAddition(3, 2, 1), true);
  assert.equal(allowsCountAddition(3, 3, 1), false);
  assert.equal(allowsCountAddition(3, 4, 0), true);
  assert.equal(allowsCountAddition(3, 4, -1), true);
  assert.equal(allowsCountAddition(null, 100, 1), true);

  assert.equal(formatStorageBytes(null), "未設定");
  assert.equal(formatStorageBytes(0), "0 バイト");
  assert.equal(formatStorageBytes(50 * 1024 * 1024), "50 MB");
  assert.equal(formatStorageBytes(5 * 1024 * 1024 * 1024), "5 GB");

  assert.equal(jstMonth(new Date("2026-03-31T14:59:59.999Z")), "2026-03");
  assert.equal(jstMonth(new Date("2026-03-31T15:00:00.000Z")), "2026-04");
  assert.equal(jstMonth(new Date("2026-12-31T15:00:00.000Z")), "2027-01");

  assert.deepEqual(planUsageStatus(0, 30), { remaining: 30, overBy: 0, percent: 0, state: "ok" });
  assert.deepEqual(planUsageStatus(23, 30), { remaining: 7, overBy: 0, percent: 77, state: "ok" });
  assert.deepEqual(planUsageStatus(24, 30), { remaining: 6, overBy: 0, percent: 80, state: "warning" });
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
    assert.throws(() => resolveBoardPlan("free", { activeScheduleLimit: invalid }), RangeError);
    assert.throws(() => resolveBoardPlan("free", { activeAgentLimit: invalid }), RangeError);
  }
  for (const [usage, added] of [[-1, 0], [0, Infinity], [0.5, 1], [0, -0.5]])
    assert.throws(() => allows(resolveBoardPlan(), usage, added), RangeError);
});

test("ボード所有者だけがプランを変更でき、AI・別ボード・停止中ユーザー・不正入力を拒否する", async (t) => {
  const { sqlite, db } = setup();
  t.after(() => sqlite.close());
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");
  assert.equal((await getBoardPlan(db, owner.boardId)).id, "free");

  const ai = await manage(db, owner, ["agents"], "POST", { name: "Codex" });
  assert.ok("id" in ai);
  const agentActor = { boardId: owner.boardId, agentId: ai.id };

  await assert.rejects(updateBoardPlan(db, agentActor, { planId: "pro" }), { status: 403 });
  await assert.rejects(updateBoardPlan(db, owner, { planId: "pro", boardId: other.boardId }), { status: 403 });
  await assert.rejects(updateBoardPlan(db, { boardId: other.boardId, userId: "u" }, { planId: "pro" }), { status: 403 });
  await assert.rejects(updateBoardPlan(db, owner, { planId: "invalid" }), { status: 400 });
  await assert.rejects(updateBoardPlan(db, owner, { planId: "pro", extra: true }), { status: 400 });

  const upgraded = await updateBoardPlan(db, owner, { planId: "pro", boardId: owner.boardId });
  assert.equal(upgraded.plan.id, "pro");
  assert.equal(upgraded.usage.activeAgents, 1);
  assert.equal((await getBoardPlan(db, other.boardId)).id, "free");

  sqlite.prepare("INSERT INTO user_restriction(user_id,kind,reason,since) VALUES('u','suspended','test',1)").run();
  await assert.rejects(updateBoardPlan(db, owner, { planId: "free" }), { status: 403 });
  sqlite.prepare("DELETE FROM user_restriction WHERE user_id='u'").run();

  const downgraded = await updateBoardPlan(db, owner, { planId: "free" });
  assert.equal(downgraded.plan.id, "free");
});

test("有効な AI エージェント上限を同時作成・削除・プラン変更・ダウングレードをまたいで強制する", async (t) => {
  const { sqlite, db } = setup();
  t.after(() => sqlite.close());
  const owner = await resolveActor(db, null, async () => "u");
  const other = await resolveActor(db, null, async () => "v");

  const a1 = await manage(db, owner, ["agents"], "POST", { name: "AI-1" });
  const a2 = await manage(db, owner, ["agents"], "POST", { name: "AI-2" });
  assert.ok("id" in a1 && "id" in a2);

  // Two concurrent creates when 1 slot remains: only one succeeds.
  const race = await Promise.allSettled([
    manage(db, owner, ["agents"], "POST", { name: "AI-3A" }),
    manage(db, owner, ["agents"], "POST", { name: "AI-3B" }),
  ]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(race.filter((r) => r.status === "rejected" && r.reason?.status === 429).length, 1);

  // Another board has its own quota.
  const foreign = await manage(db, other, ["agents"], "POST", { name: "Other-1" });
  assert.ok("id" in foreign);

  // Deleting an agent frees a slot on Free.
  await manage(db, owner, ["agents", a1.id], "DELETE", {});
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeAgents, 2);
  const a4 = await manage(db, owner, ["agents"], "POST", { name: "AI-4" });
  assert.ok("id" in a4);
  await assert.rejects(manage(db, owner, ["agents"], "POST", { name: "AI-5" }), { status: 429 });

  // Upgrading to Pro allows creating a 4th active agent.
  await updateBoardPlan(db, owner, { planId: "pro" });
  const a5 = await manage(db, owner, ["agents"], "POST", { name: "AI-5" });
  assert.ok("id" in a5);

  // Downgrading to Free preserves existing 4 active agents but blocks adding a 5th until under limit.
  const overview = await updateBoardPlan(db, owner, { planId: "free" });
  assert.equal(overview.usage.activeAgents, 4);
  await assert.rejects(manage(db, owner, ["agents"], "POST", { name: "AI-6" }), { status: 429 });
  await manage(db, owner, ["agents", a2.id], "DELETE", {});
  await assert.rejects(manage(db, owner, ["agents"], "POST", { name: "AI-6" }), { status: 429 });
  await manage(db, owner, ["agents", a4.id], "DELETE", {});
  const a6 = await manage(db, owner, ["agents"], "POST", { name: "AI-6" });
  assert.ok("id" in a6);
});

test("有効な定期タスク上限を作成・再開・停止・重複登録・ダウングレードで検証する", async (t) => {
  const { sqlite, db } = setup();
  t.after(() => sqlite.close());
  const owner = await resolveActor(db, null, async () => "u");
  const ai = await manage(db, owner, ["agents"], "POST", { name: "Runner" });
  assert.ok("id" in ai);
  const agentActor = { boardId: owner.boardId, agentId: ai.id };
  const makeInput = (n: number) => ({
    title: `定期タスク ${n}`,
    brief: { goal: `目的 ${n}`, work: `作業 ${n}`, done: `完了 ${n}` },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily" as const, hour: n, minute: 0 },
  });
  const base = new Date("2026-04-01T01:00:00Z");

  const created = [];
  for (let i = 1; i <= 5; i++) {
    created.push(await saveSchedule(db, agentActor, makeInput(i), new Date(base.getTime() + i * 1000)));
  }

  // Exact active duplicate still returns duplicate: true even at capacity.
  const dup = await saveSchedule(db, agentActor, makeInput(1), new Date(base.getTime() + 10_000));
  assert.equal(dup.id, created[0].id);
  assert.equal("duplicate" in dup && dup.duplicate, true);

  // 6th distinct schedule fails with 429 and creates zero orphan rows or tasks.
  const beforeSchedules = sqlite.prepare("SELECT count(*) AS n FROM schedule").get()?.n;
  const beforeTasks = sqlite.prepare("SELECT count(*) AS n FROM task").get()?.n;
  await assert.rejects(
    saveSchedule(db, agentActor, makeInput(6), new Date(base.getTime() + 11_000)),
    { status: 429 },
  );
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM schedule").get()?.n, beforeSchedules);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM task").get()?.n, beforeTasks);

  // Pausing one schedule frees a slot; creating 6th succeeds, resuming the paused one fails with 429.
  const paused = await saveSchedule(
    db,
    agentActor,
    { schedule_id: created[0].id, version: created[0].version, enabled: false },
    new Date(base.getTime() + 12_000),
  );
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.activeSchedules, 4);
  await saveSchedule(db, agentActor, makeInput(6), new Date(base.getTime() + 13_000));
  await assert.rejects(
    saveSchedule(
      db,
      agentActor,
      { schedule_id: paused.id, version: paused.version, enabled: true },
      new Date(base.getTime() + 14_000),
    ),
    { status: 429 },
  );
  // Stale version conflict still takes precedence as 409 over plan limit.
  await assert.rejects(
    saveSchedule(
      db,
      agentActor,
      { schedule_id: paused.id, version: created[0].version, enabled: true },
      new Date(base.getTime() + 15_000),
    ),
    { status: 409 },
  );

  // Upgrading to Pro allows resuming the paused schedule (total 6 active).
  await updateBoardPlan(db, owner, { planId: "pro" });
  const resumed = await saveSchedule(
    db,
    agentActor,
    { schedule_id: paused.id, version: paused.version, enabled: true },
    new Date(base.getTime() + 16_000),
  );
  assert.equal(resumed.enabled, true);

  // Downgrading back to Free keeps all 6 active schedules editable and pausable, while blocking new ones.
  const overview = await updateBoardPlan(db, owner, { planId: "free" });
  assert.equal(overview.usage.activeSchedules, 6);
  const edited = await saveSchedule(
    db,
    agentActor,
    { schedule_id: resumed.id, version: resumed.version, title: "編集後も維持" },
    new Date(base.getTime() + 17_000),
  );
  assert.equal(edited.title, "編集後も維持");
  await assert.rejects(
    saveSchedule(db, agentActor, makeInput(7), new Date(base.getTime() + 18_000)),
    { status: 429 },
  );
});

test("相棒 AI の月間上限を同時送信・失敗時返却・JST 月跨ぎ・自動振り分け・プラン変更で検証する", async (t) => {
  const { sqlite, db } = setup();
  t.after(() => sqlite.close());
  const owner = await resolveActor(db, null, async () => "u");
  const docs = await consentStatus(db, "u");
  await accept(db, "u", {
    subject: "u",
    confirmed: docs.map((d) => d.kind),
    ...Object.fromEntries(docs.map((d) => [d.kind, d.version])),
  });

  const marchEnd = new Date("2026-03-31T14:59:59.000Z"); // 2026-03-31 23:59:59 JST
  const aprilStart = new Date("2026-03-31T15:00:00.000Z"); // 2026-04-01 00:00:00 JST

  // Seed 29/30 used in 2026-03 on Free.
  sqlite
    .prepare("INSERT INTO board_ai_usage(board_id,month,used_count,updated_at) VALUES(?,?,29,1)")
    .run(owner.boardId, "2026-03");

  // Upstream failure refunds the reserved slot.
  const failing = fakeAskEnv("", true);
  await assert.rejects(
    askBoard(db, owner, { question: "状況は？", consent: true }, failing.env, undefined, undefined, undefined, undefined, marchEnd),
    { status: 502 },
  );
  assert.equal((await boardPlanOverview(db, owner.boardId, marchEnd)).usage.monthlyAiCalls, 29);

  // Two concurrent asks with 1 slot left: exactly 1 succeeds and 1 gets 429 without calling Gemini twice.
  const ok = fakeAskEnv("順調です。");
  const race = await Promise.allSettled([
    askBoard(db, owner, { question: "A", consent: true }, ok.env, undefined, undefined, undefined, undefined, marchEnd),
    askBoard(db, owner, { question: "B", consent: true }, ok.env, undefined, undefined, undefined, undefined, marchEnd),
  ]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(race.filter((r) => r.status === "rejected" && r.reason?.status === 429).length, 1);
  assert.equal(ok.calls(), 1);
  assert.equal((await boardPlanOverview(db, owner.boardId, marchEnd)).usage.monthlyAiCalls, 30);

  // JST month boundary resets usage for April.
  const aprilOk = fakeAskEnv("新月です。");
  const aprilReply = await askBoard(db, owner, { question: "今月は？", consent: true }, aprilOk.env, undefined, undefined, undefined, undefined, aprilStart);
  assert.equal("answer" in aprilReply && aprilReply.answer, "新月です。");
  assert.equal((await boardPlanOverview(db, owner.boardId, aprilStart)).usage.monthlyAiCalls, 1);

  // Upgrading Free -> Pro unlocks March immediately even at 30/30.
  await updateBoardPlan(db, owner, { planId: "pro" }, marchEnd);
  const proReply = await askBoard(db, owner, { question: "Pro で続行", consent: true }, ok.env, undefined, undefined, undefined, undefined, marchEnd);
  assert.equal("answer" in proReply && proReply.answer, "順調です。");
  assert.equal((await boardPlanOverview(db, owner.boardId, marchEnd)).usage.monthlyAiCalls, 31);

  // Downgrading back to Free while at 31/30 blocks further March calls.
  await updateBoardPlan(db, owner, { planId: "free" }, marchEnd);
  await assert.rejects(
    askBoard(db, owner, { question: "再び Free", consent: true }, ok.env, undefined, undefined, undefined, undefined, marchEnd),
    { status: 429 },
  );

  // Direct reserve/release test + runHayate skips Gemini cleanly when monthly limit is reached.
  const currentMonth = jstMonth(new Date());
  sqlite
    .prepare("INSERT INTO board_ai_usage(board_id,month,used_count,updated_at) VALUES(?,?,30,1) ON CONFLICT(board_id,month) DO UPDATE SET used_count=30")
    .run(owner.boardId, currentMonth);
  assert.equal((await reserveAiCall(db, owner.boardId)).ok, false);

  const ai = await manage(db, owner, ["agents"], "POST", { name: "Worker" });
  assert.ok("id" in ai);
  const worker = { boardId: owner.boardId, agentId: ai.id };
  for (let i = 0; i < 2; i++) {
    const done = await writeTask(db, worker, { title: "画面を修正", description: "UI調整" });
    await recordEvent(db, worker, done.id, "claim", {});
    await recordEvent(db, worker, done.id, "complete", { version: 1, message: "完了" });
  }
  const quick = await saveRequest(
    db,
    owner,
    { title: "画面を直す", quickText: "UI修正", autoAssign: true, requestId: crypto.randomUUID() },
    undefined,
    () => {},
  );
  let advisorCalled = 0;
  await runHayate(db, owner, quick.id, async () => {
    advisorCalled++;
    return { candidate: "c1" };
  });
  assert.equal(advisorCalled, 0);
  const decisionRow = sqlite.prepare("SELECT hayate_decision FROM task WHERE id=?").get(quick.id) as { hayate_decision: string };
  const decision = JSON.parse(decisionRow.hayate_decision);
  assert.equal(decision.gemini, "skipped");
  assert.match(decision.reason, /利用上限/);

  await releaseAiCall(db, owner.boardId, currentMonth);
  assert.equal((await boardPlanOverview(db, owner.boardId)).usage.monthlyAiCalls, 29);
});

test("ライブボードプランの添付保存容量を Web 添付と MCP 提出物で強制し、削除と Pro 変更で解放する", async (t) => {
  const { sqlite, db } = setup();
  t.after(() => sqlite.close());
  const owner = await resolveActor(db, null, async () => "u");
  const ai = await manage(db, owner, ["agents"], "POST", { name: "Builder" });
  assert.ok("id" in ai);
  const worker = { boardId: owner.boardId, agentId: ai.id };
  const created = await saveRequest(db, owner, { title: "添付上限", requestId: crypto.randomUUID() });
  await recordEvent(db, worker, created.id, "claim", {});

  const root = mkdtempSync(join(tmpdir(), "taka-plan-files-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bucket = localAttachments(root);

  // Fill the board right up to Free's 50 MiB limit minus 10 bytes using valid <= 512 KiB rows.
  const stageSeed = sqlite.prepare(
    "INSERT INTO attachment_cleanup(object_key,staged,due_at) VALUES(?,1,0)",
  );
  const insertSeed = sqlite.prepare(
    "INSERT INTO task_attachment(id,board_id,task_id,shared,delete_only,name,media,size,preview,object_key,sha256,migrate_after) VALUES(?,?,?,?,?,?,?,?,NULL,?,?,0)",
  );
  const chunk = 512 * 1024;
  let remaining = planCatalog.free.limits.attachmentStorageLimitBytes! - 10;
  let seq = 0;
  while (remaining > 0) {
    const part = Math.min(chunk, remaining);
    const id = crypto.randomUUID();
    const key = `attachments/${id}`;
    stageSeed.run(key);
    insertSeed.run(id, owner.boardId, created.id, 0, 0, `seed-${seq++}.html`, "text/html", part, key, "a".repeat(64));
    remaining -= part;
  }

  const req = () => new Request("https://taka.example.test", {
    method: "POST",
    headers: { "x-attachment-name": "report.html", "content-type": "text/html" },
    body: "<h1>over limit</h1>",
  });
  await assert.rejects(saveAttachment(db, owner, created.id, req(), bucket), { status: 413 });
  await assert.rejects(
    submitArtifact(db, worker, created.id, 1, "artifact.html", Buffer.from("<h1>over</h1>").toString("base64"), bucket),
    { status: 413 },
  );

  // Upgrading to Pro immediately permits both Web attachment and MCP artifact.
  await updateBoardPlan(db, owner, { planId: "pro" });
  const saved = await saveAttachment(db, owner, created.id, req(), bucket);
  const artifact = await submitArtifact(db, worker, created.id, 1, "artifact.html", Buffer.from("<h1>ok</h1>").toString("base64"), bucket);

  // Downgrading back to Free while over 50 MiB keeps read and delete working while blocking new uploads.
  const overview = await updateBoardPlan(db, owner, { planId: "free" });
  assert.ok(overview.usage.attachmentStorageBytes > planCatalog.free.limits.attachmentStorageLimitBytes!);
  assert.match(Buffer.from((await readAttachment(db, owner, created.id, saved.id, bucket)).bytes).toString(), /over limit/);
  await assert.rejects(saveAttachment(db, owner, created.id, req(), bucket), { status: 413 });
  await deleteAttachment(db, owner, created.id, saved.id, bucket);
  await deleteAttachment(db, owner, created.id, artifact.id, bucket);
});

test("DB 制約が不正なプラン ID・月形式・負の利用回数を拒否する", (t) => {
  const { sqlite } = setup();
  t.after(() => sqlite.close());
  sqlite.exec("INSERT INTO board(id,owner_id,created_at) VALUES('b1','u',1)");
  assert.throws(() => sqlite.exec("INSERT INTO board_plan(board_id,plan_id,updated_at) VALUES('b1','gold',1)"));
  assert.throws(() => sqlite.exec("INSERT INTO board_ai_usage(board_id,month,used_count,updated_at) VALUES('b1','2026-00',1,1)"));
  assert.throws(() => sqlite.exec("INSERT INTO board_ai_usage(board_id,month,used_count,updated_at) VALUES('b1','2026-13',1,1)"));
  assert.throws(() => sqlite.exec("INSERT INTO board_ai_usage(board_id,month,used_count,updated_at) VALUES('b1','2026-4',1,1)"));
  assert.throws(() => sqlite.exec("INSERT INTO board_ai_usage(board_id,month,used_count,updated_at) VALUES('b1','2026-04',-1,1)"));
});
