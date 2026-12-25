import { liveProbePath, liveProbeProof } from "../src/server/live/probe.ts";

export async function checkLiveGateway(
  env: Record<string, string | undefined>,
  send: (request: Request) => Promise<Response>,
) {
  const key = env.TAKA_CRON_SECRET;
  const host = env.CLOUDFLARE_CUSTOM_DOMAIN;
  const stage = env.TAKA_STAGE;
  if (
    (stage !== "dev" && stage !== "prd") ||
    !key ||
    key.length < 32 ||
    !host ||
    !/^[a-z0-9.-]+$/.test(host)
  ) {
    return "Missing or invalid live gateway check configuration.";
  }
  try {
    const time = Date.now();
    const origin = "https://" + host;
    const response = await send(
      new Request(origin + liveProbePath, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers: {
          "x-taka-time": String(time),
          "x-taka-proof": liveProbeProof(key, stage, origin, time),
        },
      }),
    );
    if (response.status === 204) return;
    const safeToken = /^[a-z0-9_]{1,32}$/;
    const diagStage = response.headers.get("x-taka-live-stage");
    const diagCode = response.headers.get("x-taka-live-code");
    const details = [
      diagStage && safeToken.test(diagStage) ? `stage=${diagStage}` : "",
      diagCode && safeToken.test(diagCode) ? `code=${diagCode}` : "",
    ].filter(Boolean);
    return details.length
      ? `Live gateway check failed (HTTP ${response.status}, ${details.join(", ")}).`
      : `Live gateway check failed (HTTP ${response.status}).`;
  } catch {
    return "Live gateway connection failed or timed out.";
  }
}

if (import.meta.main) {
  const error = await checkLiveGateway(process.env, (request) => fetch(request));
  console.log(
    error || "Gemini Live returned a valid synthetic response through the Worker and AI Gateway.",
  );
  if (error) process.exitCode = 1;
}
