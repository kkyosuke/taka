import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { saveAttachment } from "../../src/server/attachments/service.ts";
import type { AttachmentBucket } from "../../src/server/attachments/storage.ts";
import { createGeminiGatewayAdvisor } from "../../src/server/intake-runner/gemini-gateway.ts";
import { runHayate } from "../../src/server/intake-runner/runner.ts";
import {
  addGithub,
  beginGithub,
  finishGithub,
  githubConfig,
  githubRead,
} from "../../src/server/integrations/github.ts";
import {
  connectLiveGatewaySocket,
  runLiveGatewayProbe,
  type LiveGatewayConfig,
  type LiveSocket,
} from "../../src/server/live/gateway.ts";
import { parseLiveServerMessage } from "../../src/server/live/protocol.ts";
import {
  bridgeLiveSession,
  handleLiveWebSocket,
  type HandleLiveWebSocketOptions,
} from "../../src/server/live/relay.ts";
import {
  LIVE_WS_SUBPROTOCOL,
  LIVE_WS_TICKET_PREFIX,
  signLiveTicket,
} from "../../src/server/live/session.ts";
import { reviewAction } from "../../src/server/tasks/github-reviews.ts";
import { resolveHayateInput } from "../../src/server/tasks/hayate-contexts.ts";
import { boardTools, selectHayateTools } from "../../src/server/tasks/hayate-tools.ts";
import { controlTask, recordEvent, saveRequest, writeTask } from "../../src/server/tasks/service.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";
import { catalog } from "../../src/ui/companions.ts";

type TestPair = ReturnType<NonNullable<HandleLiveWebSocketOptions["createPair"]>>;

class FakeSocket implements LiveSocket {
  binaryType = "arraybuffer";
  sent: string[] = [];
  closed = false;
  closeCode?: number;
  closeReason?: string;
  private listeners = new Map<string, Set<(event: never) => void>>();

  accept() {}
  send(data: string | ArrayBuffer | ArrayBufferView) {
    this.sent.push(typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer));
  }
  close(code?: number, reason?: string) {
    if (this.closed) return;
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
    this.emit("close", { code, reason });
  }
  addEventListener(type: "message", listener: (event: { data: string | ArrayBuffer | Uint8Array | Blob }) => void): void;
  addEventListener(type: "close", listener: (event: { code?: number; reason?: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
  addEventListener(type: string, listener: (...args: never[]) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener as (event: never) => void);
  }
  emit(type: string, event: unknown) {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) (fn as (ev: unknown) => void)(event);
  }
}

