import { createHmac, timingSafeEqual } from "node:crypto";
import { workerAdvisor, type IntakeEnv } from "./gemini-gateway.ts";
import { isRoutingDecision } from "./routing.ts";

export const probePath = "/api/internal/intake-gateway-check";

// A short-lived, purpose-specific proof. Never forward the Cron bearer.
export function probeProof(secret: string, origin: string, time: number) {
  return createHmac("sha256", secret).update(`POST ${origin}${probePath} ${time}`).digest("hex");
}

export async function probeGateway(
  request: Request,
  env: IntakeEnv & { TAKA_CRON_SECRET?: string; BETTER_AUTH_URL?: string },
) {
  const reply = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  if (env.TAKA_STAGE !== "dev" || request.method !== "POST" ||
      request.url !== env.BETTER_AUTH_URL + probePath) return reply(404);
  const key = env.TAKA_CRON_SECRET;
  const time = Number(request.headers.get("x-taka-time"));
  const proof = request.headers.get("x-taka-proof") || "";
  if (!key || key.length < 32 || !Number.isSafeInteger(time) || Math.abs(Date.now() - time) > 60_000 ||
      !/^[a-f0-9]{64}$/.test(proof) ||
      !timingSafeEqual(Buffer.from(proof), Buffer.from(probeProof(key, env.BETTER_AUTH_URL!, time)))) return reply(401);
  try {
    const advise = workerAdvisor(env);
    if (!advise) return reply(503);
    const result = await advise({ topics: ["interface"], candidates: [{ alias: "c1", relatedCompletions: 2 }] });
    return reply(isRoutingDecision(result) && (result.candidate === "c1" || result.candidate === "abstain") ? 204 : 502);
  } catch {
    return reply(502);
  }
}
