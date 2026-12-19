import { routingTopics, type IntakeAdvisor } from "./routing.ts";

type GatewayConfig = Readonly<{ model: string; geminiApiKey: string }>;
export type GatewayRun = (request: {
  provider: "google-ai-studio";
  endpoint: string;
  headers: Record<string, string>;
  query: unknown;
}, options: {
  gateway: { collectLog: false; skipCache: true; retries: { maxAttempts: 1 }; requestTimeoutMs: number };
  extraHeaders: Record<string, string>;
  signal: AbortSignal;
}) => Promise<Response>;

export type IntakeEnv = {
  AI?: { gateway(id: string): { run: GatewayRun } };
  INTAKE_GATEWAY?: string;
  GEMINI_API_KEY?: string;
  TAKA_STAGE?: string;
};

// Keep the request-scoped binding on the Worker. No CF token or direct fetch.
export function workerAdvisor(env: IntakeEnv): IntakeAdvisor | undefined {
  if ((env.TAKA_STAGE !== "dev" && env.TAKA_STAGE !== "prd") || !env.GEMINI_API_KEY) return undefined;
  const { AI, INTAKE_GATEWAY, GEMINI_API_KEY } = env;
  if (!AI || INTAKE_GATEWAY !== `taka-intake-${env.TAKA_STAGE}`) return async () => undefined;
  return createGeminiGatewayAdvisor(
    { model: "gemini-flash-lite-latest", geminiApiKey: GEMINI_API_KEY },
    (request, options) => AI.gateway(INTAKE_GATEWAY).run(request, options),
  );
}

const maxResponseBytes = 16_384;
const token = /^[A-Za-z0-9._~-]{16,512}$/;

export async function boundedJson(response: Response, oversized?: () => void): Promise<unknown> {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const reader = response.body.getReader();
  let length = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      length += value.byteLength;
      if (length > maxResponseBytes) { oversized?.(); return undefined; }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function readGeminiDecision(value: unknown): unknown {
  if (!value || typeof value !== "object") return undefined;
  const candidates = (value as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || candidates.length !== 1) return undefined;
  const item = candidates[0];
  const parts = item?.content?.parts;
  if (item?.finishReason !== "STOP" || !Array.isArray(parts) || parts.length !== 1 ||
      parts[0]?.thought || typeof parts[0]?.text !== "string") return undefined;
  return JSON.parse(parts[0].text);
}

export function createGeminiGatewayAdvisor(config: GatewayConfig, send: GatewayRun): IntakeAdvisor {
  const { model, geminiApiKey } = config;
  if (!/^gemini-[a-z0-9.-]{1,70}$/.test(model) || !token.test(geminiApiKey))
    throw new Error("Invalid intake advisor configuration");
  return async (summary) => {
    try {
      // Rebuild from validated primitives even if JS supplies extra fields or
      // caller-owned objects. Never serialize the input object itself.
      const topics = routingTopics.filter((topic) => summary.topics.includes(topic));
      if (!topics.length || topics.length !== summary.topics.length ||
          !summary.candidates.length || summary.candidates.length > 5) return undefined;
      const candidates = summary.candidates.map(({ alias, relatedCompletions }, index) => {
        if (alias !== `c${index + 1}` || !Number.isSafeInteger(relatedCompletions) ||
            relatedCompletions < 1) throw new Error("Invalid routing summary");
        return { alias, relatedCompletions };
      });
      const body = {
        systemInstruction: { parts: [{ text: "Review this routing summary. Recommend only the unique candidate with strongest matching completed-work evidence, or abstain. Use only supplied aliases and allowed reasons." }] },
        contents: [{ role: "user", parts: [{ text: JSON.stringify({ topics, candidates }) }] }],
        generationConfig: {
          candidateCount: 1,
          maxOutputTokens: 1024,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: {
              candidate: { type: "STRING", enum: ["abstain", ...candidates.map((item) => item.alias)] },
              reason: { type: "STRING", enum: ["related_completions", "insufficient_evidence"] },
            },
            required: ["candidate", "reason"],
          },
        },
      };
      const signal = AbortSignal.timeout(8_000);
      const response = send({
        provider: "google-ai-studio",
        endpoint: `v1beta/models/${model}:generateContent`,
        headers: { "content-type": "application/json", "x-goog-api-key": geminiApiKey },
        query: body,
      }, {
        gateway: { collectLog: false, skipCache: true, retries: { maxAttempts: 1 }, requestTimeoutMs: 8_000 },
        extraHeaders: { "cf-aig-collect-log-payload": "false" },
        signal,
      });
      return await Promise.race([
        response.then(boundedJson).then(readGeminiDecision),
        new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true })),
      ]);
    } catch {
      // Do not surface provider errors, headers or returned content in logs.
      return undefined;
    }
  };
}
