import { internalProbeProof, verifyInternalProbeRequest } from "../internal-probe.ts";
import { workerAdvisor, type IntakeEnv } from "./gemini-gateway.ts";
import { isRoutingDecision } from "./routing.ts";

export const probePath = "/api/internal/intake-gateway-check";

// A short-lived, purpose-specific proof. Never forward the Cron bearer.
export function probeProof(secret: string, stage: "dev" | "prd", origin: string, time: number) {
  return internalProbeProof(secret, stage, origin, probePath, time);
}

export async function probeGateway(
  request: Request,
  env: IntakeEnv & { TAKA_CRON_SECRET?: string; BETTER_AUTH_URL?: string },
) {
  const reply = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  const verified = verifyInternalProbeRequest(request, env, probePath);
  if (!verified.ok) return reply(verified.status);
  try {
    const advise = workerAdvisor(env, undefined, "probe");
    if (!advise) return reply(503);
    const result = await advise({ topics: ["interface"], candidates: [{ alias: "c1", relatedCompletions: 2 }] });
    return reply(isRoutingDecision(result) && (result.candidate === "c1" || result.candidate === "abstain") ? 204 : 502);
  } catch {
    return reply(502);
  }
}
