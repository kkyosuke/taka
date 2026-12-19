import { createGeminiGatewayAdvisor } from "../src/server/intake-runner/gemini-gateway.ts";
import { isRoutingDecision } from "../src/server/intake-runner/routing.ts";

// This path has no board credentials, database imports or user-provided prompt.
export async function checkIntakeGateway(
  env: Record<string, string | undefined>,
  send: (request: Request) => Promise<Response>,
): Promise<{ ok: boolean; message: string }> {
  const required = ["CLOUDFLARE_ACCOUNT_ID", "CF_AI_GATEWAY_ID", "CF_AIG_TOKEN", "GEMINI_API_KEY"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) return { ok: false, message: "Missing configuration: " + missing.join(", ") };
  let status: number | undefined;
  try {
    const advise = createGeminiGatewayAdvisor({
      accountId: env.CLOUDFLARE_ACCOUNT_ID!,
      gatewayId: env.CF_AI_GATEWAY_ID!,
      model: env.GEMINI_MODEL || "gemini-flash-lite-latest",
      gatewayToken: env.CF_AIG_TOKEN!,
      geminiApiKey: env.GEMINI_API_KEY!,
    }, async (request) => {
      const response = await send(request);
      status = response.status;
      return response;
    });
    const result = await advise({ topics: ["interface"], candidates: [{ alias: "c1", relatedCompletions: 2 }] });
    if (isRoutingDecision(result) && (result.candidate === "c1" || result.candidate === "abstain")) {
      return { ok: true, message: "Gemini returned a valid synthetic decision through AI Gateway." };
    }
    return { ok: false, message: status ? `Invalid gateway response (HTTP ${status}).` : "Gateway connection failed or timed out." };
  } catch {
    return { ok: false, message: "Invalid gateway configuration." };
  }
}

if (import.meta.main) {
  const result = await checkIntakeGateway(process.env, (request) => fetch(request));
  console.log(result.message);
  if (!result.ok) process.exitCode = 1;
}
