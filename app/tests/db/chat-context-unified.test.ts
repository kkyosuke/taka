import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { migrateDomain } from "../../scripts/domain.ts";
import { liveGatewayModel } from "../../src/server/ai-usage.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import type { LiveGatewayEnv, LiveSocket } from "../../src/server/live/gateway.ts";
import {
  bridgeLiveSession,
  handleLiveWebSocket,
  liveWsPath,
  parseLiveClientMessage,
  type LiveRelayEnv,
} from "../../src/server/live/relay.ts";
import {
  createLiveSession,
  LIVE_WS_SUBPROTOCOL,
  LIVE_WS_TICKET_PREFIX,
} from "../../src/server/live/session.ts";
import { parseLiveInstructionContexts } from "../../src/server/tasks/hayate-contexts.ts";
import { guidance, instructions } from "../../src/server/tasks/hayate-prompt.ts";
import { boardTools, selectHayateTools, withLiveWorkspace } from "../../src/server/tasks/hayate-tools.ts";
import { resolveActor } from "../../src/server/tasks/identity.ts";
import { updateInstructions } from "../../src/server/tasks/instructions.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { saveRequest } from "../../src/server/tasks/service.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";

const fakeSecret = "v".repeat(32);
const liveEnv: LiveGatewayEnv = {
  TAKA_STAGE: "dev",
  INTAKE_GATEWAY: "taka-intake-dev",
  CLOUDFLARE_ACCOUNT_ID: "b".repeat(32),
  AI_GATEWAY_TOKEN: "test-aig-" + "1".repeat(12),
  GEMINI_API_KEY: "test-key-" + "1".repeat(12),
  AI_LIMIT: { limit: async () => ({ success: true }) },
};

