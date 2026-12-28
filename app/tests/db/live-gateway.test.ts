import assert from "node:assert/strict";
import { test } from "node:test";
import { liveGatewayModel } from "../../src/server/ai-usage.ts";
import {
  buildLiveAudioChunk,
  buildLiveClientText,
  buildLiveRealtimeText,
  buildLiveSetupMessage,
  buildLiveToolResponse,
  isValidLiveVoiceName,
  LIVE_INPUT_SAMPLE_RATE,
  LIVE_MAX_MESSAGE_BYTES,
  parseLiveServerMessage,
  readLiveMessageData,
} from "../../src/server/live/protocol.ts";
import {
  connectLiveGatewaySocket,
  LiveGatewayUpgradeError,
  liveGatewayAvailable,
  liveGatewayConfig,
  liveGatewayEndpoint,
  liveGatewayHeaders,
  liveGatewayRequestUrl,
  runLiveGatewayProbe,
  type LiveGatewayEnv,
  type LiveSocket,
} from "../../src/server/live/gateway.ts";
import { liveProbePath, liveProbeProof, probeLiveGateway } from "../../src/server/live/probe.ts";
import { checkLiveGateway } from "../../scripts/check-live-gateway.ts";

function createFakeSocket(
  onSend: (
    payload: Record<string, unknown>,
    emit: (data: unknown) => void,
    close: (code?: number, reason?: string) => void,
  ) => void,
): LiveSocket & { closed: boolean; sent: string[] } {
  const listeners: Record<string, ((ev: unknown) => void)[]> = { message: [], close: [], error: [] };
  const socket = {
    closed: false,
    sent: [] as string[],
    send(data: string) {
      socket.sent.push(data);
      const parsed = JSON.parse(data) as Record<string, unknown>;
      queueMicrotask(() => {
        if (!socket.closed) {
          onSend(
            parsed,
            (msg) => {
              const raw =
                typeof msg === "string" ||
                msg instanceof ArrayBuffer ||
                msg instanceof Uint8Array ||
                msg instanceof Blob
                  ? msg
                  : JSON.stringify(msg);
              for (const fn of listeners.message) fn({ data: raw });
            },
            (code = 1000, reason = "closed") => {
              socket.closed = true;
              for (const fn of listeners.close) fn({ code, reason });
            },
          );
        }
      });
    },
    close() {
      socket.closed = true;
    },
    addEventListener(type: "message" | "close" | "error", listener: (ev: never) => void) {
      listeners[type].push(listener as (ev: unknown) => void);
    },
  };
  return socket;
}

const fakeAigToken = "test-aig-" + "0".repeat(12);
const fakeGeminiKey = "test-key-" + "0".repeat(12);
const fakeCronSecret = "s".repeat(32);

const validEnv: LiveGatewayEnv & { TAKA_CRON_SECRET: string; BETTER_AUTH_URL: string } = {
  TAKA_STAGE: "dev",
  INTAKE_GATEWAY: "taka-intake-dev",
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  AI_GATEWAY_TOKEN: fakeAigToken,
  GEMINI_API_KEY: fakeGeminiKey,
  TAKA_CRON_SECRET: fakeCronSecret,
  BETTER_AUTH_URL: "https://taka.example.test",
};

