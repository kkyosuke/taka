import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { eq } from "drizzle-orm";
import { migrateDomain } from "../../scripts/domain.ts";
import { liveGatewayModel } from "../../src/server/ai-usage.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { project } from "../../src/server/db/schema/board.ts";
import { liveSession } from "../../src/server/db/schema/live.ts";
import { userRestriction } from "../../src/server/db/schema/operations.ts";
import { boardAiUsage, boardLiveUsage } from "../../src/server/db/schema/plan.ts";
import { daily } from "../../src/server/db/schema/telemetry.ts";
import type { LiveGatewayEnv, LiveSocket } from "../../src/server/live/gateway.ts";
import {
  bridgeLiveSession,
  buildLiveSystemInstruction,
  handleLiveWebSocket,
  hasMeaningfulLiveServerActivity,
  LIVE_CLIENT_MAX_MESSAGE_BYTES,
  LIVE_MAX_CLIENT_BYTES_PER_SEC,
  LIVE_MAX_CLIENT_TEXT_TURNS,
  LIVE_MAX_CLIENT_TOTAL_BYTES,
  LIVE_MAX_GITHUB_TOOL_CALLS_PER_SESSION,
  LIVE_MAX_PENDING_BLOBS,
  LIVE_MAX_SESSION_TOTAL_TOKENS,
  LIVE_MAX_TOOL_CALLS_PER_BATCH,
  LIVE_MAX_TOOL_CALLS_PER_SESSION,
  liveWsPath,
  parseLiveClientMessage,
  type LiveRelayEnv,
} from "../../src/server/live/relay.ts";
import {
  createLiveSession,
  extractLiveTicket,
  LIVE_SESSION_INITIAL_IDLE_TIMEOUT_SEC,
  LIVE_SESSION_MAX_DURATION_SEC,
  LIVE_SESSION_TICKET_TTL_MS,
  LIVE_WS_SUBPROTOCOL,
  LIVE_WS_TICKET_PREFIX,
  releaseLiveSession,
  signLiveTicket,
  verifyLiveTicket,
} from "../../src/server/live/session.ts";
import { resolveBoardPlan } from "../../src/server/plans/policy.ts";
import { updateBoardPlan } from "../../src/server/plans/service.ts";
import { boardTools, selectHayateTools, withLiveWorkspace } from "../../src/server/tasks/hayate-tools.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { boardSnapshot, recordEvent, saveRequest } from "../../src/server/tasks/service.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";
import { akane, hayate, nagi } from "../../src/ui/companions.ts";

const fakeSecret = "v".repeat(32);
const fakeAig = "test-aig-" + "1".repeat(12);
const fakeKey = "test-key-" + "1".repeat(12);

const liveEnv: LiveGatewayEnv = {
  TAKA_STAGE: "dev",
  INTAKE_GATEWAY: "taka-intake-dev",
  CLOUDFLARE_ACCOUNT_ID: "b".repeat(32),
  AI_GATEWAY_TOKEN: fakeAig,
  GEMINI_API_KEY: fakeKey,
  AI_LIMIT: { limit: async () => ({ success: true }) },
};

async function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'), ('v','v@example.test')",
  );
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = (id: string) => resolveActor(db, null, async () => id);
  const actor = await owner("u");
  const other = await owner("v");
  return { db, actor, other, sqlite };
}

type FakeSocket = LiveSocket & {
  sent: Record<string, unknown>[];
  closed: boolean;
  closeCode?: number;
  binaryType?: string;
  binaryTypeAtAccept?: string;
  emitMessage(data: unknown): void;
  emitClose(code?: number): void;
  emitError(): void;
  accept(): void;
  accepted: boolean;
};

function makeFakeSocket(): FakeSocket {
  const listeners = {
    message: [] as ((ev: { data: string | ArrayBuffer | Uint8Array | Blob }) => void)[],
    close: [] as ((ev: { code?: number; reason?: string }) => void)[],
    error: [] as (() => void)[],
  };
  const socket: FakeSocket = {
    binaryType: "blob",
    sent: [],
    closed: false,
    accepted: false,
    accept() {
      socket.binaryTypeAtAccept = socket.binaryType;
      socket.accepted = true;
    },
    send(data: string) {
      socket.sent.push(JSON.parse(data) as Record<string, unknown>);
    },
    close(code?: number) {
      socket.closed = true;
      socket.closeCode = code;
    },
    addEventListener(type: "message" | "close" | "error", listener: (ev: never) => void) {
      listeners[type].push(listener as never);
    },
    emitMessage(data: unknown) {
      const payload =
        typeof data === "string" ||
        data instanceof Uint8Array ||
        data instanceof ArrayBuffer ||
        data instanceof Blob
          ? data
          : JSON.stringify(data);
      for (const fn of listeners.message) fn({ data: payload });
    },
    emitClose(code = 1000) {
      socket.closed = true;
      for (const fn of listeners.close) fn({ code });
    },
    emitError() {
      for (const fn of listeners.error) fn();
    },
  };
  return socket;
}

