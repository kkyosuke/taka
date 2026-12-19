import { routingTopics, type IntakeAdvisor } from "./routing.ts";

type GatewayConfig = Readonly<{
  accountId: string;
  gatewayId: string;
  model: string;
  gatewayToken: string;
  geminiApiKey: string;
}>;
type Transport = (request: Request) => Promise<Response>;
const maxResponseBytes = 16_384;
const token = /^[A-Za-z0-9._~-]{16,512}$/;

async function boundedJson(response: Response): Promise<unknown> {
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
      if (length > maxResponseBytes) return undefined;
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

// Requires configuration and a transport from an approved caller. This module
// is not wired into the app, Worker or cron, and never calls global fetch.
export function createGeminiGatewayAdvisor(config: GatewayConfig, send: Transport): IntakeAdvisor {
  const { accountId, gatewayId, model, gatewayToken, geminiApiKey } = config;
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-zA-Z0-9_-]{1,64}$/.test(gatewayId) ||
      !/^gemini-[a-z0-9.-]{1,70}$/.test(model) || !token.test(gatewayToken) ||
      !token.test(geminiApiKey) || gatewayToken === geminiApiKey)
    throw new Error("Invalid intake advisor configuration");
  const url = `https://gateway.ai.cloudflare.com/v1/${accountId}/${gatewayId}/google-ai-studio/v1beta/models/${model}:generateContent`;
  return async (summary) => {
    try {
      // Rebuild from validated primitives even if JS supplies extra fields or
      // caller-owned objects. Never serialize the input object itself.
      const topics = routingTopics.filter((topic) => summary.topics.includes(topic));
      if (!topics.length || topics.length !== summary.topics.length ||
          !summary.candidates.length || summary.candidates.length > 5) return undefined;
      const candidates = summary.candidates.map(({ alias, relatedCompletions }, index) => {
        if (alias !== `c${index + 1}` || !Number.isInteger(relatedCompletions) ||
            relatedCompletions < 1 || relatedCompletions > 120) throw new Error("Invalid routing summary");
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
      const request = new Request(url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "content-type": "application/json",
          "cf-aig-authorization": "Bearer " + gatewayToken,
          "x-goog-api-key": geminiApiKey,
          "cf-aig-collect-log": "false",
          "cf-aig-collect-log-payload": "false",
          "cf-aig-skip-cache": "true",
          "cf-aig-max-attempts": "1",
        },
        body: JSON.stringify(body),
      });
      return await Promise.race([
        send(request).then(boundedJson).then(readGeminiDecision),
        new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true })),
      ]);
    } catch {
      // Do not surface provider errors, headers or returned content in logs.
      return undefined;
    }
  };
}
