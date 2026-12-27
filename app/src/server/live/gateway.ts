// Cloudflare AI Gateway Realtime WebSockets transport for Gemini Live API.
import { liveGatewayModel } from "../ai-usage.ts";
import type { IntakeEnv } from "../intake-runner/gemini-gateway.ts";
import {
  buildLiveRealtimeText,
  buildLiveSetupMessage,
  isLiveBlob,
  LIVE_MAX_MESSAGE_BYTES,
  type LiveMessageData,
  parseLiveServerMessage,
  readLiveMessageData,
} from "./protocol.ts";

export type LiveGatewayEnv = IntakeEnv & {
  CLOUDFLARE_ACCOUNT_ID?: string;
  AI_GATEWAY_TOKEN?: string;
};

export type LiveGatewayConfig = Readonly<{
  stage: "dev" | "prd";
  accountId: string;
  gatewayId: string;
  gatewayToken: string;
  geminiApiKey: string;
  model: string;
}>;

const accountPattern = /^[a-f0-9]{32}$/;
const tokenPattern = /^[A-Za-z0-9._~-]{16,512}$/;

export function liveGatewayConfig(env: LiveGatewayEnv): LiveGatewayConfig | undefined {
  const stage = env.TAKA_STAGE;
  if (stage !== "dev" && stage !== "prd") return undefined;
  const expectedGateway = `taka-intake-${stage}`;
  if (
    env.INTAKE_GATEWAY !== expectedGateway ||
    !env.CLOUDFLARE_ACCOUNT_ID ||
    !accountPattern.test(env.CLOUDFLARE_ACCOUNT_ID) ||
    !env.AI_GATEWAY_TOKEN ||
    !tokenPattern.test(env.AI_GATEWAY_TOKEN) ||
    !env.GEMINI_API_KEY ||
    !tokenPattern.test(env.GEMINI_API_KEY)
  ) {
    return undefined;
  }
  return Object.freeze({
    stage,
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    gatewayId: expectedGateway,
    gatewayToken: env.AI_GATEWAY_TOKEN,
    geminiApiKey: env.GEMINI_API_KEY,
    model: liveGatewayModel,
  });
}

export function liveGatewayAvailable(env: LiveGatewayEnv): boolean {
  return liveGatewayConfig(env) !== undefined;
}

// Credential-free base URL for diagnostics/invariants; never embed secrets here.
export function liveGatewayEndpoint(config: Pick<LiveGatewayConfig, "accountId" | "gatewayId">): string {
  return `https://gateway.ai.cloudflare.com/v1/${config.accountId}/${config.gatewayId}/google`;
}

// Cloudflare AI Gateway's /google Realtime WebSockets endpoint requires ?api_key=
// (mapped to Google BidiGenerateContent ?key=). Keep this strictly inside the
// server-side TLS fetch call with log collection disabled, and never log it.
export function liveGatewayRequestUrl(
  config: Pick<LiveGatewayConfig, "accountId" | "gatewayId" | "geminiApiKey">,
): string {
  return `${liveGatewayEndpoint(config)}?api_key=${encodeURIComponent(config.geminiApiKey)}`;
}

export function liveGatewayHeaders(
  config: Pick<LiveGatewayConfig, "gatewayToken">,
): Record<string, string> {
  return {
    Upgrade: "websocket",
    "cf-aig-authorization": `Bearer ${config.gatewayToken}`,
    "cf-aig-collect-log": "false",
    "cf-aig-collect-log-payload": "false",
  };
}

export class LiveGatewayUpgradeError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Live gateway WebSocket upgrade failed");
    this.name = "LiveGatewayUpgradeError";
    this.status = status;
  }
}

