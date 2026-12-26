import { checkAiUserLimit, type AiLimitEnv } from "../ai-limit.ts";
import { finishOf, gatewayModel, thinkingConfig, usageOf, type AdviceObserver } from "../ai-usage.ts";
import { isRoutingDecision, routingTopics, type IntakeAdvisor } from "./routing.ts";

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

export type IntakeEnv = AiLimitEnv & {
  AI?: { gateway(id: string): { run: GatewayRun } };
  INTAKE_GATEWAY?: string;
  GEMINI_API_KEY?: string;
};

export function hayateAvailable(env: IntakeEnv) {
  return (env.TAKA_STAGE === "dev" || env.TAKA_STAGE === "prd") &&
    Boolean(env.AI && env.GEMINI_API_KEY && env.INTAKE_GATEWAY === `taka-intake-${env.TAKA_STAGE}`);
}

// Keep the request-scoped binding on the Worker. No CF token or direct fetch.
export function workerAdvisor(
  env: IntakeEnv,
  observe?: AdviceObserver,
  limit?: { userId?: string } | "probe",
): IntakeAdvisor | undefined {
  if ((env.TAKA_STAGE !== "dev" && env.TAKA_STAGE !== "prd") || !env.GEMINI_API_KEY) return undefined;
  const { AI, INTAKE_GATEWAY, GEMINI_API_KEY } = env;
  if (!AI || INTAKE_GATEWAY !== `taka-intake-${env.TAKA_STAGE}`) return async () => undefined;
  const advisor = createGeminiGatewayAdvisor(
    { model: gatewayModel, geminiApiKey: GEMINI_API_KEY },
    (request, options) => AI.gateway(INTAKE_GATEWAY).run(request, options), observe,
  );
  if (limit === "probe") return advisor;
  return async (summary) => {
    const status = await checkAiUserLimit(env, limit?.userId);
    if (status !== "allowed") {
      if (observe) {
        try {
          await observe({
            result: (status === "limited" ? "user_rate_limit" : "limit_unavailable") + "/OTHER",
            elapsed: 0,
          });
        } catch { /* A measurement failure must not change the decision. */ }
      }
      return undefined;
    }
    return advisor(summary);
  };
}

const maxResponseBytes = 16_384;
const token = /^[A-Za-z0-9._~-]{16,512}$/;

export async function boundedJson(
  response: Response,
  oversized?: () => void,
  maxBytes = maxResponseBytes,
): Promise<unknown> {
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
      if (length > maxBytes) { oversized?.(); return undefined; }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export function googleAiStudioGatewayOptions(requestTimeoutMs: number, signal: AbortSignal) {
  return {
    // Gemini reuses matching input prefixes. Never log or cache personal responses at the gateway.
    gateway: {
      collectLog: false as const,
      skipCache: true as const,
      retries: { maxAttempts: 1 as const },
      requestTimeoutMs,
    },
    extraHeaders: { "cf-aig-collect-log-payload": "false" },
    signal,
  };
}

export function readGeminiJsonPayload(value: unknown): unknown {
  if (!value || typeof value !== "object") return undefined;
  const candidates = (value as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || candidates.length !== 1) return undefined;
  const item = candidates[0] as { finishReason?: unknown; content?: { parts?: unknown } } | undefined;
  const parts = item?.content?.parts;
  if (item?.finishReason !== "STOP" || !Array.isArray(parts)) return undefined;
  const visible = parts.filter((part: { thought?: unknown } | null | undefined) => !part?.thought);
  if (visible.length !== 1 || typeof (visible[0] as { text?: unknown } | undefined)?.text !== "string") return undefined;
  return JSON.parse((visible[0] as { text: string }).text);
}

export function createGeminiGatewayAdvisor(config: GatewayConfig, send: GatewayRun, observe?: AdviceObserver): IntakeAdvisor {
  const { model, geminiApiKey } = config;
  if (!/^gemini-[a-z0-9.-]{1,70}$/.test(model) || !token.test(geminiApiKey))
    throw new Error("Invalid intake advisor configuration");
  return async (summary) => {
    let started:number|undefined;
    let usage, finish="OTHER", outcome="failed";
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
          thinkingConfig,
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
      started=Date.now();
      const response = send({
        provider: "google-ai-studio",
        endpoint: `v1beta/models/${model}:generateContent`,
        headers: { "content-type": "application/json", "x-goog-api-key": geminiApiKey },
        query: body,
      }, googleAiStudioGatewayOptions(8_000, signal));
      const raw = await Promise.race([
        response.then(r=>{
          if (r.status===429) outcome="rate_limit";
          return boundedJson(r);
        }),
        new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true })),
      ]);
      usage=usageOf(raw);
      finish=finishOf((raw as {candidates?:{finishReason?:unknown}[]})?.candidates?.[0]?.finishReason);
      const decision=readGeminiJsonPayload(raw);
      if (isRoutingDecision(decision)) outcome=decision.candidate==="abstain"?"abstain":"recommend";
      return decision;
    } catch {
      // Do not surface provider errors, headers or returned content in logs.
      return undefined;
    } finally {
      if (observe && started!==undefined) {
        try { await observe({result:outcome+"/"+finish,elapsed:Date.now()-started,usage}); }
        catch { /* A measurement failure must not change the decision. */ }
      }
    }
  };
}