test("Gemini Live プロトコル生成はモデル・音声・モダリティ・PCM 境界を検証する", () => {
  assert.equal(liveGatewayModel, "gemini-live-1");
  assert.equal(isValidLiveVoiceName("Puck"), true);
  assert.equal(isValidLiveVoiceName("Achernar"), true);
  assert.equal(isValidLiveVoiceName("Zephyr"), true);
  assert.equal(isValidLiveVoiceName("Charon"), true);
  assert.equal(isValidLiveVoiceName("Aoede"), true);
  assert.equal(isValidLiveVoiceName(""), false);
  assert.equal(isValidLiveVoiceName("bad voice"), false);
  assert.equal(isValidLiveVoiceName("1bad"), false);

  const setup = buildLiveSetupMessage({
    model: liveGatewayModel,
    modalities: ["AUDIO"],
    voiceName: "Puck",
    systemInstruction: "簡潔に答えてください。",
    tools: [
      {
        name: "search_tasks",
        description: "検索",
        behavior: "BLOCKING",
        parametersJsonSchema: { type: "object" },
      },
    ],
    transcribeInput: true,
    transcribeOutput: true,
  });
  assert.deepEqual(setup, {
    setup: {
      model: "models/gemini-live-1",
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: "Puck" },
          },
        },
      },
      systemInstruction: { parts: [{ text: "簡潔に答えてください。" }] },
      tools: [
        {
          functionDeclarations: [
            {
              name: "search_tasks",
              description: "検索",
              behavior: "BLOCKING",
              parametersJsonSchema: { type: "object" },
            },
          ],
        },
      ],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  });

  // TEXT-only setup omits speechConfig even if voiceName is supplied.
  const textSetup = buildLiveSetupMessage({
    model: liveGatewayModel,
    modalities: ["TEXT"],
    voiceName: "Puck",
  });
  assert.equal("speechConfig" in (textSetup.setup.generationConfig as Record<string, unknown>), false);

  assert.throws(() => buildLiveSetupMessage({ model: "bad model", modalities: ["TEXT"] }));
  assert.throws(() => buildLiveSetupMessage({ model: liveGatewayModel, modalities: [] }));
  assert.throws(() => buildLiveSetupMessage({ model: liveGatewayModel, modalities: ["AUDIO"], voiceName: "bad voice!" }));

  const chunk = buildLiveAudioChunk("AAAA", LIVE_INPUT_SAMPLE_RATE);
  assert.deepEqual(chunk, {
    realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data: "AAAA" } },
  });
  assert.throws(() => buildLiveAudioChunk("AAAA", 24_000));
  assert.throws(() => buildLiveAudioChunk("not base64!", LIVE_INPUT_SAMPLE_RATE));

  assert.deepEqual(buildLiveRealtimeText("  おはよう  "), {
    realtimeInput: { text: "おはよう" },
  });
  assert.throws(() => buildLiveRealtimeText("   "));
  assert.throws(() => buildLiveRealtimeText("a\0b"));

  assert.deepEqual(buildLiveClientText("  おはよう  "), {
    clientContent: { turns: [{ role: "user", parts: [{ text: "おはよう" }] }], turnComplete: true },
  });
  assert.throws(() => buildLiveClientText("   "));
  assert.throws(() => buildLiveClientText("a\0b"));

  assert.deepEqual(buildLiveToolResponse([{ id: "call-1", name: "search_tasks", response: { total: 2 } }]), {
    toolResponse: { functionResponses: [{ id: "call-1", name: "search_tasks", response: { total: 2 } }] },
  });
  assert.throws(() => buildLiveToolResponse([]));
});