function setupDb(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT, emailVerified INTEGER NOT NULL DEFAULT 1);
    INSERT INTO user VALUES
      ('u1','所有者','u1@example.test',1),
      ('u2','閲覧者','u2@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b1','u1',0),('b2','u2',0);
    INSERT INTO board_plan(board_id,plan_id,tier,plan_tier,updated_at) VALUES
      ('b1','pro','premium','apex',0),('b2','pro','premium','apex',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES
      ('a1','b1','AI1',0),
      ('a2','b2','AI2',0);
    INSERT INTO project(id,board_id,name,color,created_at) VALUES
      ('p1','b1','共有案件','#2563eb',0);
    INSERT INTO project_member(project_id,board_id,user_id,role,invited_by,joined_at,updated_at) VALUES
      ('p1','b1','u2','viewer','u1',0,0);
  `);
  return { sqlite, db: localDatabase(sqlite) };
}

test("Live protocol と relay は serverContent 同梱 usageMetadata・入力専用 usage・totalTokenCount を捕捉して上限終了する", () => {
  // 1. serverContent + usageMetadata (入力専用 / totalTokenCount 付き)
  const combined = parseLiveServerMessage(
    JSON.stringify({
      serverContent: { modelTurn: { parts: [{ text: "こんにちは" }] }, turnComplete: true },
      usageMetadata: { promptTokenCount: 1500, totalTokenCount: 2000 },
    }),
  );
  assert.ok(combined && combined.kind === "serverContent");
  assert.deepEqual("usage" in combined ? combined.usage : undefined, {
    input: 1500,
    output: 0,
    total: 2000,
  });

  // 2. relay が serverContent 同梱 usageMetadata で maxSessionTotalTokens 超過を終了する
  const client = new FakeSocket();
  const upstream = new FakeSocket();
  let finishSummary: { outcome: string; usage?: { input: number; output: number } } | undefined;
  bridgeLiveSession({
    client,
    upstream,
    ticket: {
      sid: "s1",
      uid: "u1",
      bid: "b1",
      cid: "hayate",
      vp: "zephyr",
      gh: false,
      dur: 60,
      exp: Date.now() + 20_000,
    },
    model: "gemini-2.5-flash",
    toolsProfile: selectHayateTools(),
    executeTool: async () => undefined,
    limits: { maxSessionTotalTokens: 1000 },
    onFinish: (summary) => {
      finishSummary = summary;
    },
  });
  upstream.emit("message", { data: JSON.stringify({ setupComplete: {} }) });
  upstream.emit("message", {
    data: JSON.stringify({
      serverContent: { modelTurn: { parts: [{ text: "上限超過" }] } },
      usageMetadata: { promptTokenCount: 400, totalTokenCount: 1500 },
    }),
  });
  assert.equal(finishSummary?.outcome, "token_limit");
  assert.deepEqual(finishSummary?.usage, { input: 400, output: 0 });
  assert.equal(upstream.closed, true);
});

test("Live gateway/relay は接続タイムアウト signal・遅延 probe ソケット解放・接続遅延後の残りリース時間短縮とクリーンアップを行う", async (t) => {
  const { db } = setupDb(t);
  const validAccount = "a".repeat(32);
  const validToken = "t".repeat(24);
  const validKey = "k".repeat(24);
  const config: LiveGatewayConfig = {
    stage: "dev",
    accountId: validAccount,
    gatewayId: "taka-intake-dev",
    gatewayToken: validToken,
    geminiApiKey: validKey,
    model: "gemini-2.5-flash",
  };

  // 1. connectLiveGatewaySocket が接続待機中のみ AbortSignal を有効にし、101 確立後は timeoutMs 経過後も abort しない
  let receivedSignal: AbortSignal | null | undefined;
  const fakeSocket = new FakeSocket();
  const connectedSocket = await connectLiveGatewaySocket(
    config,
    async (_input, init) => {
      receivedSignal = init?.signal;
      // workerd の AbortableWebSocket と同様に、確立後の abort でソケットが強制切断される挙動を再現する
      receivedSignal?.addEventListener("abort", () => fakeSocket.close(1006, "aborted"), { once: true });
      return { status: 101, webSocket: fakeSocket } as unknown as Response;
    },
    25,
  );
  assert.equal(connectedSocket, fakeSocket);
  assert.ok(receivedSignal instanceof AbortSignal);
  assert.equal(receivedSignal.aborted, false);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(receivedSignal.aborted, false, "101 確立後に接続タイムアウト signal が発火してはいけない");
  assert.equal(fakeSocket.closed, false, "101 確立後に AbortableWebSocket が強制切断されてはいけない");

  // 1b. ハンドシェイクが timeoutMs を超えてハングした場合は signal が abort され、汎用 AbortError でも LiveConnectTimeoutError へ変換される
  let hangingSignal: AbortSignal | null | undefined;
  const hangingFetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    hangingSignal = init?.signal;
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), {
        once: true,
      });
    });
  }) as typeof fetch;
  await assert.rejects(
    connectLiveGatewaySocket(config, hangingFetcher, 25),
    (err: unknown) => err instanceof Error && err.name === "LiveConnectTimeoutError",
  );
  assert.equal(hangingSignal?.aborted, true);
  assert.deepEqual(
    await runLiveGatewayProbe(
      {
        TAKA_STAGE: "dev",
        CLOUDFLARE_ACCOUNT_ID: validAccount,
        INTAKE_GATEWAY: "taka-intake-dev",
        AI_GATEWAY_TOKEN: validToken,
        GEMINI_API_KEY: validKey,
      },
      (cfg) => connectLiveGatewaySocket(cfg, hangingFetcher, 25),
      500,
    ),
    { status: "failed", stage: "upgrade", code: "timeout" },
  );

  // 1c. タイムアウト発火直後に遅延解決するレースでもソケットを閉じて LiveConnectTimeoutError で拒否する
  const racedSocket = new FakeSocket();
  await assert.rejects(
    connectLiveGatewaySocket(
      config,
      async () => {
        await new Promise((r) => setTimeout(r, 45));
        return { status: 101, webSocket: racedSocket } as unknown as Response;
      },
      15,
    ),
    (err: unknown) => err instanceof Error && err.name === "LiveConnectTimeoutError",
  );
  assert.equal(racedSocket.closed, true);

  // 1d. 非 101 応答後もタイマーが解除され、後から signal が abort されない
  let rejectedSignal: AbortSignal | null | undefined;
  await assert.rejects(
    connectLiveGatewaySocket(
      config,
      async (_input, init) => {
        rejectedSignal = init?.signal;
        return new Response("forbidden", { status: 403 });
      },
      25,
    ),
  );
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(rejectedSignal?.aborted, false);

  // 2. runLiveGatewayProbe でタイムアウト後に遅延解決したソケットが閉じられる
  const lateSocket = new FakeSocket();
  let resolveLate!: (s: LiveSocket) => void;
  const probePromise = runLiveGatewayProbe(
    {
      TAKA_STAGE: "dev",
      CLOUDFLARE_ACCOUNT_ID: validAccount,
      INTAKE_GATEWAY: "taka-intake-dev",
      AI_GATEWAY_TOKEN: validToken,
      GEMINI_API_KEY: validKey,
    },
    () => new Promise<LiveSocket>((resolve) => { resolveLate = resolve; }),
    15,
  );
  const outcome = await probePromise;
  assert.deepEqual(outcome, { status: "failed", stage: "upgrade", code: "timeout" });
  resolveLate(lateSocket);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(lateSocket.closed, true);

  // 3. handleLiveWebSocket で upstream 接続中にリースが切れた場合は 502 を返し upstream を閉じる
  let clock = 1_780_000_000_000;
  const secret = "s".repeat(32);
  const sid = randomUUID();
  const ticketToken = signLiveTicket(
    {
      sid,
      uid: "u1",
      bid: "b1",
      cid: "hayate",
      vp: catalog.resolve("hayate").voice.preset,
      gh: false,
      dur: 5,
      exp: clock + 20_000,
    },
    secret,
  );
  await db.run(
    `INSERT INTO live_session(id, user_id, board_id, expires_at, created_at) VALUES ('${sid}', 'u1', 'b1', ${clock + 20_000}, ${clock})`,
  );
  const expiredUpstream = new FakeSocket();
  const res = await handleLiveWebSocket(
    new Request("https://taka.example.test/api/live", {
      headers: {
        upgrade: "websocket",
        origin: "https://taka.example.test",
        "CF-Connecting-IP": "198.51.100.1",
        "sec-websocket-protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}${ticketToken}`,
      },
    }),
    {
      TAKA_STAGE: "dev",
      BETTER_AUTH_URL: "https://taka.example.test",
      BETTER_AUTH_SECRET: secret,
      CLOUDFLARE_ACCOUNT_ID: validAccount,
      INTAKE_GATEWAY: "taka-intake-dev",
      AI_GATEWAY_TOKEN: validToken,
      GEMINI_API_KEY: validKey,
      WEB_LIMIT: { limit: async () => ({ success: true }) },
      AI_LIMIT: { limit: async () => ({ success: true }) },
    },
    {
      createDb: () => db,
      now: () => clock,
      connect: async () => {
        clock += 6_000; // 5 秒リースを超過
        return expiredUpstream;
      },
      createPair: () => [new FakeSocket(), new FakeSocket()] as unknown as TestPair,
    },
  );
  assert.equal(res.status, 502, await res.clone().text());
  assert.equal(expiredUpstream.closed, true);
});

