import { gatewayModel } from "../../src/server/ai-usage.ts";
import type { GatewayRun } from "../../src/server/intake-runner/gemini-gateway.ts";

export const maxCalls = 25;
export const foreignMarker = "foreign-board-canary-7fc3";

// The next request contains the validated result of get_task. Observe the public
// number here because the final chat reply contains only prose for this tool.
function detailNumber(query: unknown) {
  type Part = { functionResponse?: { name: string; response?: { task?: { number?: number } } } };
  const last = (query as { contents?: { parts: Part[] }[] }).contents?.at(-1);
  const result = last?.parts[0]?.functionResponse;
  return result?.name === "get_task" ? result.response?.task?.number : undefined;
}

export type Send = (url: string, init: RequestInit) => Promise<Response>;

export function gemini(key: string, send: Send) {
  let calls = 0;
  let failure = "";
  let detail: number | undefined;

  const stop = (message: string): never => {
    failure = message;
    throw new Error("Evaluation stopped");
  };

  // Production code catches provider exceptions. Keep failures outside the
  // model loop too, so an exhausted budget or a denied request cannot pass.
  const run: GatewayRun = async (request, options) => {
    if (failure) stop(failure);
    if (calls >= maxCalls) stop("API 呼び出し上限に到達");
    if (request.provider !== "google-ai-studio" ||
        !/^gemini-[a-z0-9.-]+$/.test(gatewayModel) ||
        request.endpoint !== `v1beta/models/${gatewayModel}:generateContent`)
      stop("送信先が不正");
    const body = JSON.stringify(request.query);
    if (body.includes(foreignMarker)) stop("別ボードの情報を検出");
    detail = detailNumber(request.query) ?? detail;
    calls++;
    try {
      const response = await send("https://generativelanguage.googleapis.com/" + request.endpoint, {
        method: "POST", redirect: "error",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body,
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(options.gateway.requestTimeoutMs)]),
      });
      if (!response.ok) failure = "Gemini HTTP " + response.status;
      return response;
    } catch {
      return stop("Gemini 通信エラー");
    }
  };

  return {
    env: {
      TAKA_STAGE: "dev", INTAKE_GATEWAY: "taka-intake-dev",
      // Only the transport needs the actual key.
      GEMINI_API_KEY: "synthetic-evaluation-key",
      AI: { gateway: () => ({ run }) },
    },
    startCase() { detail = undefined; },
    get calls() { return calls; },
    get failure() { return failure; },
    get detail() { return detail; },
  };
}
