import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { checkAiUserLimit, type UserRateLimiter } from "../../src/server/ai-limit.ts";
import { Diagnostic } from "../../src/server/diagnostics.ts";
import { workerAdvisor } from "../../src/server/intake-runner/gemini-gateway.ts";
import { runHayate } from "../../src/server/intake-runner/runner.ts";
import { accept, consentStatus } from "../../src/server/legal.ts";
import { askBoard } from "../../src/server/tasks/ask.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import { detail, recordEvent, saveRequest, writeTask } from "../../src/server/tasks/service.ts";

function createPerUserLimiter(maxPerUser: number) {
  const counts = new Map<string, number>();
  const limiter: UserRateLimiter = {
    async limit({ key }) {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return { success: next <= maxPerUser };
    },
  };
  return { limiter, counts };
}

async function setupBoard() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,name TEXT,emailVerified INTEGER,createdAt TEXT); " +
      "CREATE TABLE session(userId TEXT); " +
      "INSERT INTO user VALUES('u','u@example.test','User U',1,'2026-01-01'),('v','v@example.test','User V',1,'2026-01-01')",
  );
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const acceptAll = async (userId: string) => {
    const docs = await consentStatus(db, userId);
    const terms = docs.find((d) => d.kind === "terms")!.version;
    const privacy = docs.find((d) => d.kind === "privacy")!.version;
    await accept(db, userId, { subject: userId, terms, privacy, confirmed: ["terms", "privacy"] });
  };
  await acceptAll("u");
  await acceptAll("v");
  const userU = await resolveActor(db, null, async () => "u");
  const userV = await resolveActor(db, null, async () => "v");
  return { sqlite, db, userU, userV };
}

test("checkAiUserLimit はユーザー単位で判定し、dev・prd の欠落・障害時はフェイルクローズする", async () => {
  assert.equal(await checkAiUserLimit({ TAKA_STAGE: "dev" }, "u"), "unavailable");
  assert.equal(await checkAiUserLimit({ TAKA_STAGE: "dev" }, ""), "unavailable");
  assert.equal(await checkAiUserLimit({ TAKA_STAGE: "dev" }, undefined), "unavailable");
  assert.equal(await checkAiUserLimit({ TAKA_STAGE: "prd" }, "u"), "unavailable");
  assert.equal(
    await checkAiUserLimit(
      {
        TAKA_STAGE: "prd",
        AI_LIMIT: {
          limit: async () => {
            throw new Error("binding down");
          },
        },
      },
      "u",
    ),
    "unavailable",
  );
  assert.equal(
    await checkAiUserLimit(
      {
        TAKA_STAGE: "prd",
        AI_LIMIT: { limit: async () => ({} as { success: boolean }) },
      },
      "u",
    ),
    "limited",
  );

  const { limiter, counts } = createPerUserLimiter(2);
  const prd = { TAKA_STAGE: "prd", AI_LIMIT: limiter };
  assert.equal(await checkAiUserLimit(prd, "u"), "allowed");
  assert.equal(await checkAiUserLimit(prd, "u"), "allowed");
  assert.equal(await checkAiUserLimit(prd, "u"), "limited");
  // Another user keeps an independent quota.
  assert.equal(await checkAiUserLimit(prd, "v"), "allowed");
  assert.equal(counts.get("u"), 3);
  assert.equal(counts.get("v"), 1);
  // Explicit limiter is also honored on dev, and missing userId still fails closed without calling AI_LIMIT.
  const devLimiter = createPerUserLimiter(1);
  assert.equal(await checkAiUserLimit({ TAKA_STAGE: "dev", AI_LIMIT: devLimiter.limiter }, ""), "unavailable");
  assert.equal(await checkAiUserLimit({ TAKA_STAGE: "prd", AI_LIMIT: devLimiter.limiter }, undefined), "unavailable");
  assert.equal(devLimiter.counts.size, 0);
  assert.equal(await checkAiUserLimit({ TAKA_STAGE: "dev", AI_LIMIT: devLimiter.limiter }, "u"), "allowed");
  assert.equal(await checkAiUserLimit({ TAKA_STAGE: "dev", AI_LIMIT: devLimiter.limiter }, "u"), "limited");
});

