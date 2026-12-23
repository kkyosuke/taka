import { demoVideo } from "./demo-video.ts";

type Limiter = { limit(input: { key: string }): Promise<{ success: boolean }> };
interface WebEnv {
  TAKA_STAGE?: string;
  WHITELIST_IPS?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
  AUTH_LIMIT?: Limiter;
  MCP_LIMIT?: Limiter;
  WEB_LIMIT?: Limiter;
}

const discovery = new Set([
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
]);
const exchange = new Set(["/oauth/register", "/oauth/token", "/oauth/revoke"]);

// Keep the consent UI and all session-based APIs behind the dev allowlist.
function machine(path: string, method: string) {
  if (path === "/mcp") return method === "GET" || method === "POST";
  return method === "POST"
    ? exchange.has(path)
    : (method === "GET" || method === "HEAD") && discovery.has(path);
}

function denied(status: number, code: string) {
  return Response.json(
    { code },
    {
      status,
      headers: {
        "Cache-Control": "private, no-store",
        ...(status === 429 ? { "Retry-After": "60" } : {}),
        ...(status >= 500 ? { "X-Robots-Tag": "noindex, nofollow" } : {}),
      },
    },
  );
}

export async function handleWebRequest(
  request: Request,
  env: WebEnv,
  next: () => Promise<Response>,
) {
  const path = new URL(request.url).pathname;
  const { method } = request;
  // These routes independently require the Cron service's bearer secret or Stripe's webhook HMAC signature.
  if (
    method === "POST" &&
    (path === "/api/internal/schedules" ||
      path === "/api/internal/notifications" ||
      path === "/api/internal/attachments" ||
      path === "/api/billing/webhook")
  )
    return next();

  const ip = request.headers.get("CF-Connecting-IP");
  if (env.TAKA_STAGE === "dev") {
    if (!machine(path, method)) {
      if (!ip || !env.WHITELIST_IPS?.split(",").includes(ip))
        return denied(403, "IP_NOT_ALLOWED");
      if (method === "GET" || method === "HEAD") {
        const asset = await env.ASSETS?.fetch(request);
        if (asset && asset.status !== 404) return asset;
        await asset?.body?.cancel();
      }
    }
  } else if (env.TAKA_STAGE === "prd") {
    const limiter =
      path.startsWith("/api/auth/") ||
      path === "/oauth/register" ||
      path === "/oauth/authorize"
        ? env.AUTH_LIMIT
        : machine(path, method)
          ? env.MCP_LIMIT
          : env.WEB_LIMIT;
    if (!ip || !limiter) return denied(503, "LIMIT_UNAVAILABLE");
    try {
      if (!(await limiter.limit({ key: ip })).success)
        return denied(429, "RATE_LIMITED");
    } catch {
      return denied(503, "LIMIT_UNAVAILABLE");
    }
  } else {
    return denied(503, "STAGE_UNAVAILABLE");
  }
  const original =
    env.ASSETS &&
    (method === "GET" || method === "HEAD") &&
    (path === "/demo.mp4" || path === "/demo.webm")
      ? await demoVideo(request, env.ASSETS)
      : await next();
  const response = new Response(original.body, original);
  const headers = response.headers;
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Strict-Transport-Security", "max-age=31536000");
  if (headers.get("Referrer-Policy") !== "no-referrer")
    headers.set("Referrer-Policy", "same-origin");
  headers.set("Permissions-Policy", `camera=(), microphone=${path === "/app" ? "(self)" : "()"}, geolocation=()`);
  if (response.status >= 500) headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}