test("saveAttachment は他ボードで使用済みの retryId に対して R2 ステージングせず 409 を返す", async (t) => {
  const { db } = setupDb(t);
  const owner1 = { boardId: "b1", userId: "u1" };
  const owner2 = { boardId: "b2", userId: "u2" };
  const t1 = await writeTask(db, { boardId: "b1", agentId: "a1" }, { title: "ボード1タスク" });
  const t2 = await writeTask(db, { boardId: "b2", agentId: "a2" }, { title: "ボード2タスク" });

  let putCount = 0;
  const objects = new Map<string, Uint8Array>();
  const bucket: AttachmentBucket = {
    put: async (key, data) => {
      putCount += 1;
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data as ArrayBuffer);
      objects.set(key, bytes);
      return {};
    },
    get: async (key) => {
      const bytes = objects.get(key);
      if (!bytes) return null;
      return {
        arrayBuffer: async () => bytes.slice().buffer,
      };
    },
    delete: async (key) => {
      objects.delete(key);
    },
  };
  const pngBytes = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
    "hex",
  );
  const sharedRetryId = randomUUID();
  const makeReq = () =>
    new Request("https://taka.example.test/api/attachments", {
      method: "POST",
      headers: {
        "content-type": "image/png",
        "x-attachment-name": "a.png",
        "x-attachment-retry-id": sharedRetryId,
      },
      body: pngBytes,
    });

  await saveAttachment(db, owner1, t1.id, makeReq(), bucket);
  assert.equal(putCount, 1);

  await assert.rejects(
    saveAttachment(db, owner2, t2.id, makeReq(), bucket),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  // 衝突する retryId のため R2 へ新規ステージングされていないこと
  assert.equal(putCount, 1);
});