test("Gemini Live サーバーメッセージのパースは setup・音声・字幕・ツール呼び出し・割り込み・上限超過を正しく扱う", () => {
  assert.deepEqual(parseLiveServerMessage(JSON.stringify({ setupComplete: {} })), { kind: "setupComplete" });

  const content = parseLiveServerMessage(
    JSON.stringify({
      serverContent: {
        modelTurn: {
          parts: [
            { thought: true, text: "内部思考" },
            { text: "こんにちは" },
            { inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQID" } },
            { inlineData: { mimeType: "image/png", data: "IGNORED" } },
          ],
        },
        inputTranscription: { text: "今日の予定は？" },
        outputTranscription: { text: "今日は2件です。" },
        turnComplete: true,
        interrupted: false,
      },
    }),
  );
  assert.deepEqual(content, {
    kind: "serverContent",
    audioChunks: [{ mimeType: "audio/pcm;rate=24000", data: "AQID" }],
    text: "こんにちは",
    inputTranscript: "今日の予定は？",
    outputTranscript: "今日は2件です。",
    turnComplete: true,
    interrupted: false,
  });

  const interrupted = parseLiveServerMessage(
    JSON.stringify({ serverContent: { interrupted: true } }),
  );
  assert.deepEqual(interrupted, {
    kind: "serverContent",
    audioChunks: [],
    text: "",
    turnComplete: false,
    interrupted: true,
  });

  assert.deepEqual(
    parseLiveServerMessage(
      JSON.stringify({
        toolCall: { functionCalls: [{ id: "c1", name: "search_tasks", args: { keyword: "請求" } }] },
      }),
    ),
    { kind: "toolCall", calls: [{ id: "c1", name: "search_tasks", args: { keyword: "請求" } }] },
  );

  assert.deepEqual(
    parseLiveServerMessage(JSON.stringify({ toolCallCancellation: { ids: ["c1"] } })),
    { kind: "toolCallCancellation", ids: ["c1"] },
  );

  assert.deepEqual(
    parseLiveServerMessage(JSON.stringify({ goAway: { timeLeft: "30s" } })),
    { kind: "goAway", timeLeft: "30s" },
  );

  assert.deepEqual(
    parseLiveServerMessage(JSON.stringify({ usageMetadata: { promptTokenCount: 120, responseTokenCount: 45 } })),
    { kind: "usage", input: 120, output: 45 },
  );

  // Binary ArrayBuffer and Uint8Array slice with non-zero byteOffset decode cleanly.
  const encodedSetup = new TextEncoder().encode(JSON.stringify({ setupComplete: {} }));
  const padded = new Uint8Array(encodedSetup.byteLength + 4);
  padded.set(encodedSetup, 2);
  const sliced = padded.subarray(2, 2 + encodedSetup.byteLength);
  assert.deepEqual(parseLiveServerMessage(encodedSetup.buffer), { kind: "setupComplete" });
  assert.deepEqual(parseLiveServerMessage(sliced), { kind: "setupComplete" });

  // Upstream error envelopes extract only sanitized allowlisted codes, never body text.
  assert.deepEqual(
    parseLiveServerMessage(JSON.stringify({ error: { code: 400, message: "secret details" } })),
    { kind: "error", code: "400" },
  );
  assert.deepEqual(
    parseLiveServerMessage(JSON.stringify({ success: false, errors: [{ code: 2003, message: "secret" }] })),
    { kind: "error", code: "2003" },
  );
  assert.deepEqual(
    parseLiveServerMessage(JSON.stringify({ error: { code: "bad code with spaces!" } })),
    { kind: "error" },
  );

  // Oversized valid JSON or malformed payloads are safely rejected.
  const oversizedValidJson = JSON.stringify({ setupComplete: {}, pad: "a".repeat(LIVE_MAX_MESSAGE_BYTES) });
  assert.equal(parseLiveServerMessage(oversizedValidJson), undefined);
  assert.equal(parseLiveServerMessage("not-json"), undefined);
  assert.equal(parseLiveServerMessage("[]"), undefined);
});

test("readLiveMessageData は Blob フレームを安全に復元し、サイズ上限超過 Blob を読み込み前に拒否する", async () => {
  const okBlob = new Blob([JSON.stringify({ setupComplete: {} })]);
  const decoded = await readLiveMessageData(okBlob);
  assert.ok(decoded instanceof ArrayBuffer);
  assert.deepEqual(parseLiveServerMessage(decoded), { kind: "setupComplete" });

  const oversizedBlob = new Blob([new Uint8Array(LIVE_MAX_MESSAGE_BYTES + 1)]);
  assert.equal(await readLiveMessageData(oversizedBlob), undefined);
});

test("AI Gateway Realtime WebSockets 設定は必須項目・ログ無効ヘッダー・/google の api_key パラメータを強制する", async () => {
  const cfg = liveGatewayConfig(validEnv);
  assert.ok(cfg);
  assert.equal(cfg.model, liveGatewayModel);
  assert.equal(liveGatewayAvailable(validEnv), true);

  const baseEndpoint = liveGatewayEndpoint(cfg);
  assert.equal(baseEndpoint, `https://gateway.ai.cloudflare.com/v1/${"a".repeat(32)}/taka-intake-dev/google`);
  assert.equal(baseEndpoint.includes("api_key"), false);
  assert.equal(baseEndpoint.includes(cfg.geminiApiKey), false);
  assert.equal(baseEndpoint.includes(cfg.gatewayToken), false);

  const requestUrl = liveGatewayRequestUrl(cfg);
  assert.equal(requestUrl, `${baseEndpoint}?api_key=${encodeURIComponent(cfg.geminiApiKey)}`);
  assert.equal(requestUrl.includes(cfg.gatewayToken), false);

  const headers = liveGatewayHeaders(cfg);
  assert.equal(headers.Upgrade, "websocket");
  assert.equal(headers["cf-aig-authorization"], `Bearer ${cfg.gatewayToken}`);
  assert.equal(headers["cf-aig-collect-log"], "false");
  assert.equal(headers["cf-aig-collect-log-payload"], "false");
  assert.equal("x-goog-api-key" in headers, false);

  // Fail closed when any required setting is missing, mismatched, or invalid.
  assert.equal(liveGatewayConfig({ ...validEnv, TAKA_STAGE: "local", INTAKE_GATEWAY: "taka-intake-local" }), undefined);
  assert.equal(liveGatewayConfig({ ...validEnv, INTAKE_GATEWAY: "taka-intake-prd" }), undefined);
  assert.equal(liveGatewayConfig({ ...validEnv, CLOUDFLARE_ACCOUNT_ID: "short" }), undefined);
  assert.equal(liveGatewayConfig({ ...validEnv, AI_GATEWAY_TOKEN: undefined }), undefined);
  assert.equal(liveGatewayConfig({ ...validEnv, AI_GATEWAY_TOKEN: "too-short" }), undefined);
  assert.equal(liveGatewayConfig({ ...validEnv, GEMINI_API_KEY: undefined }), undefined);
  assert.equal(liveGatewayAvailable({ ...validEnv, AI_GATEWAY_TOKEN: undefined }), false);

  // WebSocket upgrade helper sets binaryType="arraybuffer" before accept() for Workers compat >= 2026-03-17.
  let accepted = false;
  let binaryTypeAtAccept: string | undefined;
  const fakeWs = {
    binaryType: "blob",
    accept() {
      binaryTypeAtAccept = fakeWs.binaryType;
      accepted = true;
    },
    send() {},
    close() {},
    addEventListener() {},
  };
  let upgradeSignal: AbortSignal | null | undefined;
  await connectLiveGatewaySocket(
    cfg,
    (async (input, init) => {
      assert.equal(input, requestUrl);
      assert.deepEqual(init?.headers, headers);
      upgradeSignal = init?.signal;
      return { status: 101, webSocket: fakeWs } as unknown as Response;
    }) as typeof fetch,
    20,
  );
  assert.equal(accepted, true);
  assert.equal(binaryTypeAtAccept, "arraybuffer");
  assert.ok(upgradeSignal instanceof AbortSignal);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(upgradeSignal.aborted, false);

  await assert.rejects(
    connectLiveGatewaySocket(cfg, (async () => new Response("nope", { status: 403 })) as typeof fetch),
    (err: unknown) => err instanceof LiveGatewayUpgradeError && err.status === 403,
  );
  await assert.rejects(
    connectLiveGatewaySocket(
      cfg,
      (async () => ({ status: 200, webSocket: fakeWs }) as unknown as Response) as typeof fetch,
    ),
    (err: unknown) => err instanceof LiveGatewayUpgradeError && err.status === 200,
  );
});

test("Live Gateway 疎通プローブは AUDIO モダリティ・署名・環境・応答を検証し、安全な診断ヘッダーのみ返す", async () => {
  const caller = {
    TAKA_STAGE: "dev",
    CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.test",
    TAKA_CRON_SECRET: fakeCronSecret,
  };
  let seenSetup: Record<string, unknown> | undefined;
  let seenPrompt: Record<string, unknown> | undefined;
  const okConnector = async () =>
    createFakeSocket((payload, emit) => {
      if (payload.setup) {
        seenSetup = payload.setup as Record<string, unknown>;
        emit({ setupComplete: {} });
      } else if (payload.realtimeInput) {
        seenPrompt = payload.realtimeInput as Record<string, unknown>;
        emit({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQID" } }] },
            outputTranscription: { text: "OK" },
            turnComplete: true,
          },
        });
      }
    });

  let capturedRequest!: Request;
  const okError = await checkLiveGateway(caller, async (req) => {
    capturedRequest = req;
    assert.equal(new URL(req.url).pathname, liveProbePath);
    return probeLiveGateway(req, validEnv, okConnector);
  });
  assert.equal(okError, undefined);
  assert.deepEqual(
    (seenSetup?.generationConfig as { responseModalities?: unknown })?.responseModalities,
    ["AUDIO"],
  );
  assert.deepEqual(seenSetup?.outputAudioTranscription, {});
  assert.deepEqual(seenPrompt, { text: "Respond with OK." });

  // Wrong stage / wrong method / wrong secret / missing config / upstream failure.
  assert.equal((await probeLiveGateway(capturedRequest, { ...validEnv, TAKA_STAGE: "prd", INTAKE_GATEWAY: "taka-intake-prd" }, okConnector)).status, 401);
  assert.equal((await probeLiveGateway(capturedRequest, { ...validEnv, TAKA_STAGE: "local" }, okConnector)).status, 404);
  assert.equal((await probeLiveGateway(new Request(capturedRequest.url, { method: "GET" }), validEnv, okConnector)).status, 404);
  assert.equal((await probeLiveGateway(new Request(capturedRequest.url, { method: "POST" }), validEnv, okConnector)).status, 401);
  assert.equal((await probeLiveGateway(capturedRequest, { ...validEnv, TAKA_CRON_SECRET: "x".repeat(32) }, okConnector)).status, 401);
  const expiredTime = Date.now() - 61_000;
  const expiredReq = new Request(validEnv.BETTER_AUTH_URL + liveProbePath, {
    method: "POST",
    headers: {
      "x-taka-time": String(expiredTime),
      "x-taka-proof": liveProbeProof(validEnv.TAKA_CRON_SECRET, "dev", validEnv.BETTER_AUTH_URL, expiredTime),
    },
  });
  assert.equal((await probeLiveGateway(expiredReq, validEnv, okConnector)).status, 401);
  assert.equal((await probeLiveGateway(capturedRequest, { ...validEnv, AI_GATEWAY_TOKEN: undefined }, okConnector)).status, 503);

  const upgradeFailed = await probeLiveGateway(capturedRequest, validEnv, async () => {
    throw new LiveGatewayUpgradeError(400);
  });
  assert.equal(upgradeFailed.status, 502);
  assert.equal(upgradeFailed.headers.get("x-taka-live-stage"), "upgrade");
  assert.equal(upgradeFailed.headers.get("x-taka-live-code"), "http_400");
  assert.equal(await upgradeFailed.text(), "");

  const networkFailed = await probeLiveGateway(capturedRequest, validEnv, async () => {
    throw new Error(fakeGeminiKey);
  });
  assert.equal(networkFailed.status, 502);
  assert.equal(networkFailed.headers.get("x-taka-live-stage"), "upgrade");
  assert.equal(networkFailed.headers.get("x-taka-live-code"), "network");
  assert.equal((await networkFailed.text()).includes(fakeGeminiKey), false);

  // Workers compat >= 2026-03-17 Blob frames (binary JSON from Gemini Live) succeed in strict order.
  const blobConnector = async () =>
    createFakeSocket((payload, emit) => {
      if (payload.setup) {
        emit(new Blob([JSON.stringify({ setupComplete: {} })]));
      } else if (payload.realtimeInput) {
        emit(
          new Blob([
            JSON.stringify({
              serverContent: {
                modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQID" } }] },
                outputTranscription: { text: "OK" },
                turnComplete: true,
              },
            }),
          ]),
        );
      }
    });
  assert.deepEqual(await runLiveGatewayProbe(validEnv, blobConnector, 500), { status: "ok" });

  // Upstream JSON error envelope fails fast with sanitized err_<code>.
  const errorJsonConnector = async () =>
    createFakeSocket((payload, emit) => {
      if (payload.setup) {
        emit(new Blob([JSON.stringify({ success: false, errors: [{ code: 2003, message: fakeGeminiKey }] })]));
      }
    });
  assert.deepEqual(await runLiveGatewayProbe(validEnv, errorJsonConnector, 500), {
    status: "failed",
    stage: "setup",
    code: "err_2003",
  });

  // Unparseable frame followed by timeout reports timeout_unparsed.
  const unparsedConnector = async () =>
    createFakeSocket((payload, emit) => {
      if (payload.setup) emit("not-json");
    });
  assert.deepEqual(await runLiveGatewayProbe(validEnv, unparsedConnector, 50), {
    status: "failed",
    stage: "setup",
    code: "timeout_unparsed",
  });

  // Setup close with 1007 reports setup/ws_1007.
  const setupRejected = async () =>
    createFakeSocket((payload, _emit, close) => {
      if (payload.setup) close(1007, "invalid");
    });
  assert.deepEqual(await runLiveGatewayProbe(validEnv, setupRejected, 500), {
    status: "failed",
    stage: "setup",
    code: "ws_1007",
  });

  // Empty reply without audio/text fails the probe with reply/empty.
  const emptyConnector = async () =>
    createFakeSocket((payload, emit) => {
      if (payload.setup) emit({ setupComplete: {} });
      else if (payload.realtimeInput) emit({ serverContent: { turnComplete: true } });
    });
  assert.deepEqual(await runLiveGatewayProbe(validEnv, emptyConnector, 500), {
    status: "failed",
    stage: "reply",
    code: "empty",
  });
  assert.deepEqual(await runLiveGatewayProbe({ ...validEnv, AI_GATEWAY_TOKEN: undefined }, okConnector, 500), {
    status: "not_configured",
  });

  // CLI formats safe allowlisted diagnostic headers and never leaks upstream body/secrets or unsafe header values.
  assert.match((await checkLiveGateway({ ...caller, TAKA_STAGE: "other" }, async () => assert.fail()))!, /configuration/);
  assert.equal(
    await checkLiveGateway(caller, async () => new Response(validEnv.AI_GATEWAY_TOKEN, { status: 502 })),
    "Live gateway check failed (HTTP 502).",
  );
  assert.equal(
    await checkLiveGateway(
      caller,
      async () =>
        new Response(validEnv.AI_GATEWAY_TOKEN, {
          status: 502,
          headers: { "x-taka-live-stage": "upgrade", "x-taka-live-code": "http_401" },
        }),
    ),
    "Live gateway check failed (HTTP 502, stage=upgrade, code=http_401).",
  );
  assert.equal(
    await checkLiveGateway(
      caller,
      async () =>
        new Response(null, {
          status: 502,
          headers: { "x-taka-live-stage": "bad value!", "x-taka-live-code": fakeGeminiKey },
        }),
    ),
    "Live gateway check failed (HTTP 502).",
  );
});
