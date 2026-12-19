import { probePath, probeProof } from "../src/server/intake-runner/probe.ts";

export async function checkIntakeGateway(env: Record<string, string | undefined>, send: (request: Request) => Promise<Response>) {
  const key = env.TAKA_CRON_SECRET;
  const host = env.CLOUDFLARE_CUSTOM_DOMAIN;
  const stage = env.TAKA_STAGE;
  if ((stage !== "dev" && stage !== "prd") || !key || key.length < 32 || !host || !/^[a-z0-9.-]+$/.test(host))
    return "Missing or invalid gateway check configuration.";
  try {
    const time = Date.now();
    const origin = "https://" + host;
    const response = await send(new Request(origin + probePath, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "x-taka-time": String(time), "x-taka-proof": probeProof(key, stage, origin, time) },
    }));
    if (response.status === 204) return;
    return `Gateway check failed (HTTP ${response.status}).`;
  } catch {
    return "Gateway connection failed or timed out.";
  }
}

if (import.meta.main) {
  const error = await checkIntakeGateway(process.env, (request) => fetch(request));
  console.log(error || "Gemini returned a valid synthetic decision through the Worker and AI Gateway.");
  if (error) process.exitCode = 1;
}