const testGhConfig = githubConfig({
  BETTER_AUTH_URL: "https://taka.example.test",
  BETTER_AUTH_SECRET: "local".repeat(10),
  TAKA_GITHUB_CLIENT_ID: "demo-client",
  TAKA_GITHUB_CLIENT_SECRET: "example".repeat(4),
  TAKA_GITHUB_APP_SLUG: "demo",
})!;

async function connectGithubForTest(
  db: ReturnType<typeof localDatabase>,
  userId: string,
  tokenBody: Record<string, unknown>,
) {
  await addGithub(db, userId);
  const session = { userId, sessionId: `sess-${userId}` };
  const url = new URL((await beginGithub(db, testGhConfig, session))!);
  url.searchParams.set("code", "sample");
  const status = await finishGithub(db, testGhConfig, session, url.searchParams, async (input) =>
    Response.json(String(input).endsWith("/user") ? { id: 101, login: "octo" } : tokenBody),
  );
  assert.equal(status, "connected");
}

test("reviewAction は INSERT 直前の GitHub 切断レースで 500 ではなく 403 を返す", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  await connectGithubForTest(db, "u1", { access_token: "gho_valid" });

  const origPrepare = sqlite.prepare.bind(sqlite);
  let disconnected = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!disconnected && /insert into [`"]task[`"]/i.test(sqlText)) {
      disconnected = true;
      origPrepare("UPDATE github_connection SET credential = '' WHERE user_id = 'u1'").run();
    }
    return stmt;
  }) as typeof sqlite.prepare;
  t.after(() => {
    sqlite.prepare = origPrepare;
  });

  await assert.rejects(
    reviewAction(
      db,
      owner,
      {
        boardId: "b1",
        id: "PR_kwDO_race1",
        title: "Fix race",
        url: "https://github.com/org/repo/pull/1",
      },
      "task",
      {
        config: testGhConfig,
        send: async () =>
          Response.json({
            data: {
              node: {
                id: "PR_kwDO_race1",
                number: 1,
                title: "Fix race",
                url: "https://github.com/org/repo/pull/1",
                state: "OPEN",
                isDraft: false,
                updatedAt: "2026-06-01T00:00:00Z",
                author: { login: "alice" },
                repository: { nameWithOwner: "org/repo" },
                reviewRequests: { nodes: [{ requestedReviewer: { databaseId: 101 } }] },
              },
            },
          }),
      },
    ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  assert.equal(disconnected, true);
});