test("Live セッションチケットの署名と検証は改ざん・期限切れ・相棒声不一致・URL クエリ持ち込みを拒否する", () => {
  assert.equal(LIVE_SESSION_TICKET_TTL_MS, 20_000);
  const now = 1_750_000_000_000;
  for (const companion of [hayate, nagi, akane]) {
    const token = signLiveTicket(
      {
        sid: "sid-1",
        uid: "u",
        bid: "b-1",
        cid: companion.id,
        vp: companion.voice.preset,
        sc: "Todo",
        gh: false,
        dur: 60,
        exp: now + LIVE_SESSION_TICKET_TTL_MS,
      },
      fakeSecret,
    );
    const verified = verifyLiveTicket(token, fakeSecret, now);
    assert.ok(verified);
    assert.equal(verified.cid, companion.id);
    assert.equal(verified.vp, companion.voice.preset);
    assert.equal(verified.dur, 60);
  }

  const valid = signLiveTicket(
    {
      sid: "sid-2",
      uid: "u",
      bid: "b-1",
      cid: "nagi",
      vp: "Achernar",
      gh: true,
      dur: 120,
      exp: now + LIVE_SESSION_TICKET_TTL_MS,
    },
    fakeSecret,
  );
  // Expiry boundary & far-future forgery (60s old TTL must now be rejected).
  assert.equal(verifyLiveTicket(valid, fakeSecret, now + LIVE_SESSION_TICKET_TTL_MS), undefined);
  assert.equal(verifyLiveTicket(valid, fakeSecret, now - 60_000), undefined);
  const tooLongTtl = signLiveTicket(
    {
      sid: "sid-long",
      uid: "u",
      bid: "b-1",
      cid: "hayate",
      vp: "Puck",
      gh: false,
      dur: 60,
      exp: now + 60_000,
    },
    fakeSecret,
  );
  assert.equal(verifyLiveTicket(tooLongTtl, fakeSecret, now), undefined);
  // Wrong secret & tampered signature.
  assert.equal(verifyLiveTicket(valid, "w".repeat(32), now), undefined);
  assert.equal(verifyLiveTicket(valid.slice(0, -2) + "xx", fakeSecret, now), undefined);
  assert.equal(verifyLiveTicket("not-a-ticket", fakeSecret, now), undefined);
  assert.equal(verifyLiveTicket(valid, "short", now), undefined);

  // Out-of-range or non-integer duration in signed ticket is rejected.
  for (const badDur of [0, -10, LIVE_SESSION_MAX_DURATION_SEC + 1, 60.5]) {
    const badDurToken = signLiveTicket(
      {
        sid: "sid-dur",
        uid: "u",
        bid: "b-1",
        cid: "hayate",
        vp: "Puck",
        gh: false,
        dur: badDur,
        exp: now + 10_000,
      },
      fakeSecret,
    );
    assert.equal(verifyLiveTicket(badDurToken, fakeSecret, now), undefined);
  }

  // Voice preset tampered relative to companion catalog is rejected even with valid signature.
  const mismatched = signLiveTicket(
    {
      sid: "sid-3",
      uid: "u",
      bid: "b-1",
      cid: "nagi",
      vp: "Puck",
      gh: false,
      dur: 60,
      exp: now + 10_000,
    },
    fakeSecret,
  );
  assert.equal(verifyLiveTicket(mismatched, fakeSecret, now), undefined);

  // A short-lived ticket issued before a voice change must not override the new catalog.
  for (const [cid, vp] of [["nagi","Charon"],["akane","Aoede"]] as const) {
    const old = signLiveTicket({ sid:"old", uid:"u", bid:"b-1", cid, vp, gh:false, dur:60, exp:now+10_000 }, fakeSecret);
    assert.equal(verifyLiveTicket(old, fakeSecret, now), undefined);
  }

  const invalidScreen = signLiveTicket(
    {
      sid: "sid-4",
      uid: "u",
      bid: "b-1",
      cid: "hayate",
      vp: "Puck",
      sc: "UnknownScreen",
      gh: false,
      dur: 60,
      exp: now + 10_000,
    },
    fakeSecret,
  );
  assert.equal(verifyLiveTicket(invalidScreen, fakeSecret, now), undefined);

  // Sec-WebSocket-Protocol extraction: accepts strict protocol pair, rejects URL query & malformed headers.
  assert.equal(
    extractLiveTicket(
      new Request(`https://taka.example.test${liveWsPath}`, {
        headers: { "Sec-WebSocket-Protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}${valid}` },
      }),
    ),
    valid,
  );
  assert.equal(
    extractLiveTicket(
      new Request(`https://taka.example.test${liveWsPath}`, {
        headers: { "Sec-WebSocket-Protocol": `${LIVE_WS_TICKET_PREFIX}${valid}, ${LIVE_WS_SUBPROTOCOL}` },
      }),
    ),
    valid,
  );
  // Query parameter ?ticket= is strictly rejected even alongside a valid header.
  assert.equal(
    extractLiveTicket(new Request(`https://taka.example.test${liveWsPath}?ticket=${valid}`)),
    undefined,
  );
  assert.equal(
    extractLiveTicket(
      new Request(`https://taka.example.test${liveWsPath}?ticket=${valid}`, {
        headers: { "Sec-WebSocket-Protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}${valid}` },
      }),
    ),
    undefined,
  );
  // Malformed subprotocol combinations are rejected.
  assert.equal(
    extractLiveTicket(
      new Request(`https://taka.example.test${liveWsPath}`, {
        headers: { "Sec-WebSocket-Protocol": `${LIVE_WS_TICKET_PREFIX}${valid}` },
      }),
    ),
    undefined,
  );
  assert.equal(
    extractLiveTicket(
      new Request(`https://taka.example.test${liveWsPath}`, {
        headers: { "Sec-WebSocket-Protocol": `other.v1, ${LIVE_WS_TICKET_PREFIX}${valid}` },
      }),
    ),
    undefined,
  );
  assert.equal(
    extractLiveTicket(
      new Request(`https://taka.example.test${liveWsPath}`, {
        headers: {
          "Sec-WebSocket-Protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}${valid}, extra`,
        },
      }),
    ),
    undefined,
  );
  assert.equal(
    extractLiveTicket(
      new Request(`https://taka.example.test${liveWsPath}`, {
        headers: { "Sec-WebSocket-Protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}` },
      }),
    ),
    undefined,
  );
});

test("createLiveSession は認証・同意・相棒声正本・プロジェクト権限・レートとプラン別月間音声時間枠を検証する", async (t) => {
  const { db, actor, other } = await fixture(t);
  const ownedProject = await saveProject(db, actor, { name: "音声テストPJ", color: "#205bda" });
  const otherProject = await saveProject(db, other, { name: "他人のPJ", color: "#205bda" });
  const baseTime = new Date("2026-08-10T03:00:00.000Z");

  // Free plan board snapshot exposes 180s/session & 180s/month policy.
  assert.deepEqual((await boardSnapshot(db, actor, baseTime)).liveVoicePolicy, {
    maxDurationSec: 180,
    monthlyLimitSec: 180,
    usedSec: 0,
    remainingSec: 180,
  });

  // Companion voice preset and plan duration (Free = 180s/session, 180s/month) are resolved server-side.
  const nagiGrant = await createLiveSession(
    db,
    actor,
    { consent: true, boardId: actor.boardId, companion: "nagi", projectId: ownedProject.id, screen: "Todo", workspace: true },
    liveEnv,
    fakeSecret,
    undefined,
    undefined,
    undefined,
    baseTime,
  );
  assert.equal(nagiGrant.wsPath, liveWsPath);
  assert.equal(nagiGrant.companion.id, "nagi");
  assert.equal(nagiGrant.companion.voicePreset, "Achernar");
  assert.equal(nagiGrant.maxDurationSec, 180);
  assert.equal(nagiGrant.monthlyLimitSec, 180);
  assert.equal(nagiGrant.remainingSec, 180);
  const decoded = verifyLiveTicket(nagiGrant.ticket, fakeSecret, baseTime.getTime());
  assert.ok(decoded);
  assert.equal(decoded.vp, "Achernar");
  assert.equal(decoded.pid, ownedProject.id);
  assert.equal(decoded.workspace, true);
  assert.equal(decoded.dur, 180);
  await assert.rejects(createLiveSession(db, actor, { consent: true, workspace: "true" }, liveEnv, fakeSecret), { status: 400 });

  // Live voice uses board_live_usage (seconds), NOT board_ai_usage (text calls).
  const aiRows = await db.select().from(boardAiUsage).where(eq(boardAiUsage.boardId, actor.boardId));
  assert.equal(aiRows.length, 0);
  const [liveAfterFirst] = await db.select().from(boardLiveUsage).where(eq(boardLiveUsage.boardId, actor.boardId));
  assert.equal(liveAfterFirst?.usedSeconds, 180);

  // While the Free ticket holds all 180s unconsumed, a simultaneous second ticket is rejected with 429 (no parallel bypass).
  await assert.rejects(
    createLiveSession(db, actor, { consent: true }, liveEnv, fakeSecret, undefined, undefined, undefined, baseTime),
    (err: unknown) => err instanceof TaskError && err.status === 429,
  );

  // Settling the first session after 42s refunds 138s cleanly, so the next session gets capped to remaining 138s.
  await releaseLiveSession(db, nagiGrant.sessionId, baseTime.getTime() + 42_000, { actualSeconds: 42 });
  assert.deepEqual((await boardSnapshot(db, actor, new Date(baseTime.getTime() + 42_000))).liveVoicePolicy, {
    maxDurationSec: 180,
    monthlyLimitSec: 180,
    usedSec: 42,
    remainingSec: 138,
  });

  // Unknown companion falls back safely to default hayate (Puck) and reserves the remaining 138s.
  const fallbackGrant = await createLiveSession(
    db,
    actor,
    { consent: true, companion: "unknown-id" },
    liveEnv,
    fakeSecret,
    undefined,
    undefined,
    undefined,
    new Date(baseTime.getTime() + 43_000),
  );
  assert.equal(fallbackGrant.companion.id, "hayate");
  assert.equal(fallbackGrant.companion.voicePreset, "Puck");
  assert.equal(fallbackGrant.maxDurationSec, 138);
  assert.equal(fallbackGrant.remainingSec, 138);
  assert.equal(verifyLiveTicket(fallbackGrant.ticket, fakeSecret, baseTime.getTime() + 43_000)?.dur, 138);

  // If the second ticket expires unconsumed (past 20s TTL), boardSnapshot immediately reflects 42s used,
  // and issuing a new ticket reclaims the expired reservation cleanly.
  const afterTtl = new Date(baseTime.getTime() + 43_000 + LIVE_SESSION_TICKET_TTL_MS + 1);
  assert.deepEqual((await boardSnapshot(db, actor, afterTtl)).liveVoicePolicy, {
    maxDurationSec: 180,
    monthlyLimitSec: 180,
    usedSec: 42,
    remainingSec: 138,
  });
  const thirdGrant = await createLiveSession(
    db,
    actor,
    { consent: true },
    liveEnv,
    fakeSecret,
    undefined,
    undefined,
    undefined,
    afterTtl,
  );
  assert.equal(thirdGrant.maxDurationSec, 138);
  // Settle thirdGrant consuming all remaining 138s (total 180/180).
  await releaseLiveSession(db, thirdGrant.sessionId, afterTtl.getTime() + 138_000, { actualSeconds: 138 });
  assert.deepEqual((await boardSnapshot(db, actor, new Date(afterTtl.getTime() + 138_000))).liveVoicePolicy, {
    maxDurationSec: 180,
    monthlyLimitSec: 180,
    usedSec: 180,
    remainingSec: 0,
  });

  // Exhausted monthly quota (180/180) rejects with 429 without altering usage.
  await assert.rejects(
    createLiveSession(db, actor, { consent: true }, liveEnv, fakeSecret, undefined, undefined, undefined, new Date(afterTtl.getTime() + 139_000)),
    (err: unknown) => err instanceof TaskError && err.status === 429,
  );
  const [liveAfterExhausted] = await db.select().from(boardLiveUsage).where(eq(boardLiveUsage.boardId, actor.boardId));
  assert.equal(liveAfterExhausted?.usedSeconds, 180);

  // Client cannot inject arbitrary voicePreset field.
  await assert.rejects(
    createLiveSession(
      db,
      actor,
      { consent: true, companion: "hayate", voicePreset: "Zephyr" },
      liveEnv,
      fakeSecret,
    ),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );

  // Missing consent, wrong boardId, unauthenticated actor, foreign project.
  await assert.rejects(
    createLiveSession(db, actor, { consent: false }, liveEnv, fakeSecret),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  await assert.rejects(
    createLiveSession(db, actor, { consent: true, boardId: other.boardId }, liveEnv, fakeSecret),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    createLiveSession(db, { boardId: actor.boardId, agentId: "agent-1" }, { consent: true }, liveEnv, fakeSecret),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    createLiveSession(db, actor, { consent: true, projectId: otherProject.id }, liveEnv, fakeSecret),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );

  // Unconfigured gateway / missing secret / rate limited / missing limiter.
  await assert.rejects(
    createLiveSession(db, actor, { consent: true }, { ...liveEnv, AI_GATEWAY_TOKEN: undefined }, fakeSecret),
    (err: unknown) => err instanceof TaskError && err.status === 503,
  );
  await assert.rejects(
    createLiveSession(db, actor, { consent: true }, liveEnv, "short"),
    (err: unknown) => err instanceof TaskError && err.status === 503,
  );
  await assert.rejects(
    createLiveSession(
      db,
      actor,
      { consent: true },
      { ...liveEnv, AI_LIMIT: { limit: async () => ({ success: false }) } },
      fakeSecret,
    ),
    (err: unknown) => err instanceof TaskError && err.status === 429,
  );
  await assert.rejects(
    createLiveSession(db, actor, { consent: true }, { ...liveEnv, AI_LIMIT: undefined }, fakeSecret),
    (err: unknown) => err instanceof TaskError && err.status === 503,
  );

  // Standard plan -> keeps 180s/session & 180s/month trial limit (180s already used -> 0 remaining, 429).
  const tPro = new Date(afterTtl.getTime() + 140_000);
  await updateBoardPlan(db, actor, { planId: "standard" }, tPro);
  assert.deepEqual((await boardSnapshot(db, actor, tPro)).liveVoicePolicy, {
    maxDurationSec: 180,
    monthlyLimitSec: 180,
    usedSec: 180,
    remainingSec: 0,
  });
  await assert.rejects(
    createLiveSession(db, actor, { consent: true }, liveEnv, fakeSecret, undefined, undefined, undefined, tPro),
    (err: unknown) => err instanceof TaskError && err.status === 429,
  );

  // Pro plan -> 300s/session & 900s/month (180s already used -> 720s remaining).
  await updateBoardPlan(db, actor, { planId: "pro" }, tPro);
  assert.deepEqual((await boardSnapshot(db, actor, tPro)).liveVoicePolicy, {
    maxDurationSec: 300,
    monthlyLimitSec: 900,
    usedSec: 180,
    remainingSec: 720,
  });
  const proGrant = await createLiveSession(db, actor, { consent: true }, liveEnv, fakeSecret, undefined, undefined, undefined, tPro);
  assert.equal(proGrant.maxDurationSec, 300);
  assert.equal(proGrant.monthlyLimitSec, 900);
  assert.equal(proGrant.remainingSec, 720);
  assert.equal(verifyLiveTicket(proGrant.ticket, fakeSecret, tPro.getTime())?.dur, 300);
  await releaseLiveSession(db, proGrant.sessionId, tPro.getTime() + 1000, { actualSeconds: 0 });

  // Apex -> 600s/session & 2700s/month (180s used -> 2520s remaining).
  await updateBoardPlan(db, actor, { planId: "apex" }, tPro);
  assert.deepEqual((await boardSnapshot(db, actor, tPro)).liveVoicePolicy, {
    maxDurationSec: 600,
    monthlyLimitSec: 2700,
    usedSec: 180,
    remainingSec: 2520,
  });
  const apexGrant = await createLiveSession(db, actor, { consent: true }, liveEnv, fakeSecret, undefined, undefined, undefined, tPro);
  assert.equal(apexGrant.maxDurationSec, 600);
  assert.equal(apexGrant.monthlyLimitSec, 2700);
  assert.equal(verifyLiveTicket(apexGrant.ticket, fakeSecret, tPro.getTime())?.dur, 600);
  // Consume 200s on Apex (total 380s used), then downgrade to Free (180s limit) -> over limit (0 remaining), blocked 429.
  await releaseLiveSession(db, apexGrant.sessionId, tPro.getTime() + 200_000, { actualSeconds: 200 });
  await updateBoardPlan(db, actor, { planId: "free" }, tPro);
  assert.deepEqual((await boardSnapshot(db, actor, tPro)).liveVoicePolicy, {
    maxDurationSec: 180,
    monthlyLimitSec: 180,
    usedSec: 380,
    remainingSec: 0,
  });
  await assert.rejects(
    createLiveSession(db, actor, { consent: true }, liveEnv, fakeSecret, undefined, undefined, undefined, tPro),
    (err: unknown) => err instanceof TaskError && err.status === 429,
  );

  // Next JST month resets cleanly to 0/180 on Free.
  const nextMonth = new Date("2026-08-31T15:00:00.000Z"); // 2026-09-01 00:00:00 JST
  assert.deepEqual((await boardSnapshot(db, actor, nextMonth)).liveVoicePolicy, {
    maxDurationSec: 180,
    monthlyLimitSec: 180,
    usedSec: 0,
    remainingSec: 180,
  });
  const sepGrant = await createLiveSession(db, actor, { consent: true }, liveEnv, fakeSecret, undefined, undefined, undefined, nextMonth);
  assert.equal(sepGrant.maxDurationSec, 180);
});

test("bridgeLiveSession は相棒音声で初期化し、双方向音声・ツール実行・割り込み・上限終了を安全に中継する", async (t) => {
  const { db, actor } = await fixture(t);
  await saveRequest(db, actor, { title: "ログイン画面の修正", description: "詳細", requestId: crypto.randomUUID() });

  const client = makeFakeSocket();
  const upstream = makeFakeSocket();
  const toolsProfile = selectHayateTools();
  const executeTool = boardTools(db, actor, new Date("2026-12-25T09:00:00+09:00"), "sid-live");
  let finishedSummary: { outcome: string; elapsedMs: number; usage?: { input: number; output: number } } | undefined;

  const session = bridgeLiveSession({
    client,
    upstream,
    ticket: {
      sid: "sid-live",
      uid: actor.userId!,
      bid: actor.boardId,
      cid: "nagi",
      vp: "Achernar",
      sc: "Todo",
      gh: false,
      dur: 60,
      exp: Date.now() + 60_000,
    },
    model: liveGatewayModel,
    toolsProfile,
    executeTool,
    idleTimeoutMs: 30_000,
    onFinish(summary) {
      finishedSummary = summary;
    },
  });

  // Setup sent with Nagi's Achernar voice, audio modality, BLOCKING tools, and transcriptions.
  assert.equal(upstream.sent.length, 1);
  const setup = (upstream.sent[0] as { setup: Record<string, unknown> }).setup;
  assert.equal(setup.model, `models/${liveGatewayModel}`);
  assert.deepEqual(
    (setup.generationConfig as { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } } })
      .speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    "Achernar",
  );
  const toolDecls = (setup.tools as Array<{ functionDeclarations: Array<{ behavior?: string }> }>)[0]
    .functionDeclarations;
  assert.ok(toolDecls.length > 0);
  assert.equal(toolDecls.every((d) => d.behavior === "BLOCKING"), true);
  assert.deepEqual(setup.inputAudioTranscription, {});
  assert.deepEqual(setup.outputAudioTranscription, {});

  // Audio sent before setupComplete is dropped safely.
  client.emitMessage({ type: "audio", data: "AAAA" });
  assert.equal(upstream.sent.length, 1);

  // Complete setup -> client receives ready with companion voice metadata & ticket's plan duration.
  upstream.emitMessage({ setupComplete: {} });
  assert.equal(client.sent[0].type, "ready");
  assert.equal((client.sent[0].companion as { voicePreset: string }).voicePreset, "Achernar");
  assert.equal(client.sent[0].maxDurationSec, 60);

  // Audio chunk after ready is relayed to upstream as 16kHz PCM via realtimeInput.audio.
  client.emitMessage({ type: "audio", data: "AQIDBA==" });
  assert.equal(upstream.sent.length, 2);
  assert.deepEqual(upstream.sent[1], {
    realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data: "AQIDBA==" } },
  });

  // Text input after ready is relayed via realtimeInput.text.
  client.emitMessage({ type: "text", text: "今日の予定は？" });
  assert.deepEqual(upstream.sent[2], { realtimeInput: { text: "今日の予定は？" } });

  // Tool calls: allowed search_tasks, allowed propose_task, and disallowed tool.
  upstream.emitMessage({
    toolCall: {
      functionCalls: [
        { id: "c1", name: "search_tasks", args: { keyword: "ログイン" } },
        { id: "c2", name: "propose_task", args: { title: "認証テスト追加", description: "失敗ケースを追加する" } },
        { id: "c3", name: "list_github_reviews", args: {} },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 30));

  const toolResultFrames = client.sent.filter((f) => f.type === "result");
  assert.equal(toolResultFrames.length, 2);
  assert.equal((toolResultFrames[0].result as { view: { total: number } }).view.total, 1);
  assert.equal((toolResultFrames[1].result as { tool: string; title: string }).tool, "propose_task");

  const toolResponseFrame = upstream.sent.find((f) => "toolResponse" in f) as {
    toolResponse: { functionResponses: { id: string; name: string; response: Record<string, unknown> }[] };
  };
  assert.ok(toolResponseFrame);
  assert.equal(toolResponseFrame.toolResponse.functionResponses.length, 3);
  assert.deepEqual(toolResponseFrame.toolResponse.functionResponses[1].response, {
    displayed: true,
    requiresUserConfirmation: true,
  });
  assert.deepEqual(toolResponseFrame.toolResponse.functionResponses[2].response, {
    error: "tool_not_allowed",
  });

  // Server content (transcripts, audio, interrupted, turnComplete, usage).
  upstream.emitMessage({
    serverContent: {
      inputTranscription: { text: "ログインの件どうなってる？" },
      outputTranscription: { text: "ログイン画面の修正が1件あります。" },
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "////" } }] },
      interrupted: true,
      turnComplete: true,
    },
  });
  upstream.emitMessage({ usageMetadata: { promptTokenCount: 80, responseTokenCount: 35 } });

  assert.ok(client.sent.some((f) => f.type === "interrupted"));
  assert.ok(client.sent.some((f) => f.type === "inputTranscript" && f.text === "ログインの件どうなってる？"));
  assert.ok(client.sent.some((f) => f.type === "outputTranscript" && f.text === "ログイン画面の修正が1件あります。"));
  assert.ok(client.sent.some((f) => f.type === "audio" && f.data === "////"));
  assert.ok(client.sent.some((f) => f.type === "turnComplete"));

  client.emitMessage({ type: "close" });
  assert.equal(session.isClosed(), true);
  assert.equal(upstream.closed, true);
  assert.equal(client.closed, true);
  assert.equal(finishedSummary?.outcome, "client_close");
  assert.deepEqual(finishedSummary?.usage, { input: 80, output: 35 });

  // Upstream close before setupComplete notifies client with LIVE_UPSTREAM_REJECTED error.
  const rejectedClient = makeFakeSocket();
  const rejectedUpstream = makeFakeSocket();
  let rejectedOutcome = "";
  bridgeLiveSession({
    client: rejectedClient,
    upstream: rejectedUpstream,
    ticket: { sid: "s-rej", uid: actor.userId!, bid: actor.boardId, cid: "hayate", vp: "Puck", gh: false, dur: 60, exp: Date.now() + 60_000 },
    model: liveGatewayModel,
    toolsProfile,
    executeTool,
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
    onFinish(s) {
      rejectedOutcome = s.outcome;
    },
  });
  rejectedUpstream.emitClose(1007);
  assert.equal(rejectedOutcome, "upstream_closed_before_setup_1007");
  assert.ok(rejectedClient.sent.some((f) => f.type === "error" && f.code === "LIVE_UPSTREAM_REJECTED"));

  // Upstream JSON error envelope before setupComplete fails fast with LIVE_UPSTREAM_REJECTED.
  const errClient = makeFakeSocket();
  const errUpstream = makeFakeSocket();
  let errOutcome = "";
  bridgeLiveSession({
    client: errClient,
    upstream: errUpstream,
    ticket: { sid: "s-err", uid: actor.userId!, bid: actor.boardId, cid: "hayate", vp: "Puck", gh: false, dur: 60, exp: Date.now() + 60_000 },
    model: liveGatewayModel,
    toolsProfile,
    executeTool,
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
    onFinish(s) {
      errOutcome = s.outcome;
    },
  });
  errUpstream.emitMessage(new Blob([JSON.stringify({ success: false, errors: [{ code: 2003, message: "secret" }] })]));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(errOutcome, "upstream_rejected_2003");
  assert.ok(errClient.sent.some((f) => f.type === "error" && f.code === "LIVE_UPSTREAM_REJECTED"));

  // Workers compat >= 2026-03-17 Blob frames from upstream and client preserve strict order.
  const blobClient = makeFakeSocket();
  const blobUpstream = makeFakeSocket();
  bridgeLiveSession({
    client: blobClient,
    upstream: blobUpstream,
    ticket: { sid: "s-blob", uid: actor.userId!, bid: actor.boardId, cid: "hayate", vp: "Puck", gh: false, dur: 60, exp: Date.now() + 60_000 },
    model: liveGatewayModel,
    toolsProfile,
    executeTool,
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
  });
  blobUpstream.emitMessage(new Blob([JSON.stringify({ setupComplete: {} })]));
  blobUpstream.emitMessage(
    new Blob([
      JSON.stringify({
        serverContent: {
          outputTranscription: { text: "はい、確認しました。" },
          modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQID" } }] },
          turnComplete: true,
        },
      }),
    ]),
  );
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(blobClient.sent[0]?.type, "ready");
  assert.ok(blobClient.sent.some((f) => f.type === "outputTranscript" && f.text === "はい、確認しました。"));
  assert.ok(blobClient.sent.some((f) => f.type === "audio" && f.data === "AQID"));
  assert.ok(blobClient.sent.some((f) => f.type === "turnComplete"));
  blobClient.emitMessage(new Blob([JSON.stringify({ type: "close" })]));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(blobUpstream.closed, true);

  // Meaningful activity classifier ignores empty/whitespace serverContent envelopes.
  assert.equal(LIVE_SESSION_INITIAL_IDLE_TIMEOUT_SEC, 20);
  const emptyContent = {
    kind: "serverContent" as const,
    audioChunks: [],
    text: "",
    turnComplete: false,
    interrupted: false,
  };
  assert.equal(hasMeaningfulLiveServerActivity(emptyContent), false);
  assert.equal(
    hasMeaningfulLiveServerActivity({
      ...emptyContent,
      inputTranscript: "   ",
      outputTranscript: "\n",
      text: " ",
    }),
    false,
  );
  assert.equal(
    hasMeaningfulLiveServerActivity({ ...emptyContent, inputTranscript: "はい" }),
    true,
  );
  assert.equal(
    hasMeaningfulLiveServerActivity({
      ...emptyContent,
      audioChunks: [{ data: "AQID", mimeType: "audio/pcm;rate=24000" }],
    }),
    true,
  );
  assert.equal(
    hasMeaningfulLiveServerActivity({ ...emptyContent, turnComplete: true }),
    true,
  );

  // Initial no-speech timeout fires even when browser streams continuous silent PCM audio & empty serverContent.
  const initIdleClient = makeFakeSocket();
  const initIdleUpstream = makeFakeSocket();
  let initIdleOutcome = "";
  bridgeLiveSession({
    client: initIdleClient,
    upstream: initIdleUpstream,
    ticket: { sid: "s-init-idle", uid: actor.userId!, bid: actor.boardId, cid: "akane", vp: "Zephyr", gh: false, dur: 60, exp: Date.now() + 60_000 },
    model: liveGatewayModel,
    toolsProfile,
    executeTool,
    initialIdleTimeoutMs: 45,
    idleTimeoutMs: 300,
    maxDurationMs: 5000,
    onFinish(s) {
      initIdleOutcome = s.outcome;
    },
  });
  const akaneSetup = initIdleUpstream.sent[0].setup as {
    generationConfig: { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } } };
  };
  assert.equal(akaneSetup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Zephyr");
  initIdleUpstream.emitMessage({ setupComplete: {} });
  const initAudioPump = setInterval(() => {
    initIdleClient.emitMessage({ type: "audio", data: "AAAA" });
    initIdleUpstream.emitMessage({ serverContent: {} });
  }, 15);
  await new Promise((r) => setTimeout(r, 110));
  clearInterval(initAudioPump);
  assert.equal(initIdleOutcome, "initial_idle_timeout");
  assert.ok(initIdleClient.sent.some((f) => f.type === "closed" && f.reason === "initial_idle_timeout"));

  // Once meaningful dialogue happens, timer extends to idleTimeoutMs and STILL fires despite continuous PCM audio.
  const idleClient = makeFakeSocket();
  const idleUpstream = makeFakeSocket();
  let idleOutcome = "";
  const idleSession = bridgeLiveSession({
    client: idleClient,
    upstream: idleUpstream,
    ticket: { sid: "s-idle", uid: actor.userId!, bid: actor.boardId, cid: "akane", vp: "Zephyr", gh: false, dur: 60, exp: Date.now() + 60_000 },
    model: liveGatewayModel,
    toolsProfile,
    executeTool,
    initialIdleTimeoutMs: 40,
    idleTimeoutMs: 120,
    maxDurationMs: 5000,
    onFinish(s) {
      idleOutcome = s.outcome;
    },
  });
  idleUpstream.emitMessage({ setupComplete: {} });
  idleUpstream.emitMessage({ serverContent: { inputTranscription: { text: "こんにちは" } } });
  const idleAudioPump = setInterval(() => {
    idleClient.emitMessage({ type: "audio", data: "AAAA" });
  }, 20);
  await new Promise((r) => setTimeout(r, 65));
  assert.equal(idleSession.isClosed(), false, "session should stay open after switching to idleTimeoutMs");
  await new Promise((r) => setTimeout(r, 110));
  clearInterval(idleAudioPump);
  assert.equal(idleOutcome, "idle_timeout");
  assert.ok(idleClient.sent.some((f) => f.type === "closed" && f.reason === "idle_timeout"));

  // Client text turn counts as dialogue activity and extends from initialIdleTimeoutMs to idleTimeoutMs.
  const textClient = makeFakeSocket();
  const textUpstream = makeFakeSocket();
  const textSession = bridgeLiveSession({
    client: textClient,
    upstream: textUpstream,
    ticket: { sid: "s-text-idle", uid: actor.userId!, bid: actor.boardId, cid: "hayate", vp: "Puck", gh: false, dur: 60, exp: Date.now() + 60_000 },
    model: liveGatewayModel,
    toolsProfile,
    executeTool,
    initialIdleTimeoutMs: 40,
    idleTimeoutMs: 160,
    maxDurationMs: 5000,
  });
  textUpstream.emitMessage({ setupComplete: {} });
  textClient.emitMessage({ type: "text", text: "今日の予定は？" });
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(textSession.isClosed(), false);
  textSession.close();

  // Client parser rejects oversized payloads regardless of message type.
  assert.equal(parseLiveClientMessage(JSON.stringify({ type: "close", pad: "a".repeat(LIVE_CLIENT_MAX_MESSAGE_BYTES) })), undefined);
  assert.equal(parseLiveClientMessage(JSON.stringify({ type: "text", text: "a".repeat(4001) })), undefined);
  assert.equal(parseLiveClientMessage("not-json"), undefined);
  assert.match(buildLiveSystemInstruction(nagi), /穏やかで柔らかい女性の声/);
  assert.match(buildLiveSystemInstruction(akane), /明るく親しみやすい女性の声/);
  assert.match(buildLiveSystemInstruction(akane, { screen: "Todo", projectScoped: true }), /アカネ/);
});

