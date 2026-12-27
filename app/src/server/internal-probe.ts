// Shared HMAC proof generation and verification for internal gateway probe routes.
import { createHmac, timingSafeEqual } from "node:crypto";

export type ProbeEnv = {
  TAKA_STAGE?: string;
  TAKA_CRON_SECRET?: string;
  BETTER_AUTH_URL?: string;
};

// A short-lived, purpose-specific proof. Never forward the Cron bearer.
export function internalProbeProof(
  secret: string,
  stage: "dev" | "prd",
  origin: string,
  path: string,
  time: number,
): string {
  return createHmac("sha256", secret)
    .update(`POST ${stage} ${origin}${path} ${time}`)
    .digest("hex");
}

export function verifyInternalProbeRequest(
  request: Request,
  env: ProbeEnv,
  path: string,
  now = Date.now(),
): { ok: true; stage: "dev" | "prd" } | { ok: false; status: 401 | 404 } {
  const stage = env.TAKA_STAGE;
  if (
    (stage !== "dev" && stage !== "prd") ||
    request.method !== "POST" ||
    request.url !== env.BETTER_AUTH_URL + path
  ) {
    return { ok: false, status: 404 };
  }
  const key = env.TAKA_CRON_SECRET;
  const time = Number(request.headers.get("x-taka-time"));
  const proof = request.headers.get("x-taka-proof") || "";
  if (
    !key ||
    key.length < 32 ||
    !Number.isSafeInteger(time) ||
    Math.abs(now - time) > 60_000 ||
    !/^[a-f0-9]{64}$/.test(proof) ||
    !timingSafeEqual(
      Buffer.from(proof),
      Buffer.from(internalProbeProof(key, stage, env.BETTER_AUTH_URL!, path, time)),
    )
  ) {
    return { ok: false, status: 401 };
  }
  return { ok: true, stage };
}
