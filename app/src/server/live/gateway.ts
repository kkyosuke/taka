// Cloudflare AI Gateway Realtime WebSockets transport for Gemini Live API.
import { liveGatewayModel } from "../ai-usage.ts";
import type { IntakeEnv } from "../intake-runner/gemini-gateway.ts";
import {
  buildLiveClientText,
  buildLiveSetupMessage,
  parseLiveServerMessage,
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

// Keep provider and gateway credentials in headers, never in URL query strings.
export function liveGatewayEndpoint(config: Pick<LiveGatewayConfig, "accountId" | "gatewayId">): string {
  return `https://gateway.ai.cloudflare.com/v1/${config.accountId}/${config.gatewayId}/google`;
}

export function liveGatewayHeaders(
  config: Pick<LiveGatewayConfig, "gatewayToken" | "geminiApiKey">,
): Record<string, string> {
  return {
    Upgrade: "websocket",
    "cf-aig-authorization": `Bearer ${config.gatewayToken}`,
    "x-goog-api-key": config.geminiApiKey,
    "cf-aig-collect-log": "false",
    "cf-aig-collect-log-payload": "false",
  };
}

export type LiveSocket = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { data: string | ArrayBuffer | Uint8Array }) => void): void;
  addEventListener(type: "close", listener: (event: { code?: number; reason?: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
};

export type LiveSocketConnector = (config: LiveGatewayConfig) => Promise<LiveSocket>;

type CloudflareWebSocketResponse = Response & {
  webSocket?: LiveSocket & { accept(): void };
};

export async function connectLiveGatewaySocket(
  config: LiveGatewayConfig,
  fetcher: typeof fetch = fetch,
): Promise<LiveSocket> {
  const response = (await fetcher(liveGatewayEndpoint(config), {
    headers: liveGatewayHeaders(config),
  })) as CloudflareWebSocketResponse;
  if (response.status !== 101 || !response.webSocket) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error("Live gateway WebSocket upgrade failed");
  }
  response.webSocket.accept();
  return response.webSocket;
}

export type LiveProbeResult = "ok" | "not_configured" | "failed";

export async function runLiveGatewayProbe(
  env: LiveGatewayEnv,
  connect: LiveSocketConnector = connectLiveGatewaySocket,
  timeoutMs = 12_000,
): Promise<LiveProbeResult> {
  const config = liveGatewayConfig(env);
  if (!config) return "not_configured";

  let socket: LiveSocket | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    socket = await Promise.race([
      connect(config),
      new Promise<never>((_, reject) => {
        connectTimer = setTimeout(() => reject(new Error("connect timeout")), timeoutMs);
      }),
    ]);
  } catch {
    return "failed";
  } finally {
    clearTimeout(connectTimer);
  }

  return new Promise<LiveProbeResult>((resolve) => {
    let settled = false;
    let setupDone = false;
    let receivedReply = false;
    const done = (result: LiveProbeResult) => {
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
    const timer = setTimeout(() => done("failed"), timeoutMs);

    socket.addEventListener("message", (event) => {
      const parsed = parseLiveServerMessage(event.data);
      if (!parsed) return;
      if (parsed.kind === "setupComplete" && !setupDone) {
        setupDone = true;
        try {
          socket!.send(JSON.stringify(buildLiveClientText("Respond with OK.")));
        } catch {
          done("failed");
        }
        return;
      }
      if (parsed.kind === "serverContent" && setupDone) {
        if (parsed.text.trim().length > 0 || parsed.outputTranscript) {
          receivedReply = true;
        }
        if (parsed.turnComplete) {
          done(receivedReply ? "ok" : "failed");
        }
      }
    });
    socket.addEventListener("error", () => done("failed"));
    socket.addEventListener("close", () => done("failed"));

    try {
      socket.send(
        JSON.stringify(
          buildLiveSetupMessage({
            model: config.model,
            modalities: ["TEXT"],
            systemInstruction: "Reply briefly with OK.",
          }),
        ),
      );
    } catch {
      done("failed");
    }
  });
}