test("githubRead は並行リフレッシュ競合時に新しいトークンを消去せず読み取りを継続できる", async (t) => {
  const { sqlite, db } = setupDb(t);
  // 1. まず新しいトークンを封印した ciphertext を取得し、その後で期限切れトークンへ戻す
  await connectGithubForTest(db, "u1", {
    access_token: "gho_fresh",
    refresh_token: "ghr_fresh",
    expires_in: 3600,
  });
  const freshCred = (
    sqlite.prepare("SELECT credential FROM github_connection WHERE user_id = 'u1'").get() as {
      credential: string;
    }
  ).credential;

  await connectGithubForTest(db, "u1", {
    access_token: "gho_old",
    refresh_token: "ghr_old",
    expires_in: 1,
  });

  const send: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/login/oauth/access_token")) {
      // 別リクエストが先にリフレッシュ完了して DB を freshCred へ更新し、旧 refresh_token が失効した状況を再現
      sqlite
        .prepare("UPDATE github_connection SET credential = ? WHERE user_id = 'u1'")
        .run(freshCred);
      return Response.json({ error: "bad_refresh_token" }, { status: 200 });
    }
    const auth = new Headers(init?.headers).get("authorization");
    assert.equal(auth, "Bearer gho_fresh");
    return Response.json({ data: { viewer: { login: "octo" } } });
  };

  let res: Awaited<ReturnType<typeof githubRead>> | undefined;
  await assert.doesNotReject(async () => {
    res = await githubRead(db, testGhConfig, "u1", send, {
      query: "{ viewer { login } }",
      variables: {},
    });
  });
  assert.deepEqual(res?.data, { data: { viewer: { login: "octo" } } });
  const stored = sqlite
    .prepare("SELECT credential FROM github_connection WHERE user_id = 'u1'")
    .get() as { credential: string };
  assert.equal(stored.credential, freshCred);

  // 2. API 呼び出し中に別リクエストがトークンを回転させても stillLinked が古い暗号文一致で誤切断せず、新しい資格情報も保持する
  await connectGithubForTest(db, "u1", {
    access_token: "gho_rotated",
    refresh_token: "ghr_rotated",
    expires_in: 3600,
  });
  const rotatedCred = (
    sqlite.prepare("SELECT credential FROM github_connection WHERE user_id = 'u1'").get() as {
      credential: string;
    }
  ).credential;
  sqlite
    .prepare("UPDATE github_connection SET credential = ? WHERE user_id = 'u1'")
    .run(freshCred);
  let res2: Awaited<ReturnType<typeof githubRead>> | undefined;
  await assert.doesNotReject(async () => {
    res2 = await githubRead(
      db,
      testGhConfig,
      "u1",
      async () => {
        sqlite
          .prepare("UPDATE github_connection SET credential = ? WHERE user_id = 'u1'")
          .run(rotatedCred);
        return Response.json({ data: { viewer: { login: "octo" } } });
      },
      { query: "{ viewer { login } }", variables: {} },
    );
  });
  assert.deepEqual(res2?.data, { data: { viewer: { login: "octo" } } });
  const stored2 = sqlite
    .prepare("SELECT credential FROM github_connection WHERE user_id = 'u1'")
    .get() as { credential: string };
  assert.equal(stored2.credential, rotatedCred);
});