async function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'User',
      email TEXT NOT NULL,
      emailVerified INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
    );
    INSERT INTO user(id,name,email,emailVerified) VALUES
      ('u','オーナー','owner@example.test',1),
      ('v','メンバー','member@example.test',1);
  `);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const actor = await resolveActor(db, null, async () => "u");
  const member = await resolveActor(db, null, async () => "v");
  return { db, actor, member, sqlite };
}

type FakeSocket = LiveSocket & {
  sent: Record<string, unknown>[];
  closed: boolean;
  accepted: boolean;
  emitMessage(data: unknown): void;
  emitClose(code?: number): void;
  accept(): void;
};

function makeFakeSocket(): FakeSocket {
  const listeners = {
    message: [] as ((ev: { data: string | ArrayBuffer | Uint8Array | Blob }) => void)[],
    close: [] as ((ev: { code?: number; reason?: string }) => void)[],
    error: [] as (() => void)[],
  };
  const socket: FakeSocket = {
    sent: [],
    closed: false,
    accepted: false,
    accept() {
      this.accepted = true;
    },
    addEventListener(type, fn) {
      if (type === "message") listeners.message.push(fn as (ev: { data: string | ArrayBuffer | Uint8Array | Blob }) => void);
      if (type === "close") listeners.close.push(fn as (ev: { code?: number; reason?: string }) => void);
      if (type === "error") listeners.error.push(fn as () => void);
    },
    send(data) {
      if (typeof data === "string") this.sent.push(JSON.parse(data) as Record<string, unknown>);
    },
    close() {
      this.closed = true;
    },
    emitMessage(data) {
      const text = typeof data === "string" ? data : JSON.stringify(data);
      for (const fn of listeners.message.slice()) fn({ data: text });
    },
    emitClose(code = 1000) {
      this.closed = true;
      for (const fn of listeners.close.slice()) fn({ code });
    },
  };
  return socket;
}

type LiveReply = { id: string; name: string; response: Record<string, unknown> };
async function liveReplies(upstream: FakeSocket, index: number) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const replies = upstream.sent.filter((frame) => frame.toolResponse)[index]?.toolResponse as
      | { functionResponses: LiveReply[] }
      | undefined;
    if (replies) return replies.functionResponses;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("Live functionResponses が返らなかった");
}

test("hayateRememberCreatedTask は作成タスクを先頭に追加し、上限時は古い自動追加枠のみ差し替えて手動選択を保護する", () => {
  const src = readFileSync("public/live/hayate-contexts.js", "utf8");
  const remember = runInNewContext(`${src}\nhayateRememberCreatedTask`) as (
    items: Record<string, unknown>[],
    task: Record<string, unknown> | null,
  ) => Record<string, unknown>[] | null;

  assert.equal(remember([], null), null);
  assert.equal(remember([], { kind: "instruction", hook: "on_claim" }), null);
  assert.equal(remember([], { kind: "task", taskId: "" }), null);

  const task = (id: string, num: number) => ({ kind: "task", taskId: id, number: num, title: `タスク${num}` });

  const first = remember([], task("t1", 1));
  assert.ok(first);
  assert.equal(first.length, 1);
  assert.equal(first[0]?.taskId, "t1");
  assert.equal(first[0]?.sent, true);
  assert.equal(first[0]?.autoCreated, true);

  // 重複追加時は増やさず先頭へ移動しフラグを維持する
  const withSecond = remember(first, task("t2", 2))!;
  assert.deepEqual(
    Array.from(withSecond, (x) => x.taskId),
    ["t2", "t1"],
  );
  const reordered = remember(withSecond, task("t1", 1))!;
  assert.deepEqual(
    Array.from(reordered, (x) => x.taskId),
    ["t1", "t2"],
  );
  assert.equal(reordered[0]?.sent, true);
  assert.equal(reordered[0]?.autoCreated, true);

  // 上限5件で手動選択が4件・自動追加が1件ある場合は古い自動追加だけを差し替える
  const mixed = [
    { ...task("m1", 10), sent: true },
    { ...task("a1", 11), sent: true, autoCreated: true },
    { ...task("m2", 12), pinned: true },
    { ...task("a2", 13), sent: true, autoCreated: true },
    { ...task("m3", 14), sent: false },
  ];
  const replaced = remember(mixed, task("a3", 15));
  assert.ok(replaced);
  assert.equal(replaced.length, 5);
  assert.deepEqual(
    Array.from(replaced, (x) => x.taskId),
    ["a3", "m1", "a1", "m2", "m3"],
  );

  // 上限5件すべてが手動選択の場合は上書きせず null を返す
  const allManual = ["m1", "m2", "m3", "m4", "m5"].map((id, idx) => ({ ...task(id, idx + 1), sent: true }));
  assert.equal(remember(allManual, task("a6", 6)), null);
});

test("parseLiveInstructionContexts と parseLiveClientMessage はタスクとAIへの指示の合計上限5件と種別・キー制約を検証する", () => {
  // 正常系
  assert.deepEqual(parseLiveInstructionContexts(undefined), []);
  assert.deepEqual(parseLiveInstructionContexts([]), []);
  assert.deepEqual(parseLiveInstructionContexts([{ kind: "instruction", hook: "on_claim" }]), [
    { kind: "instruction", hook: "on_claim" },
  ]);

  // 異常系: タスク混入・上限超過・配列以外
  assert.equal(parseLiveInstructionContexts([{ kind: "task", taskId: "t1" }]), undefined);
  assert.equal(parseLiveInstructionContexts("invalid"), undefined);
  assert.equal(
    parseLiveInstructionContexts(
      [
        { kind: "instruction", hook: "on_claim" },
        { kind: "instruction", hook: "before_review" },
      ],
      1,
    ),
    undefined,
  );

  // Live selection フレーム: 合計 5 件まで許容、6 件以上は拒否
  const ok = parseLiveClientMessage(
    JSON.stringify({
      type: "selection",
      taskIds: ["t1", "t2", "t3"],
      instructions: [
        { kind: "instruction", hook: "on_claim" },
        { kind: "instruction_overview" },
      ],
    }),
  );
  assert.deepEqual(ok, {
    type: "selection",
    taskIds: ["t1", "t2", "t3"],
    instructions: [
      { kind: "instruction", hook: "on_claim" },
      { kind: "instruction_overview" },
    ],
  });

  // 合計 6 件 (4 + 2) -> 拒否
  assert.equal(
    parseLiveClientMessage(
      JSON.stringify({
        type: "selection",
        taskIds: ["t1", "t2", "t3", "t4"],
        instructions: [
          { kind: "instruction", hook: "on_claim" },
          { kind: "instruction", hook: "before_review" },
        ],
      }),
    ),
    undefined,
  );

  // タスクが instructions に紛れ込んだ場合 -> 拒否
  assert.equal(
    parseLiveClientMessage(
      JSON.stringify({
        type: "selection",
        taskIds: [],
        instructions: [{ kind: "task", taskId: "t1" }],
      }),
    ),
    undefined,
  );

  // 未知のトップレベルキー / 未知の指示キー / 重複 / ボード専用フックに projectId -> 拒否
  assert.equal(
    parseLiveClientMessage(JSON.stringify({ type: "selection", taskIds: [], extra: true })),
    undefined,
  );
  assert.equal(
    parseLiveClientMessage(
      JSON.stringify({
        type: "selection",
        taskIds: [],
        instructions: [{ kind: "instruction", hook: "on_claim", extra: "x" }],
      }),
    ),
    undefined,
  );
  assert.equal(
    parseLiveClientMessage(
      JSON.stringify({
        type: "selection",
        taskIds: [],
        instructions: [
          { kind: "instruction", hook: "on_claim" },
          { kind: "instruction", hook: "on_claim" },
        ],
      }),
    ),
    undefined,
  );
  assert.equal(
    parseLiveClientMessage(
      JSON.stringify({
        type: "selection",
        taskIds: [],
        instructions: [{ kind: "instruction", hook: "on_intake", projectId: "p1" }],
      }),
    ),
    undefined,
  );

  // instructions が空配列のときは省略形と揃える
  assert.deepEqual(
    parseLiveClientMessage(JSON.stringify({ type: "selection", taskIds: ["t1"], instructions: [] })),
    { type: "selection", taskIds: ["t1"] },
  );
});

test("handleLiveWebSocket は get_selected_tasks で AIへの指示を返し、個人プロジェクト境界・共有プロジェクト境界を厳格に強制する", async (t) => {
  const { db, actor, member } = await fixture(t);
  const env: LiveRelayEnv = {
    ...liveEnv,
    BETTER_AUTH_SECRET: fakeSecret,
    BETTER_AUTH_URL: "https://taka.example.test",
    WEB_LIMIT: { limit: async () => ({ success: true }) },
  };
  let clock = 1_760_000_000_000;
  const nowFn = () => clock;

  const projA = await saveProject(db, actor, { name: "案件A", color: "#205bda" });
  const projB = await saveProject(db, actor, { name: "案件B", color: "#0b875b" });
  const taskA = await saveRequest(db, actor, {
    title: "仕様書の更新",
    projectId: projA.id,
    requestId: crypto.randomUUID(),
  });

  // ボード全体・案件A・案件B それぞれの AIへの指示を設定
  await updateInstructions(db, actor, {
    version: 0,
    hook: "on_claim",
    instructions: "オーナー個人ボード秘密ルール",
  });
  await updateInstructions(db, actor, {
    version: 1,
    project_id: projA.id,
    hook: "on_claim",
    instructions: "案件Aの共有ルール",
  });
  await updateInstructions(db, actor, {
    version: 2,
    project_id: projB.id,
    hook: "on_claim",
    instructions: "案件Bだけの機密ルール",
  });

  // projA を member に共有する
  const invite = await createInviteLink(
    db,
    actor,
    projA.id,
    { role: "editor", expiresInDays: 7, maxUses: 5 },
    { origin: "https://taka.example.test", now: new Date(clock) },
  );
  const inviteToken = invite.url.split("/invite/")[1]!;
  await acceptInviteToken(
    db,
    member,
    { token: inviteToken },
    { email: "member@example.test", emailVerified: true },
    new Date(clock),
  );

  const openSession = async (targetActor: typeof actor, projectId?: string) => {
    const grant = await createLiveSession(
      db,
      targetActor,
      { consent: true, workspace: true, ...(projectId ? { projectId } : {}) },
      env,
      fakeSecret,
      undefined,
      undefined,
      undefined,
      new Date(clock),
    );
    const pairClient = makeFakeSocket();
    const pairServer = makeFakeSocket();
    const upstream = makeFakeSocket();
    const req = new Request(`https://taka.example.test${liveWsPath}`, {
      method: "GET",
      headers: {
        Upgrade: "websocket",
        Origin: "https://taka.example.test",
        "CF-Connecting-IP": "192.0.2.55",
        "Sec-WebSocket-Protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}${grant.ticket}`,
      },
    });
    let finished: Promise<unknown> | undefined;
    const res = await handleLiveWebSocket(req, env, {
      createDb: () => db,
      now: nowFn,
      connect: async () => upstream,
      createPair: () => ({ 0: pairClient, 1: pairServer }),
      createUpgradeResponse: (ws) => ({ status: 101, webSocket: ws }) as unknown as Response,
      ctx: {
        waitUntil(p) {
          finished = p;
        },
      },
    });
    assert.equal(res.status, 101);
    upstream.emitMessage({ setupComplete: {} });
    return {
      pairServer,
      upstream,
      async close() {
        pairServer.emitClose(1000);
        await finished;
      },
    };
  };

  // 1. 個人プロジェクト(projA)指定の Live セッション
  const personal = await openSession(actor, projA.id);
  try {
    personal.pairServer.emitMessage({
      type: "selection",
      taskIds: [taskA.id],
      instructions: [{ kind: "instruction", hook: "on_claim", projectId: projA.id }],
    });
    personal.upstream.emitMessage({
      toolCall: { functionCalls: [{ id: "c1", name: "get_selected_tasks", args: {} }] },
    });
    const r1 = await liveReplies(personal.upstream, 0);
    assert.equal(r1[0]?.response.total, 1);
    assert.match(JSON.stringify(r1[0]?.response.instructions), /案件Aの共有ルール/);
    assert.ok(!JSON.stringify(r1[0]?.response).includes(taskA.id));

    // 別プロジェクト(projB)の指示を送りつけた場合は selection_unavailable で拒否する
    personal.pairServer.emitMessage({
      type: "selection",
      taskIds: [],
      instructions: [{ kind: "instruction", hook: "on_claim", projectId: projB.id }],
    });
    personal.upstream.emitMessage({
      toolCall: { functionCalls: [{ id: "c2", name: "get_selected_tasks", args: {} }] },
    });
    const r2 = await liveReplies(personal.upstream, 1);
    assert.deepEqual(r2[0]?.response, { error: "selection_unavailable" });
    assert.doesNotMatch(JSON.stringify(personal.upstream.sent), /案件Bだけの機密ルール/);
  } finally {
    await personal.close();
  }

  // 2. 共有プロジェクト(projA)のコラボレーターセッション
  clock += 5_000;
  const shared = await openSession(member, projA.id);
  try {
    // 共有プロジェクト自身の指示は参照でき、オーナー個人ボードルールは含めない
    shared.pairServer.emitMessage({
      type: "selection",
      taskIds: [],
      instructions: [{ kind: "instruction", hook: "on_claim", projectId: projA.id }],
    });
    shared.upstream.emitMessage({
      toolCall: { functionCalls: [{ id: "s1", name: "get_selected_tasks", args: {} }] },
    });
    const s1 = await liveReplies(shared.upstream, 0);
    assert.match(JSON.stringify(s1[0]?.response.instructions), /案件Aの共有ルール/);
    assert.doesNotMatch(JSON.stringify(s1[0]?.response), /オーナー個人ボード秘密ルール/);

    // 共有セッションからボード全体（projectId なし）や他プロジェクト（projB）を要求すると拒否
    shared.pairServer.emitMessage({
      type: "selection",
      taskIds: [],
      instructions: [{ kind: "instruction", hook: "on_claim" }],
    });
    shared.upstream.emitMessage({
      toolCall: { functionCalls: [{ id: "s2", name: "get_selected_tasks", args: {} }] },
    });
    const s2 = await liveReplies(shared.upstream, 1);
    assert.deepEqual(s2[0]?.response, { error: "selection_unavailable" });

    shared.pairServer.emitMessage({
      type: "selection",
      taskIds: [],
      instructions: [{ kind: "instruction", hook: "on_claim", projectId: projB.id }],
    });
    shared.upstream.emitMessage({
      toolCall: { functionCalls: [{ id: "s3", name: "get_selected_tasks", args: {} }] },
    });
    const s3 = await liveReplies(shared.upstream, 2);
    assert.deepEqual(s3[0]?.response, { error: "selection_unavailable" });
    assert.doesNotMatch(JSON.stringify(shared.upstream.sent), /オーナー個人ボード秘密ルール|案件Bだけの機密ルール/);
  } finally {
    await shared.close();
  }
});

