import { createHmac, timingSafeEqual } from "node:crypto";
import {
  runLiveGatewayProbe,
  type LiveGatewayEnv,
  type LiveSocketConnector,
} from "./gateway.ts";

export const liveProbePath = "/api/internal/live-gateway-check";

// A short-lived, purpose-specific proof. Never forward the Cron bearer.
export function liveProbeProof(secret: string, stage: "dev" | "prd", origin: string, time: number) {
  return createHmac("sha256", secret)
    .update(`POST ${stage} ${origin}${liveProbePath} ${time}`)
    .digest("hex");
}

export async function probeLiveGateway(
  request: Request,
  env: LiveGatewayEnv & { TAKA_CRON_SECRET?: string; BETTER_AUTH_URL?: string },
  connect?: LiveSocketConnector,
) {
  const reply = (status: number) =>
    new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  const stage = env.TAKA_STAGE;
  if (
    (stage !== "dev" && stage !== "prd") ||
    request.method !== "POST" ||
    request.url !== env.BETTER_AUTH_URL + liveProbePath
  ) {
    return reply(404);
  }
  const key = env.TAKA_CRON_SECRET;
  const time = Number(request.headers.get("x-taka-time"));
  const proof = request.headers.get("x-taka-proof") || "";
  if (
    !key ||
    key.length < 32 ||
    !Number.isSafeInteger(time) ||
    Math.abs(Date.now() - time) > 60_000 ||
    !/^[a-f0-9]{64}$/.test(proof) ||
    !timingSafeEqual(
      Buffer.from(proof),
      Buffer.from(liveProbeProof(key, stage, env.BETTER_AUTH_URL!, time)),
    )
  ) {
    return reply(401);
  }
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
