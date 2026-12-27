import { internalProbeProof, verifyInternalProbeRequest } from "../internal-probe.ts";
import {
  runLiveGatewayProbe,
  type LiveGatewayEnv,
  type LiveSocketConnector,
} from "./gateway.ts";

export const liveProbePath = "/api/internal/live-gateway-check";

// A short-lived, purpose-specific proof. Never forward the Cron bearer.
export function liveProbeProof(secret: string, stage: "dev" | "prd", origin: string, time: number) {
  return internalProbeProof(secret, stage, origin, liveProbePath, time);
}

export async function probeLiveGateway(
  request: Request,
  env: LiveGatewayEnv & { TAKA_CRON_SECRET?: string; BETTER_AUTH_URL?: string },
  connect?: LiveSocketConnector,
) {
  const reply = (status: number) =>
    new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  const verified = verifyInternalProbeRequest(request, env, liveProbePath);
  if (!verified.ok) return reply(verified.status);
  try {
    const result = await runLiveGatewayProbe(env, connect);
    if (result.status === "not_configured") return reply(503);
    if (result.status === "ok") return reply(204);
    return new Response(null, {
      status: 502,
      headers: {
        "Cache-Control": "no-store",
        "X-Taka-Live-Stage": result.stage,
        "X-Taka-Live-Code": result.code,
      },
    });
  } catch {
    return reply(502);
  }
}