export type LiveSocket = {
  binaryType?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { data: LiveMessageData }) => void): void;
  addEventListener(type: "close", listener: (event: { code?: number; reason?: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
};

export type LiveSocketConnector = (config: LiveGatewayConfig) => Promise<LiveSocket>;

type CloudflareWebSocketResponse = Response & {
  webSocket?: LiveSocket & { accept(): void };
};

export class LiveConnectTimeoutError extends Error {
  constructor() {
    super("connect timeout");
    this.name = "LiveConnectTimeoutError";
  }
}

export async function connectLiveGatewaySocket(
  config: LiveGatewayConfig,
  fetcher: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<LiveSocket> {
  // AbortSignal.timeout() cannot be cancelled after the 101 upgrade succeeds,
  // and Cloudflare Workers (workerd AbortableWebSocket) keeps the WebSocket bound
  // to the fetch signal — forcefully disconnecting active sessions after timeoutMs.
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new LiveConnectTimeoutError());
  }, timeoutMs);
  let response: CloudflareWebSocketResponse;
  try {
    response = (await fetcher(liveGatewayRequestUrl(config), {
      headers: liveGatewayHeaders(config),
      signal: controller.signal,
    })) as CloudflareWebSocketResponse;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new LiveConnectTimeoutError();
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (controller.signal.aborted) {
    if (response.webSocket) {
      try {
        response.webSocket.close(1000, "connect_timeout");
      } catch {
        /* ignore */
      }
    }
    void response.body?.cancel().catch(() => undefined);
    throw new LiveConnectTimeoutError();
  }
  if (response.status !== 101 || !response.webSocket) {
    void response.body?.cancel().catch(() => undefined);
    throw new LiveGatewayUpgradeError(Number.isSafeInteger(response.status) ? response.status : 0);
  }
  // Workers compatibility_date >= 2026-03-17 defaults WebSocket.binaryType to "blob".
  // Google BidiGenerateContent sends JSON control/audio frames as binary WebSocket frames.
  response.webSocket.binaryType = "arraybuffer";
  response.webSocket.accept();
  return response.webSocket;
}

export type LiveProbeStage = "upgrade" | "setup" | "reply";
export type LiveProbeOutcome =
  | { status: "ok" }
  | { status: "not_configured" }
  | { status: "failed"; stage: LiveProbeStage; code: string };

export async function runLiveGatewayProbe(
  env: LiveGatewayEnv,
  connect: LiveSocketConnector = connectLiveGatewaySocket,
  timeoutMs = 12_000,
): Promise<LiveProbeOutcome> {
  const config = liveGatewayConfig(env);
  if (!config) return { status: "not_configured" };

  let socket: LiveSocket | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let connectTimedOut = false;
  try {
    const connectPromise = connect(config);
    void connectPromise.then(
      (lateSocket) => {
        if (connectTimedOut) {
          try {
            lateSocket.close(1000, "probe_connect_timeout");
          } catch {
            /* ignore */
          }
        }
      },
      () => undefined,
    );
    socket = await Promise.race([
      connectPromise,
      new Promise<never>((_, reject) => {
        connectTimer = setTimeout(() => {
          connectTimedOut = true;
          reject(new LiveConnectTimeoutError());
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    if (error instanceof LiveGatewayUpgradeError) {
      return { status: "failed", stage: "upgrade", code: `http_${error.status}` };
    }
    if (error instanceof LiveConnectTimeoutError) {
      return { status: "failed", stage: "upgrade", code: "timeout" };
    }
    return { status: "failed", stage: "upgrade", code: "network" };
  } finally {
    clearTimeout(connectTimer);
  }

  return new Promise<LiveProbeOutcome>((resolve) => {
    let settled = false;
    let setupDone = false;
    let receivedReply = false;
    let sawUnparsed = false;
    let sawUnknown = false;
    let pendingAsyncFrames = 0;
    let frameChain: Promise<void> = Promise.resolve();
    const done = (result: LiveProbeOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.close(1000, "probe complete");
      } catch {
        /* Ignore close failures on already-closed sockets. */
      }
      resolve(result);
    };
    const timer = setTimeout(() => {
      const code = sawUnparsed ? "timeout_unparsed" : sawUnknown ? "timeout_unknown" : "timeout";
      done({ status: "failed", stage: setupDone ? "reply" : "setup", code });
    }, timeoutMs);

    const handlePayload = (payload: string | ArrayBuffer | Uint8Array | undefined) => {
      if (settled) return;
      if (payload === undefined) {
        sawUnparsed = true;
        return;
      }
      const parsed = parseLiveServerMessage(payload);
      if (!parsed) {
        sawUnparsed = true;
        return;
      }
      if (parsed.kind === "error") {
        done({
          status: "failed",
          stage: setupDone ? "reply" : "setup",
          code: parsed.code ? `err_${parsed.code}` : "upstream_error",
        });
        return;
      }
      if (parsed.kind === "setupComplete" && !setupDone) {
        setupDone = true;
        try {
          socket!.send(JSON.stringify(buildLiveRealtimeText("Respond with OK.")));
        } catch {
          done({ status: "failed", stage: "reply", code: "send_failed" });
        }
        return;
      }
      if (parsed.kind === "serverContent" && setupDone) {
        if (
          parsed.audioChunks.length > 0 ||
          parsed.text.trim().length > 0 ||
          Boolean(parsed.outputTranscript?.trim())
        ) {
          receivedReply = true;
        }
        if (parsed.turnComplete) {
          done(receivedReply ? { status: "ok" } : { status: "failed", stage: "reply", code: "empty" });
        }
        return;
      }
      if (parsed.kind === "unknown") {
        sawUnknown = true;
      }
    };

    socket.addEventListener("message", (event) => {
      if (settled) return;
      const raw = event.data;
      if (isLiveBlob(raw) || pendingAsyncFrames > 0) {
        pendingAsyncFrames += 1;
        frameChain = frameChain
          .then(async () => {
            const payload = await readLiveMessageData(raw, LIVE_MAX_MESSAGE_BYTES);
            handlePayload(payload);
          })
          .finally(() => {
            pendingAsyncFrames -= 1;
          });
        return;
      }
      handlePayload(raw);
    });
    socket.addEventListener("error", () =>
      done({ status: "failed", stage: setupDone ? "reply" : "setup", code: "error" }),
    );
    socket.addEventListener("close", (event) => {
      const code =
        typeof event?.code === "number" && Number.isSafeInteger(event.code)
          ? `ws_${event.code}`
          : "closed";
      done({ status: "failed", stage: setupDone ? "reply" : "setup", code });
    });

    try {
      socket.send(
        JSON.stringify(
          buildLiveSetupMessage({
            model: config.model,
            modalities: ["AUDIO"],
            voiceName: "Puck",
            transcribeOutput: true,
            systemInstruction: "Reply briefly with OK.",
          }),
        ),
      );
    } catch {
      done({ status: "failed", stage: "setup", code: "send_failed" });
    }
  });
}