test("bridgeLiveSession は get_selected_tasks 実行中に instructions だけ変更された場合も selection_changed で保護する", async (t) => {
  const { db, actor } = await fixture(t);
  const task = await saveRequest(db, actor, { title: "レース確認", requestId: crypto.randomUUID() });
  const client = makeFakeSocket();
  const upstream = makeFakeSocket();
  const ticket = {
    sid: "sid-inst-race",
    uid: actor.userId!,
    bid: actor.boardId,
    cid: "hayate",
    vp: "Puck",
    gh: false,
    dur: 60,
    workspace: true as const,
    exp: Date.now() + 60_000,
  };
  const run = boardTools(db, actor, new Date());
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });

  bridgeLiveSession({
    client,
    upstream,
    ticket,
    model: liveGatewayModel,
    toolsProfile: withLiveWorkspace(selectHayateTools()),
    async executeTool(call, selection) {
      started();
      await paused;
      return run(call, selection);
    },
  });
  t.after(() => client.emitClose());
  upstream.emitMessage({ setupComplete: {} });
  client.emitMessage({
    type: "selection",
    taskIds: [task.id],
    instructions: [{ kind: "instruction", hook: "on_claim" }],
  });
  upstream.emitMessage({
    toolCall: { functionCalls: [{ id: "r1", name: "get_selected_tasks", args: {} }] },
  });
  await entered;
  // taskIds は同じまま instructions だけを差し替える
  client.emitMessage({
    type: "selection",
    taskIds: [task.id],
    instructions: [{ kind: "instruction", hook: "before_review" }],
  });
  release();
  const replies = await liveReplies(upstream, 0);
  assert.deepEqual(replies, [{ id: "r1", name: "get_selected_tasks", response: { error: "selection_changed" } }]);
});

test("hayate-prompt は添付・作成済みコンテキストのタスクを指示語の最優先対象にし、編集時の新規作成フォールバックを抑止する", () => {
  assert.match(instructions, /さっき作ったタスク/);
  assert.match(instructions, /新規作成で代用しません/);
  assert.doesNotMatch(instructions, /propose_action|propose_task|search_tasks/);
  assert.match(guidance.get_selected_tasks, /選択中タスクとAIへの指示/);
  assert.match(guidance.propose_action, /新規タスク作成で代用せず propose_action/);
  assert.doesNotMatch(guidance.propose_action, /propose_task/);
});