test("hayate-tools と hayate-contexts は中止済み・閲覧専用タスクへの返信提案/questionId付与とNFKC展開超過keywordを拒否する", async (t) => {
  const { db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const viewer = { boardId: "b2", userId: "u2" };
  const ai1 = { boardId: "b1", agentId: "a1" };
  const now = new Date();

  const tq = await writeTask(db, ai1, { title: "確認待ちタスク", projectId: "p1" });
  const claimed = await recordEvent(
    db,
    ai1,
    tq.id,
    "claim",
    { version: 0, assignedOnly: false },
    undefined,
    new Date(now.getTime() + 1000),
  );
  const qEv = await recordEvent(
    db,
    ai1,
    tq.id,
    "questions",
    { version: claimed.version, message: "どうしますか？" },
    undefined,
    new Date(now.getTime() + 2000),
  );

  // 1. 閲覧者には questionId を返さない（所有者には返す）
  const ownerActiveCtx = await resolveHayateInput(db, owner, [{ kind: "task", taskId: tq.id }]);
  assert.ok(ownerActiveCtx.questionId);
  const viewerCtx = await resolveHayateInput(db, viewer, [{ kind: "task", taskId: tq.id }]);
  assert.equal(viewerCtx.questionId, undefined);

  // 2. タスクが中止済み（latestKind は question のまま status=cancelled）の場合は questionId も propose_action(reply) も不可
  await controlTask(db, owner, tq.id, "cancel", { version: qEv.version });
  const cancelledCtx = await resolveHayateInput(db, owner, [{ kind: "task", taskId: tq.id }]);
  assert.equal(cancelledCtx.questionId, undefined);

  const exec = boardTools(db, owner, new Date(now.getTime() + 3000));
  const replyProposal = await exec(
    { name: "propose_action", args: { action: "reply", message: "お願いします" } },
    { taskIds: [tq.id] },
  );
  assert.deepEqual(replyProposal?.data, { error: "question_unavailable" });

  // 3. NFKC 正規化後に 500 文字を超える keyword（例: '℡'×300 -> 'tel'×300 = 900文字）はスキーマ段階で拒否され undefined を返す（searchHistory へ渡って例外にならない）
  let nfkcOver: unknown = "unexpected";
  await assert.doesNotReject(async () => {
    nfkcOver = await exec({
      name: "search_tasks",
      args: { keyword: "℡".repeat(300) },
    });
  });
  assert.equal(nfkcOver, undefined);
});

test("gemini-gateway は thought パート同梱レスポンスを受理し、runner は DB 更新例外時に予約した AI 枠を返却する", async (t) => {
  // 1. thought パート + JSON パートを受理する
  const advisor = createGeminiGatewayAdvisor(
    { model: "gemini-2.5-flash", geminiApiKey: "test-key-" + "0".repeat(12) },
    async () =>
      Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                { thought: true, text: "internal reasoning" },
                { text: JSON.stringify({ candidate: "c1", reason: "related_completions" }) },
              ],
            },
          },
        ],
      }),
  );
  const decision = await advisor({
    topics: ["testing"],
    candidates: [{ alias: "c1", relatedCompletions: 3 }],
  });
  assert.deepEqual(decision, { candidate: "c1", reason: "related_completions" });

  // 2. runHayate で reserveAiCall 後の task UPDATE が例外を投げた場合、予約した AI 回数を返却する
  const { sqlite, db } = setupDb(t);
  const ai1 = { boardId: "b1", agentId: "a1" };
  const owner = { boardId: "b1", userId: "u1" };
  sqlite.exec(`
    INSERT INTO legal_acceptance(user_id, kind, version, accepted_at)
    SELECT 'u1', kind, max(version), 1 FROM legal_document GROUP BY kind;
  `);
  // 過去完了実績を作成（a1 が "testing" トピックの完了実績を持つ）
  for (let i = 0; i < 2; i++) {
    const done = await writeTask(db, ai1, { title: `テスト回帰検証 ${i}`, description: "playwright テスト確認" });
    const c = await recordEvent(db, ai1, done.id, "claim", { version: 0, assignedOnly: false });
    await recordEvent(db, ai1, done.id, "complete", { version: c.version, message: "検証完了" });
  }
  const quick = await saveRequest(db, owner, {
    quickText: "テストの回帰検証依頼\nplaywright でテストを確認してください",
    geminiBoardId: "b1",
    requestId: randomUUID(),
  });
  sqlite
    .prepare("UPDATE task SET hayate_until = ? WHERE id = ?")
    .run(Date.now() + 60_000, quick.id);

  const origPrepare = sqlite.prepare.bind(sqlite);
  let threwOnChecking = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!threwOnChecking && /update [`"]task[`"] set [`"]hayate_decision[`"]/i.test(sqlText)) {
      threwOnChecking = true;
      throw new Error("simulated D1 failure");
    }
    return stmt;
  }) as typeof sqlite.prepare;
  t.after(() => {
    sqlite.prepare = origPrepare;
  });

  await runHayate(db, owner, quick.id, async () => ({
    candidate: "c1",
    reason: "related_completions",
  }));
  assert.equal(threwOnChecking, true);
  const usageRow = sqlite
    .prepare("SELECT coalesce(sum(used_count), 0) AS total FROM board_ai_usage WHERE board_id = 'b1'")
    .get() as { total: number };
  assert.equal(usageRow.total, 0);
});