test("ハヤテの自由質問はユーザーごとにレート制限し、無効入力で消費せず別ユーザーへ影響しない", async (t) => {
  const { sqlite, db, userU, userV } = await setupBoard();
  t.after(() => sqlite.close());

  const { limiter, counts } = createPerUserLimiter(2);
  let gatewayCalls = 0;
  const env = {
    TAKA_STAGE: "prd",
    GEMINI_API_KEY: "test-only-gemini-key",
    INTAKE_GATEWAY: "taka-intake-prd",
    AI_LIMIT: limiter,
    AI: {
      gateway: () => ({
        run: async () => {
          gatewayCalls++;
          return Response.json({
            candidates: [{ finishReason: "STOP", content: { parts: [{ text: "回答" }] } }],
          });
        },
      }),
    },
  };
  const input = { question: "状況は？", consent: true };

  // Validation and permission errors must not consume the user's AI quota.
  await assert.rejects(askBoard(db, userU, { ...input, consent: false }, env), { status: 400 });
  await assert.rejects(askBoard(db, userU, { ...input, boardId: userV.boardId }, env), { status: 403 });
  assert.equal(counts.get("u"), undefined);
  assert.equal(gatewayCalls, 0);

  // User U succeeds up to the limit, then receives 429 without calling AI Gateway.
  assert.deepEqual(await askBoard(db, userU, input, env), { answer: "回答" });
  assert.deepEqual(await askBoard(db, userU, input, env), { answer: "回答" });
  assert.equal(gatewayCalls, 2);

  const limitedTrace = new Diagnostic("tasks");
  await assert.rejects(askBoard(db, userU, input, env, limitedTrace), { status: 429 });
  assert.equal(limitedTrace.reason, "AI_USER_RATE_LIMITED");
  assert.equal(gatewayCalls, 2);
  // Burst-limited requests must not consume the board's monthly plan quota.
  const usageU = sqlite.prepare("SELECT used_count FROM board_ai_usage WHERE board_id=?").get(userU.boardId) as {
    used_count: number;
  };
  assert.equal(usageU.used_count, 2);

  // User V is unaffected by User U's limit.
  assert.deepEqual(await askBoard(db, userV, input, env), { answer: "回答" });
  assert.equal(gatewayCalls, 3);

  // Missing or failing AI_LIMIT on prd fails closed with 503 and does not call AI Gateway.
  const unavailableTrace = new Diagnostic("tasks");
  await assert.rejects(
    askBoard(db, userV, input, { ...env, AI_LIMIT: undefined }, unavailableTrace),
    { status: 503 },
  );
  assert.equal(unavailableTrace.reason, "AI_LIMIT_UNAVAILABLE");
  assert.equal(gatewayCalls, 3);
});

test("ざっくり依頼の Gemini 確認も同一ユーザーの制限枠を共有し、超過時は見送り・別ユーザーは続行する", async (t) => {
  const { sqlite, db, userU, userV } = await setupBoard();
  t.after(() => sqlite.close());

  const seedHistory = async (owner: typeof userU) => {
    const created = await manage(db, owner, ["agents"], "POST", { name: "画面担当" });
    assert.ok("id" in created);
    const agentActor = { boardId: owner.boardId, agentId: created.id };
    for (let i = 0; i < 2; i++) {
      const done = await writeTask(db, agentActor, { title: `画面レイアウト修正 ${i}` });
      await recordEvent(db, agentActor, done.id, "claim", { assignedOnly: false });
      await recordEvent(db, agentActor, done.id, "complete", { version: 1, message: "完了" });
    }
    return created.id;
  };
  const agentU = await seedHistory(userU);
  const agentV = await seedHistory(userV);

  const { limiter } = createPerUserLimiter(1);
  let gatewayCalls = 0;
  const env = {
    TAKA_STAGE: "prd",
    GEMINI_API_KEY: "test-only-gemini-key",
    INTAKE_GATEWAY: "taka-intake-prd",
    AI_LIMIT: limiter,
    AI: {
      gateway: () => ({
        run: async () => {
          gatewayCalls++;
          return Response.json({
            candidates: [
              {
                finishReason: "STOP",
                content: {
                  parts: [{ text: JSON.stringify({ candidate: "c1", reason: "related_completions" }) }],
                },
              },
            ],
          });
        },
      }),
    },
  };

  // User U uses their 1 allowed AI call via Hayate chat first.
  const askEnv = {
    ...env,
    AI: {
      gateway: () => ({
        run: async () => {
          gatewayCalls++;
          return Response.json({
            candidates: [{ finishReason: "STOP", content: { parts: [{ text: "完了しました" }] } }],
          });
        },
      }),
    },
  };
  await askBoard(db, userU, { question: "確認して", consent: true }, askEnv);
  assert.equal(gatewayCalls, 1);

  // User U's subsequent quick request shares the same per-user quota and abstains without calling Gateway.
  const observed: string[] = [];
  const reqU = await saveRequest(
    db,
    userU,
    { requestId: crypto.randomUUID(), quickText: "画面のボタン位置を調整して", geminiBoardId: userU.boardId },
    undefined,
    () => {},
  );
  const advisorU = workerAdvisor(env, async (sample) => { observed.push(sample.result); }, { userId: "u" });
  assert.ok(advisorU);
  await runHayate(db, userU, reqU.id, advisorU);
  assert.equal(gatewayCalls, 1);
  assert.deepEqual(observed, ["user_rate_limit/OTHER"]);
  assert.equal((await detail(db, userU, reqU.id)).assignedAgentId, null);

  // User V still has their own quota and gets routed via Gemini.
  const reqV = await saveRequest(
    db,
    userV,
    { requestId: crypto.randomUUID(), quickText: "画面のボタン位置を調整して", geminiBoardId: userV.boardId },
    undefined,
    () => {},
  );
  const advisorV = workerAdvisor(env, async (sample) => { observed.push(sample.result); }, { userId: "v" });
  assert.ok(advisorV);
  await runHayate(db, userV, reqV.id, advisorV);
  assert.equal(gatewayCalls, 2);
  assert.equal((await detail(db, userV, reqV.id)).assignedAgentId, agentV);

  // Missing AI_LIMIT on prd fails closed for intake routing too.
  const missingObserved: string[] = [];
  const advisorMissing = workerAdvisor(
    { ...env, AI_LIMIT: undefined },
    async (sample) => { missingObserved.push(sample.result); },
    { userId: "u" },
  );
  assert.ok(advisorMissing);
  assert.equal(
    await advisorMissing({ topics: ["interface"], candidates: [{ alias: "c1", relatedCompletions: 2 }] }),
    undefined,
  );
  assert.deepEqual(missingObserved, ["limit_unavailable/OTHER"]);
  assert.equal(gatewayCalls, 2);
  assert.ok(agentU);
});