test("handleLiveWebSocket は Upgrade・Origin・Sec-WebSocket-Protocol・AI_LIMIT・ワンタイム消費・同時1セッション・権限再検証を強制する", async (t) => {
  const { db, actor, other, sqlite } = await fixture(t);
  const env: LiveRelayEnv = {
    ...liveEnv,
    BETTER_AUTH_SECRET: fakeSecret,
    BETTER_AUTH_URL: "https://taka.example.test",
    WEB_LIMIT: { limit: async () => ({ success: true }) },
  };
  let clock = 1_750_000_000_000;
  const nowFn = () => clock;
  const issueTicket = (targetActor = actor, extra: Record<string, unknown> = {}) =>
    createLiveSession(
      db,
      targetActor,
      { consent: true, ...extra },
      env,
      fakeSecret,
      undefined,
      undefined,
      undefined,
      new Date(clock),
    );
  const makeReq = (
    ticket: string,
    overrides: { method?: string; headers?: Record<string, string>; qs?: string } = {},
  ) =>
    new Request(`https://taka.example.test${liveWsPath}${overrides.qs ?? ""}`, {
      method: overrides.method ?? "GET",
      headers: {
        Upgrade: "websocket",
        Origin: "https://taka.example.test",
        "CF-Connecting-IP": "192.0.2.10",
        "Sec-WebSocket-Protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}${ticket}`,
        ...overrides.headers,
      },
    });

  const baseGrant = await issueTicket();

  // Method, Upgrade, Origin, URL query ticket rejection, Subprotocol, Rate-limit, Config guards.
  assert.equal((await handleLiveWebSocket(makeReq(baseGrant.ticket, { method: "POST" }), env, { now: nowFn })).status, 405);
  assert.equal((await handleLiveWebSocket(makeReq(baseGrant.ticket, { headers: { Upgrade: "h2c" } }), env, { now: nowFn })).status, 426);
  assert.equal((await handleLiveWebSocket(makeReq(baseGrant.ticket, { headers: { Origin: "https://evil.example" } }), env, { now: nowFn })).status, 403);
  assert.equal(
    (
      await handleLiveWebSocket(
        makeReq(baseGrant.ticket, {
          qs: `?ticket=${baseGrant.ticket}`,
        }),
        env,
        { now: nowFn },
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await handleLiveWebSocket(
        makeReq(baseGrant.ticket, {
          headers: { "Sec-WebSocket-Protocol": `${LIVE_WS_TICKET_PREFIX}${baseGrant.ticket}` },
        }),
        env,
        { now: nowFn },
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await handleLiveWebSocket(
        makeReq(baseGrant.ticket),
        { ...env, WEB_LIMIT: { limit: async () => ({ success: false }) } },
        { now: nowFn },
      )
    ).status,
    429,
  );
  assert.equal(
    (
      await handleLiveWebSocket(
        makeReq(baseGrant.ticket),
        { ...env, AI_GATEWAY_TOKEN: undefined },
        { now: nowFn },
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await handleLiveWebSocket(
        makeReq(baseGrant.ticket),
        { ...env, AI_LIMIT: { limit: async () => ({ success: false }) } },
        { createDb: () => db, now: nowFn },
      )
    ).status,
    429,
  );
  assert.equal(
    (
      await handleLiveWebSocket(
        makeReq(baseGrant.ticket),
        { ...env, AI_LIMIT: undefined },
        { createDb: () => db, now: nowFn },
      )
    ).status,
    503,
  );

  // Signed ticket without a DB row (unissued / forged) is rejected.
  const orphanToken = signLiveTicket(
    {
      sid: "sid-orphan",
      uid: actor.userId!,
      bid: actor.boardId,
      cid: "hayate",
      vp: "Puck",
      gh: false,
      dur: 60,
      exp: clock + LIVE_SESSION_TICKET_TTL_MS,
    },
    fakeSecret,
  );
  assert.equal(
    (await handleLiveWebSocket(makeReq(orphanToken), env, { createDb: () => db, now: nowFn })).status,
    401,
  );

  // Upstream failure returns generic 502 without leaking secrets, keeps ticket non-replayable,
  // settles actualSeconds = 0 (refunding 100% of reserved seconds), and releases concurrency lease.
  const failed = await handleLiveWebSocket(makeReq(baseGrant.ticket), env, {
    createDb: () => db,
    now: nowFn,
    connect: async () => {
      throw new Error(fakeKey);
    },
  });
  assert.equal(failed.status, 502);
  assert.equal((await failed.text()).includes(fakeKey), false);
  const [failedRow] = await db.select().from(liveSession).where(eq(liveSession.id, baseGrant.sessionId));
  assert.ok(failedRow?.consumedAt !== null);
  assert.ok(failedRow?.endedAt !== null);
  assert.equal(failedRow?.actualSeconds, 0);
  assert.ok(failedRow?.settledAt !== null);
  const [liveAfterFail] = await db.select().from(boardLiveUsage).where(eq(boardLiveUsage.boardId, actor.boardId));
  assert.equal(liveAfterFail?.usedSeconds, 0);
  assert.equal(
    (await handleLiveWebSocket(makeReq(baseGrant.ticket), env, { createDb: () => db, now: nowFn })).status,
    401,
  );

  // Upgrade actor to Pro (900s/month, 300s/session) so two pre-issued tickets can coexist while verifying
  // atomic concurrency serialization (Free's 180s/month full-reserve rejection is verified above).
  await updateBoardPlan(db, actor, { planId: "pro" }, new Date(clock));
  const grant1 = await issueTicket(actor, { workspace: true });
  const grant2 = await issueTicket();
  const pairClient1 = makeFakeSocket();
  const pairServer1 = makeFakeSocket();
  const upstream1 = makeFakeSocket();
  let negotiatedHeaders: Record<string, string> | undefined;
  let pendingFinish1: Promise<unknown> | undefined;

  const upgraded1 = await handleLiveWebSocket(makeReq(grant1.ticket), env, {
    createDb: () => db,
    now: nowFn,
    connect: async () => upstream1,
    createPair: () => ({ 0: pairClient1, 1: pairServer1 }),
    createUpgradeResponse: (ws, headers) => {
      negotiatedHeaders = headers;
      return { status: 101, webSocket: ws } as unknown as Response;
    },
    ctx: { waitUntil(p) { pendingFinish1 = p; } },
  });
  assert.equal(upgraded1.status, 101);
  assert.equal(negotiatedHeaders?.["Sec-WebSocket-Protocol"], LIVE_WS_SUBPROTOCOL);
  assert.equal(pairServer1.accepted, true);
  assert.equal(pairServer1.binaryTypeAtAccept, "arraybuffer");
  // Lease duration in D1 matches the signed ticket's 300s max duration.
  const [activeRow1] = await db.select().from(liveSession).where(eq(liveSession.id, grant1.sessionId));
  assert.equal(activeRow1!.leaseUntil! - activeRow1!.consumedAt!, 300_000);

  // Replaying grant1 while active is rejected with 401.
  assert.equal(
    (await handleLiveWebSocket(makeReq(grant1.ticket), env, { createDb: () => db, now: nowFn })).status,
    401,
  );

  // Connecting pre-issued grant2 while grant1 is active is rejected with 409 conflict.
  const conflictWs = await handleLiveWebSocket(makeReq(grant2.ticket), env, {
    createDb: () => db,
    now: nowFn,
  });
  assert.equal(conflictWs.status, 409);

  // Calling createLiveSession while active fails with 409 (even if monthly quota is 0) and does NOT burn quota.
  const [liveBeforeConflict] = await db.select().from(boardLiveUsage).where(eq(boardLiveUsage.boardId, actor.boardId));
  await assert.rejects(
    createLiveSession(
      db,
      actor,
      { consent: true },
      env,
      fakeSecret,
      undefined,
      undefined,
      resolveBoardPlan("free", { monthlyLiveSecondsLimit: 0 }),
      new Date(clock),
    ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  const [liveAfterConflict] = await db.select().from(boardLiveUsage).where(eq(boardLiveUsage.boardId, actor.boardId));
  assert.equal(liveAfterConflict?.usedSeconds, liveBeforeConflict?.usedSeconds);

  // Different user can still connect concurrently (isolation per user).
  const otherGrant = await issueTicket(other);
  const otherUp = makeFakeSocket();
  const otherServer = makeFakeSocket();
  let pendingOther: Promise<unknown> | undefined;
  const otherRes = await handleLiveWebSocket(makeReq(otherGrant.ticket), env, {
    createDb: () => db,
    now: nowFn,
    connect: async () => otherUp,
    createPair: () => ({ 0: makeFakeSocket(), 1: otherServer }),
    createUpgradeResponse: (ws) => ({ status: 101, webSocket: ws } as unknown as Response),
    ctx: { waitUntil(p) { pendingOther = p; } },
  });
  assert.equal(otherRes.status, 101);
  otherUp.emitMessage({ setupComplete: {} });
  otherServer.emitMessage({ type: "close" });
  await pendingOther;

  // Use the actual upgrade handler to ensure the signed opt-in selects the extended
  // profile, and that a second call sees a task created after the first response.
  const declarations = (upstream1.sent[0].setup as { tools: { functionDeclarations: { name: string }[] }[] })
    .tools[0].functionDeclarations.map(tool => tool.name);
  assert.ok(declarations.includes("get_selected_tasks"));
  assert.ok(declarations.includes("propose_bulk"));
  assert.ok(!declarations.includes("list_github_reviews"));
  upstream1.emitMessage({ setupComplete: {} });
  const lookup = async (i: number) => {
    upstream1.emitMessage({ toolCall: { functionCalls: [{ id: "lookup-" + i, name: "search_tasks", args: {} }] } });
    return (await liveReplies(upstream1, i))[0].response.total;
  };
  assert.equal(await lookup(0), 0);
  await saveRequest(db, actor, { title: "通話中の追加依頼", requestId: crypto.randomUUID() });
  assert.equal(await lookup(1), 1);

  // Closing session 1 after 12.5s settles actualSeconds=13 (refunding 167s), persists telemetry, and releases lease.
  clock += 12_500;
  pairServer1.emitMessage({ type: "close" });
  await pendingFinish1;
  const [settledRow1] = await db.select().from(liveSession).where(eq(liveSession.id, grant1.sessionId));
  assert.equal(settledRow1?.actualSeconds, 13);
  assert.ok(settledRow1?.settledAt !== null);
  const rows = await db.select().from(daily);
  assert.ok(rows.some((r) => r.channel === "live" && r.result === "client_close"));
  assert.equal(
    (await handleLiveWebSocket(makeReq(grant1.ticket), env, { createDb: () => db, now: nowFn })).status,
    401,
  );

  // Now previously conflicting grant2 can connect cleanly!
  const pairServer2 = makeFakeSocket();
  const upstream2 = makeFakeSocket();
  let pendingFinish2: Promise<unknown> | undefined;
  const upgraded2 = await handleLiveWebSocket(makeReq(grant2.ticket), env, {
    createDb: () => db,
    now: nowFn,
    connect: async () => upstream2,
    createPair: () => ({ 0: makeFakeSocket(), 1: pairServer2 }),
    createUpgradeResponse: (ws) => ({ status: 101, webSocket: ws } as unknown as Response),
    ctx: { waitUntil(p) { pendingFinish2 = p; } },
  });
  assert.equal(upgraded2.status, 101);
  assert.doesNotMatch(JSON.stringify(upstream2.sent[0].setup), /get_selected_tasks|propose_bulk/);

  // Crash recovery: even if session 2 never wrote ended_at, once clock passes its lease_until,
  // a new session succeeds and session 2 is settled at full reserved_seconds (300s), not double-refunded on late close.
  clock += grant2.maxDurationSec * 1000 + 1;
  const afterLeaseGrant = await issueTicket();
  const [crashedRow2] = await db.select().from(liveSession).where(eq(liveSession.id, grant2.sessionId));
  assert.equal(crashedRow2?.actualSeconds, 300);
  assert.ok(crashedRow2?.settledAt !== null);
  const afterLeaseServer = makeFakeSocket();
  const afterLeaseUpstream = makeFakeSocket();
  let pendingAfterLease: Promise<unknown> | undefined;
  const afterLeaseRes = await handleLiveWebSocket(makeReq(afterLeaseGrant.ticket), env, {
    createDb: () => db,
    now: nowFn,
    connect: async () => afterLeaseUpstream,
    createPair: () => ({ 0: makeFakeSocket(), 1: afterLeaseServer }),
    createUpgradeResponse: (ws) => ({ status: 101, webSocket: ws } as unknown as Response),
    ctx: { waitUntil(p) { pendingAfterLease = p; } },
  });
  assert.equal(afterLeaseRes.status, 101);
  // Late close of crashed session 2 and pre-setup close of afterLeaseGrant (actualSeconds = 0).
  pairServer2.emitMessage({ type: "close" });
  afterLeaseServer.emitMessage({ type: "close" });
  await Promise.all([pendingFinish2, pendingAfterLease]);
  await releaseLiveSession(db, afterLeaseGrant.sessionId, clock, { actualSeconds: 0 });
  const [liveAfterCrash] = await db.select().from(boardLiveUsage).where(eq(boardLiveUsage.boardId, actor.boardId));
  assert.equal(liveAfterCrash?.usedSeconds, 13 + 300);

  // Re-validation at WS upgrade: project archived after ticket issuance -> 404 PROJECT_NOT_FOUND & 100% refund.
  const proj = await saveProject(db, actor, { name: "アーカイブ検証PJ", color: "#205bda" });
  const projGrant = await issueTicket(actor, { projectId: proj.id });
  await db.update(project).set({ archivedAt: new Date(clock) }).where(eq(project.id, proj.id));
  const archivedRes = await handleLiveWebSocket(makeReq(projGrant.ticket), env, {
    createDb: () => db,
    now: nowFn,
  });
  assert.equal(archivedRes.status, 404);
  const [liveAfterArchive] = await db.select().from(boardLiveUsage).where(eq(boardLiveUsage.boardId, actor.boardId));
  assert.equal(liveAfterArchive?.usedSeconds, 313);

  // Re-validation at WS upgrade & issuance: user restricted after ticket issuance -> 403 & 100% refund.
  const restrictGrant = await issueTicket();
  await db.insert(userRestriction).values({
    userId: actor.userId!,
    kind: "suspended",
    reason: "abuse",
    since: new Date(clock),
  });
  const restrictedWs = await handleLiveWebSocket(makeReq(restrictGrant.ticket), env, {
    createDb: () => db,
    now: nowFn,
  });
  assert.equal(restrictedWs.status, 403);
  const [liveBeforeRestrict] = await db.select().from(boardLiveUsage).where(eq(boardLiveUsage.boardId, actor.boardId));
  assert.equal(liveBeforeRestrict?.usedSeconds, 313);
  await assert.rejects(
    issueTicket(),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  const [liveAfterRestrict] = await db.select().from(boardLiveUsage).where(eq(boardLiveUsage.boardId, actor.boardId));
  assert.equal(liveAfterRestrict?.usedSeconds, 313);

  // DB CHECK constraints on live_session guard invariants at the schema level.
  assert.throws(
    () =>
      sqlite.exec(
        `INSERT INTO live_session(id, user_id, board_id, expires_at, created_at) VALUES ('bad-exp', '${actor.userId}', '${actor.boardId}', 100, 100)`,
      ),
    /CHECK constraint failed/,
  );
  assert.throws(
    () =>
      sqlite.exec(
        `INSERT INTO live_session(id, user_id, board_id, expires_at, consumed_at, lease_until, created_at) VALUES ('bad-lease', '${actor.userId}', '${actor.boardId}', 200, 150, NULL, 100)`,
      ),
    /CHECK constraint failed/,
  );
  assert.throws(
    () =>
      sqlite.exec(
        `INSERT INTO live_session(id, user_id, board_id, expires_at, consumed_at, lease_until, created_at) VALUES ('bad-lease-ord', '${actor.userId}', '${actor.boardId}', 200, 150, 150, 100)`,
      ),
    /CHECK constraint failed/,
  );
  assert.throws(
    () =>
      sqlite.exec(
        `INSERT INTO live_session(id, user_id, board_id, expires_at, ended_at, created_at) VALUES ('bad-end', '${actor.userId}', '${actor.boardId}', 200, -1, 100)`,
      ),
    /CHECK constraint failed/,
  );
});

test("hayate-live.js のオーブ判定・サブプロトコル生成・背景自動停止・確認文言・PCM16変換・状態ラベルが境界値を含めて正しく動く", () => {
  const source = readFileSync("public/live/hayate-live.js", "utf8");
  assert.equal(source.includes("?ticket="), false, "ticket must never be passed in URL query string");
  assert.ok(source.includes('document.addEventListener("visibilitychange", onVisibilityChange)'));
  assert.ok(source.includes('window.addEventListener("pagehide", onPageHide)'));
  const mod = runInNewContext(
    `${source}\n({ buildLiveWebSocketProtocols, shouldAutoStopLiveOnHidden, formatLiveDurationJp, formatLiveConfirmDisclosure, resolveOrbHoldAction, encodePcm16Base64, decodePcm16ToFloat32, liveStateLabel, formatLiveElapsed })`,
    { Buffer, Float32Array, Uint8Array, DataView },
  );

  assert.deepEqual([...mod.buildLiveWebSocketProtocols("abc.def")], [
    LIVE_WS_SUBPROTOCOL,
    `${LIVE_WS_TICKET_PREFIX}abc.def`,
  ]);
  assert.equal(mod.buildLiveWebSocketProtocols(""), null);
  assert.equal(mod.buildLiveWebSocketProtocols("   "), null);
  assert.equal(mod.buildLiveWebSocketProtocols(null), null);

  for (const activeState of ["connecting", "listening", "thinking", "speaking", "muted"]) {
    assert.equal(mod.shouldAutoStopLiveOnHidden(activeState, true), true);
    assert.equal(mod.shouldAutoStopLiveOnHidden(activeState, false), false);
  }
  for (const inactiveState of ["idle", "confirm", "error", "ended"]) {
    assert.equal(mod.shouldAutoStopLiveOnHidden(inactiveState, true), false);
  }

  assert.equal(mod.formatLiveDurationJp(0), "0秒");
  assert.equal(mod.formatLiveDurationJp(60), "1分");
  assert.equal(mod.formatLiveDurationJp(95), "1分35秒");
  assert.equal(mod.formatLiveDurationJp(180), "3分");
  assert.equal(mod.formatLiveDurationJp(600), "10分");
  assert.equal(mod.formatLiveDurationJp(45), "45秒");
  assert.match(mod.formatLiveConfirmDisclosure(null), /1回あたり最大3分（今月の残り 3分 \/ 3分）/);
  assert.doesNotMatch(mod.formatLiveConfirmDisclosure(null), /Gemini|Cloudflare/i);
  assert.match(
    mod.formatLiveConfirmDisclosure({ maxDurationSec: 180, monthlyLimitSec: 900, remainingSec: 720 }),
    /1回あたり最大3分（今月の残り 12分 \/ 15分）/,
  );
  assert.match(
    mod.formatLiveConfirmDisclosure({ maxDurationSec: 600, monthlyLimitSec: 7200, remainingSec: 7200 }),
    /1回あたり最大10分（今月の残り 120分 \/ 120分）/,
  );
  assert.match(
    mod.formatLiveConfirmDisclosure({ maxDurationSec: 180, monthlyLimitSec: 180, remainingSec: 0 }),
    /今月の利用時間（3分）の上限に達しています/,
  );
  assert.match(
    mod.formatLiveConfirmDisclosure({ maxDurationSec: 600, monthlyLimitSec: null, remainingSec: null }),
    /1回あたり最大10分・無音30秒で自動終了/,
  );

  assert.equal(mod.resolveOrbHoldAction({ liveAvailable: true }), "live");
  assert.equal(mod.resolveOrbHoldAction({ liveAvailable: true, preferredMode: "ptt" }), "ptt");
  assert.equal(mod.resolveOrbHoldAction({ liveAvailable: false }), "ptt");
  assert.equal(mod.resolveOrbHoldAction(null), "ptt");

  // PCM16 round-trip & clamping.
  const input = new Float32Array([-2, -0.5, 0, 0.5, 2]);
  const b64 = mod.encodePcm16Base64(input, 16000);
  assert.ok(b64.length > 0);
  const decoded = mod.decodePcm16ToFloat32(b64);
  assert.equal(decoded.length, 5);
  assert.ok(Math.abs(decoded[0] - -1) < 0.001);
  assert.ok(Math.abs(decoded[1] - -0.5) < 0.001);
  assert.ok(Math.abs(decoded[2]) < 0.001);
  assert.ok(Math.abs(decoded[3] - 0.5) < 0.001);
  assert.ok(Math.abs(decoded[4] - 1) < 0.001);

  // 48kHz -> 16kHz downsampling produces 1/3 sample length.
  const down = mod.decodePcm16ToFloat32(mod.encodePcm16Base64(new Float32Array(48), 48000));
  assert.equal(down.length, 16);
  assert.equal(mod.encodePcm16Base64(new Float32Array(0), 16000), "");
  assert.equal(mod.decodePcm16ToFloat32("").length, 0);

  assert.equal(mod.liveStateLabel("speaking", "ナギ"), "ナギが話しています");
  assert.equal(mod.liveStateLabel("muted", "ナギ"), "マイクをミュート中");
  assert.equal(mod.formatLiveElapsed(0), "00:00");
  assert.equal(mod.formatLiveElapsed(185), "03:05");
});

test("bridgeLiveSession はツール回数・送信帯域・テキストターン・Blobキュー・トークン上限・上流送信失敗を強制遮断する", async () => {
  // Default hard-limit constants match the specification.
  assert.equal(LIVE_MAX_TOOL_CALLS_PER_SESSION, 8);
  assert.equal(LIVE_MAX_GITHUB_TOOL_CALLS_PER_SESSION, 2);
  assert.equal(LIVE_MAX_TOOL_CALLS_PER_BATCH, 4);
  assert.equal(LIVE_MAX_CLIENT_BYTES_PER_SEC, 65_536);
  assert.equal(LIVE_MAX_CLIENT_TOTAL_BYTES, 10 * 1024 * 1024);
  assert.equal(LIVE_MAX_CLIENT_TEXT_TURNS, 20);
  assert.equal(LIVE_MAX_PENDING_BLOBS, 8);
  assert.equal(LIVE_MAX_SESSION_TOTAL_TOKENS, 120_000);

  const baseTicket = {
    sid: "sid-hard",
    uid: "u",
    bid: "b-1",
    cid: "hayate",
    vp: "Puck",
    gh: true,
    dur: 60,
    exp: Date.now() + 60_000,
  };
  const allToolsProfile = { ...selectHayateTools(), allows: () => true };
  type ToolResult = Awaited<ReturnType<ReturnType<typeof boardTools>>>;
  const fakeToolOk = { data: { ok: true } } as unknown as ToolResult;

  // 1) Batch cap, per-session tool cap, and per-session GitHub tool cap.
  const toolClient = makeFakeSocket();
  const toolUpstream = makeFakeSocket();
  const executed: string[] = [];
  const toolSession = bridgeLiveSession({
    client: toolClient,
    upstream: toolUpstream,
    ticket: baseTicket,
    model: liveGatewayModel,
    toolsProfile: allToolsProfile,
    executeTool: async (call) => {
      executed.push(call.name ?? "");
      return fakeToolOk;
    },
    limits: {
      maxToolCallsPerBatch: 2,
      maxToolCallsPerSession: 3,
      maxGithubToolCallsPerSession: 1,
    },
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
  });
  toolUpstream.emitMessage({ setupComplete: {} });
  // Batch of 3 calls -> only first 2 execute, 3rd returns tool_limit_exceeded.
  toolUpstream.emitMessage({
    toolCall: {
      functionCalls: [
        { id: "b1", name: "list_github_reviews", args: {} },
        { id: "b2", name: "list_github_reviews", args: {} },
        { id: "b3", name: "search_tasks", args: {} },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const batchResp1 = toolUpstream.sent.filter((f) => "toolResponse" in f).at(-1) as {
    toolResponse: { functionResponses: { id: string; response: Record<string, unknown> }[] };
  };
  assert.deepEqual(executed, ["list_github_reviews"]);
  assert.deepEqual(batchResp1.toolResponse.functionResponses[0].response, { ok: true });
  assert.deepEqual(batchResp1.toolResponse.functionResponses[1].response, { error: "tool_limit_exceeded" });
  assert.deepEqual(batchResp1.toolResponse.functionResponses[2].response, { error: "tool_limit_exceeded" });

  // Next 2 batches reach session cap = 3 (total executed: 1 github + 2 search_tasks, 4th rejected).
  toolUpstream.emitMessage({
    toolCall: {
      functionCalls: [
        { id: "s1", name: "search_tasks", args: {} },
        { id: "s2", name: "search_tasks", args: {} },
      ],
    },
  });
  toolUpstream.emitMessage({
    toolCall: {
      functionCalls: [{ id: "s3", name: "search_tasks", args: {} }],
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(executed.length, 3);
  const batchRespLast = toolUpstream.sent.filter((f) => "toolResponse" in f).at(-1) as {
    toolResponse: { functionResponses: { id: string; response: Record<string, unknown> }[] };
  };
  assert.deepEqual(batchRespLast.toolResponse.functionResponses[0].response, { error: "tool_limit_exceeded" });
  toolSession.close();

  // 2) Token ceiling: exact boundary stays open, +1 triggers token_limit close.
  const tokClient = makeFakeSocket();
  const tokUpstream = makeFakeSocket();
  let tokOutcome = "";
  const tokSession = bridgeLiveSession({
    client: tokClient,
    upstream: tokUpstream,
    ticket: baseTicket,
    model: liveGatewayModel,
    toolsProfile: selectHayateTools(),
    executeTool: async () => undefined,
    limits: { maxSessionTotalTokens: 1000 },
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
    onFinish(s) {
      tokOutcome = s.outcome;
    },
  });
  tokUpstream.emitMessage({ setupComplete: {} });
  tokUpstream.emitMessage({ usageMetadata: { promptTokenCount: 600, responseTokenCount: 400 } });
  assert.equal(tokSession.isClosed(), false);
  tokUpstream.emitMessage({ usageMetadata: { promptTokenCount: 601, responseTokenCount: 400 } });
  assert.equal(tokSession.isClosed(), true);
  assert.equal(tokOutcome, "token_limit");
  assert.ok(tokClient.sent.some((f) => f.type === "closed" && f.reason === "token_limit"));

  // 3) Client per-second byte rate limit + rolling window reset + total bytes cap.
  let rateClock = 10_000;
  const rateClient = makeFakeSocket();
  const rateUpstream = makeFakeSocket();
  let rateOutcome = "";
  bridgeLiveSession({
    client: rateClient,
    upstream: rateUpstream,
    ticket: baseTicket,
    model: liveGatewayModel,
    toolsProfile: selectHayateTools(),
    executeTool: async () => undefined,
    limits: { maxClientBytesPerSec: 100, maxClientTotalBytes: 10_000 },
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
    now: () => rateClock,
    onFinish(s) {
      rateOutcome = s.outcome;
    },
  });
  rateUpstream.emitMessage({ setupComplete: {} });
  const chunk60 = JSON.stringify({ type: "audio", data: "A".repeat(32) }); // ~57 bytes
  rateClient.emitMessage(chunk60);
  rateClock += 1000; // Window resets -> second frame succeeds.
  rateClient.emitMessage(chunk60);
  assert.equal(rateOutcome, "");
  rateClient.emitMessage(chunk60); // Same second -> 114 > 100 bytes -> closed!
  assert.equal(rateOutcome, "client_rate_limit");
  assert.equal(rateClient.closeCode, 1008);

  let totalClock = 20_000;
  const totalClient = makeFakeSocket();
  const totalUpstream = makeFakeSocket();
  let totalOutcome = "";
  bridgeLiveSession({
    client: totalClient,
    upstream: totalUpstream,
    ticket: baseTicket,
    model: liveGatewayModel,
    toolsProfile: selectHayateTools(),
    executeTool: async () => undefined,
    limits: { maxClientBytesPerSec: 10_000, maxClientTotalBytes: 100 },
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
    now: () => totalClock,
    onFinish(s) {
      totalOutcome = s.outcome;
    },
  });
  totalUpstream.emitMessage({ setupComplete: {} });
  totalClient.emitMessage(chunk60);
  totalClock += 1000;
  totalClient.emitMessage(chunk60); // 114 > 100 total bytes -> closed!
  assert.equal(totalOutcome, "client_bytes_limit");
  assert.equal(totalClient.closeCode, 1008);

  // 4) Client text turn limit.
  const txtClient = makeFakeSocket();
  const txtUpstream = makeFakeSocket();
  let txtOutcome = "";
  bridgeLiveSession({
    client: txtClient,
    upstream: txtUpstream,
    ticket: baseTicket,
    model: liveGatewayModel,
    toolsProfile: selectHayateTools(),
    executeTool: async () => undefined,
    limits: { maxClientTextTurns: 2 },
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
    onFinish(s) {
      txtOutcome = s.outcome;
    },
  });
  txtUpstream.emitMessage({ setupComplete: {} });
  txtClient.emitMessage({ type: "text", text: "1回目" });
  txtClient.emitMessage({ type: "text", text: "2回目" });
  assert.equal(txtOutcome, "");
  txtClient.emitMessage({ type: "text", text: "3回目" });
  assert.equal(txtOutcome, "client_text_limit");
  assert.equal(txtClient.closeCode, 1008);

  // 5) Blob queue backpressure on both client and upstream sides.
  const cbClient = makeFakeSocket();
  const cbUpstream = makeFakeSocket();
  let cbOutcome = "";
  bridgeLiveSession({
    client: cbClient,
    upstream: cbUpstream,
    ticket: baseTicket,
    model: liveGatewayModel,
    toolsProfile: selectHayateTools(),
    executeTool: async () => undefined,
    limits: { maxPendingBlobs: 2 },
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
    onFinish(s) {
      cbOutcome = s.outcome;
    },
  });
  cbUpstream.emitMessage({ setupComplete: {} });
  cbClient.emitMessage(new Blob([JSON.stringify({ type: "audio", data: "AAAA" })]));
  cbClient.emitMessage(new Blob([JSON.stringify({ type: "audio", data: "AAAA" })]));
  cbClient.emitMessage(new Blob([JSON.stringify({ type: "audio", data: "AAAA" })]));
  assert.equal(cbOutcome, "client_frame_queue_overflow");
  assert.equal(cbClient.closeCode, 1008);

  const ubClient = makeFakeSocket();
  const ubUpstream = makeFakeSocket();
  let ubOutcome = "";
  bridgeLiveSession({
    client: ubClient,
    upstream: ubUpstream,
    ticket: baseTicket,
    model: liveGatewayModel,
    toolsProfile: selectHayateTools(),
    executeTool: async () => undefined,
    limits: { maxPendingBlobs: 2 },
    idleTimeoutMs: 5000,
    maxDurationMs: 5000,
    onFinish(s) {
      ubOutcome = s.outcome;
    },
  });
  ubUpstream.emitMessage(new Blob([JSON.stringify({ setupComplete: {} })]));
  ubUpstream.emitMessage(new Blob([JSON.stringify({ serverContent: {} })]));
  ubUpstream.emitMessage(new Blob([JSON.stringify({ serverContent: {} })]));
  assert.equal(ubOutcome, "upstream_frame_queue_overflow");
  assert.equal(ubClient.closeCode, 1011);

  // 6) Immediate teardown when upstream.send throws during audio, text, or toolResponse relay.
  for (const mode of ["audio", "text", "tool"] as const) {
    const fClient = makeFakeSocket();
    const fUpstream = makeFakeSocket();
    let fOutcome = "";
    let allowFirstSend = true;
    const origSend = fUpstream.send.bind(fUpstream);
    fUpstream.send = (data: string) => {
      if (allowFirstSend) {
        allowFirstSend = false;
        origSend(data);
        return;
      }
      throw new Error("socket closed");
    };
    bridgeLiveSession({
      client: fClient,
      upstream: fUpstream,
      ticket: baseTicket,
      model: liveGatewayModel,
      toolsProfile: selectHayateTools(),
      executeTool: async () => fakeToolOk,
      idleTimeoutMs: 5000,
      maxDurationMs: 5000,
      onFinish(s) {
        fOutcome = s.outcome;
      },
    });
    fUpstream.emitMessage({ setupComplete: {} });
    if (mode === "audio") {
      fClient.emitMessage({ type: "audio", data: "AAAA" });
    } else if (mode === "text") {
      fClient.emitMessage({ type: "text", text: "テスト" });
    } else {
      fUpstream.emitMessage({
        toolCall: { functionCalls: [{ id: "t1", name: "search_tasks", args: {} }] },
      });
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(fOutcome, "upstream_send_failed", `mode=${mode}`);
    assert.equal(fClient.closed, true, `mode=${mode}`);
  }
});

test("Liveの相談対象は重複なしで最大5件。クライアントによる関数応答や結果の注入を拒否する", () => {
  const parse = (taskIds: unknown) => parseLiveClientMessage(JSON.stringify({ type: "selection", taskIds }));
  for (const taskIds of [[], ["a-1", "b", "c", "d", "e"]])
    assert.deepEqual(parse(taskIds), { type: "selection", taskIds });
  for (const invalid of [["a", "a"], ["a", "b", "c", "d", "e", "f"], [null], [""], ["x".repeat(129)], ["a b"], {}])
    assert.equal(parse(invalid), undefined);
  for (const type of ["result", "toolResponse", "functionResponses"])
    assert.equal(parseLiveClientMessage(JSON.stringify({ type, response: { ok: true } })), undefined);
  const base = selectHayateTools();
  const voice = withLiveWorkspace(base);
  for (const tool of ["get_selected_tasks", "show_task", "show_calendar", "propose_action", "propose_bulk"]) {
    assert.equal(base.allows(tool), false);
    assert.equal(voice.allows(tool), true);
  }
  assert.equal(voice.allows("list_github_reviews"), false);
});

type LiveReply = { id: string; name: string; response: Record<string, unknown> };
async function liveReplies(upstream: FakeSocket, index: number) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const replies = upstream.sent.filter(frame => frame.toolResponse)[index]?.toolResponse as
      { functionResponses: LiveReply[] } | undefined;
    if (replies) return replies.functionResponses;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail("Live functionResponses が返らなかった");
}

test("Liveの検索・選択・詳細・返信案を画面とモデルに返し、確定前に更新しない", async t => {
  const { db, actor, other } = await fixture(t);
  const project = await saveProject(db, actor, { name: "会場", color: "#205bda" });
  const add = (title: string, projectId?: string) =>
    saveRequest(db, actor, { title, ...(projectId && { projectId }), requestId: crypto.randomUUID() });
  const first = await add("机を調達", project.id);
  const second = await add("椅子を調達", project.id);
  const elsewhere = await add("別の仕事");
  const foreign = await saveRequest(db, other, { title: "他人の仕事", requestId: crypto.randomUUID() });
  const third = await add("パネルを準備", project.id);
  const agent = await manage(db, actor, ["agents"], "POST", { name: "作業係" });
  assert.ok("id" in agent);
  const worker = { agentId: agent.id, boardId: actor.boardId };
  await recordEvent(db, worker, first.id, "claim", { assignedOnly: false });
  const question = await recordEvent(db, worker, first.id, "questions", { version: 1, message: "机は何台？" });
  const ticket = { sid: "sid-cards", uid: actor.userId!, bid: actor.boardId, cid: "hayate", vp: "Puck",
    pid: project.id, gh: false, dur: 60, workspace: true as const, exp: Date.now() + 60000 };
  const client = makeFakeSocket(), upstream = makeFakeSocket();
  bridgeLiveSession({
    client, upstream, model: liveGatewayModel, ticket,
    toolsProfile: withLiveWorkspace(selectHayateTools()),
    executeTool: (call, live) => boardTools(db, actor, new Date(), ticket.sid, ticket.pid)(call, live),
    limits: { maxToolCallsPerSession: 19 },
  });
  t.after(() => client.emitClose());
  upstream.emitMessage({ setupComplete: {} });
  assert.equal(client.sent[0].workspace, true);
  const select = (...taskIds: string[]) => client.emitMessage({ type: "selection", taskIds });
  let index = 0;
  const call = (...functionCalls: { name: string; id: string; args?: object }[]) => {
    upstream.emitMessage({ toolCall: { functionCalls } });
    return liveReplies(upstream, index++);
  };
  const cards = () => client.sent.filter(frame => frame.type === "result");
  const search = await call({ name: "search_tasks", id: "q1", args: { keyword: "調達" } },
    { name: "aggregate_tasks", id: "q2", args: { by: "status" } });
  assert.deepEqual(search.map(r => [r.id, r.name, r.response.total]), [["q1", "search_tasks", 2], ["q2", "aggregate_tasks", 3]]);
  assert.deepEqual(cards().map(r => r.callId), ["q1", "q2"]);
  assert.match(JSON.stringify(cards()), new RegExp(first.id));
  assert.ok(!JSON.stringify(search).includes(first.id));
  assert.equal((await call({ name: "propose_action", id: "no", args: { action: "reply" } }))[0].response.error, "select_tasks_first");
  select(first.id);
  const answers = await call({ name: "get_selected_tasks", id: "s" },
    { name: "get_task", id: "d", args: { number: 1 } },
    { name: "propose_action", id: "a", args: { action: "reply", message: "5台で" } });
  assert.equal(answers[0].response.total, 1);
  assert.match(JSON.stringify(answers[1].response), /机は何台/);
  assert.deepEqual(answers[2].response, { displayed: true, requiresUserConfirmation: true, numbers: [1] });
  assert.equal(cards().at(-2)?.callId, "d");
  assert.deepEqual(cards().at(-1)?.result, { tool: "propose_action", taskIds: [first.id], questionId: question.latestEventId,
    action: "reply", message: "5台で" });
  for (const secret of [first.id, question.latestEventId!, "5台で"]) assert.ok(!JSON.stringify(answers).includes(secret));
  assert.equal((await boardSnapshot(db, actor)).tasks.find(t => t.id === first.id)?.latestKind, "question");
  const invalid = await call({ name: "propose_action", id: "fake", args: { action: "reply", questionId: "from-model" } },
    { name: "propose_bulk", id: "one", args: { action: "pause" } });
  assert.deepEqual(invalid.map(r => r.response.error), ["invalid_arguments", "select_tasks_first"]);
  select(second.id);
  const wrong = await call({ name: "propose_action", id: "reply", args: { action: "reply" } },
    { name: "propose_action", id: "forged", args: { action: "edit", taskIds: [first.id] } });
  assert.deepEqual(wrong.map(r => r.response.error), ["question_unavailable", "invalid_arguments"]);
  select(first.id, second.id);
  assert.equal((await call({ name: "propose_action", id: "many", args: { action: "edit" } }))[0].response.error, "select_tasks_first");
  assert.equal((await call({ name: "propose_bulk", id: "mixed", args: { action: "assign" } }))[0].response.error, "action_unavailable");
  select(second.id, third.id);
  const batch = await call({ name: "propose_bulk", id: "b", args: { action: "assign" } },
    { name: "show_calendar", id: "day", args: { date: "2027-02-01" } },
    { name: "ask_user", id: "ask", args: { question: "どちら？", options: ["机", "椅子"] } });
  assert.deepEqual(batch.map(r => r.response), [
    { displayed: true, requiresUserConfirmation: true, numbers: [2, 4] },
    { displayed: true, date: "2027-02-01" }, { displayed: true, awaitingUserAnswer: true },
  ]);
  const opened = await call({ name: "show_task", id: "open", args: { number: 1 } },
    { name: "show_task", id: "outside", args: { number: 3 } });
  assert.deepEqual(opened.map(r => r.response), [{ displayed: true, number: 1 }, { displayed: false, found: false }]);
  assert.match(JSON.stringify(cards().at(-2)?.result), new RegExp(first.id));
  assert.deepEqual(cards().at(-1)?.result, { tool: "show_task", item: null });
  const count = cards().length;
  for (const invalid of [foreign, elsewhere]) {
    select(first.id, invalid.id);
    const result = await call({ name: "get_selected_tasks", id: "foreign" + index });
    assert.deepEqual(result[0].response, { error: "selection_unavailable" });
  }
  assert.equal(cards().length, count);
  assert.doesNotMatch(JSON.stringify(upstream.sent), /他人の仕事|別の仕事/);
});

test("同じLiveバッチ内のキャンセルと選択の差し替えは、画面への配信直前にも確認する", async t => {
  const { db, actor } = await fixture(t);
  const task = await saveRequest(db, actor, { title: "確認対象", requestId: crypto.randomUUID() });
  const client = makeFakeSocket(), upstream = makeFakeSocket();
  const ticket = { sid: "sid-race", uid: actor.userId!, bid: actor.boardId, cid: "hayate", vp: "Puck",
    gh: false, dur: 60, workspace: true as const, exp: Date.now() + 60000 };
  const run = boardTools(db, actor, new Date());
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const inSecond = new Promise<void>(resolve => { started = resolve; });
  bridgeLiveSession({
    client, upstream, ticket, model: liveGatewayModel, toolsProfile: withLiveWorkspace(selectHayateTools()),
    async executeTool(call, selection) {
      if (call.id === "second") { started(); await paused; }
      return run(call, selection);
    },
  });
  t.after(() => client.emitClose());
  upstream.emitMessage({ setupComplete: {} });
  client.emitMessage({ type: "selection", taskIds: [task.id] });
  upstream.emitMessage({ toolCall: { functionCalls: [
    { id: "first", name: "search_tasks", args: {} },
    { id: "second", name: "propose_action", args: { action: "edit" } },
  ] } });
  await inSecond;
  upstream.emitMessage({ toolCallCancellation: { ids: ["first"] } });
  client.emitMessage({ type: "selection", taskIds: [] });
  release();
  assert.deepEqual(await liveReplies(upstream, 0), [
    { id: "second", name: "propose_action", response: { error: "selection_changed" } },
  ]);
  assert.equal(client.sent.some(f => f.type === "result"), false);
  const send = client.send;
  client.send = data => {
    if (JSON.parse(data).type === "result") throw new Error("closed");
    send(data);
  };
  upstream.emitMessage({ toolCall: { functionCalls: [{ id: "calendar", name: "show_calendar", args: {} }] } });
  assert.deepEqual(await liveReplies(upstream, 1), [
    { id: "calendar", name: "show_calendar", response: { error: "display_failed" } },
  ]);
});
