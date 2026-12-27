import { demoVideo } from "./demo-video.ts";

type Limiter = { limit(input: { key: string }): Promise<{ success: boolean }> };
interface WebEnv {
  TAKA_STAGE?: string;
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

function machine(path: string, method: string) {
  if (path === "/mcp") return method === "GET" || method === "POST";
  return method === "POST"
    ? exchange.has(path)
    : (method === "GET" || method === "HEAD") && discovery.has(path);
}

export function applySecurityHeaders(
  original: Response,
  path: string,
  isDev: boolean,
): Response {
  // Never reconstruct a WebSocket upgrade response (101) — cloning drops response.webSocket.
  if (original.status === 101) return original;
  const response = new Response(original.body, original);
  const headers = response.headers;
  headers.set("X-Content-Type-Options", "nosniff");
  const csp = headers.get("Content-Security-Policy") ?? "";
  headers.set(
    "X-Frame-Options",
    /(?:^|;)\s*frame-ancestors\s+'none'(?:\s*;|$)/i.test(csp) ? "DENY" : "SAMEORIGIN",
  );
  headers.set("Strict-Transport-Security", "max-age=31536000");
  if (headers.get("Referrer-Policy") !== "no-referrer")
    headers.set("Referrer-Policy", "same-origin");
  headers.set("Permissions-Policy", `camera=(), microphone=${path === "/app" ? "(self)" : "()"}, geolocation=()`);
  if (isDev || response.status >= 500) headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

function denied(status: number, code: string, noindex = false) {
  return applySecurityHeaders(
    Response.json(
      { code },
      {
        status,
        headers: {
          "Cache-Control": "private, no-store",
          ...(status === 429 ? { "Retry-After": "60" } : {}),
        },
      },
    ),
    "",
    noindex,
  );
}

function normalizePath(pathname: string) {
  if (/%(?![0-9a-f]{2})/i.test(pathname)) return pathname;
  return pathname.replace(/%[0-9a-f]{2}/gi, (seq) => {
    const ch = String.fromCharCode(Number.parseInt(seq.slice(1), 16));
    return /^[A-Za-z0-9\-._~]$/.test(ch) ? ch : seq.toUpperCase();
  });
}

export async function handleWebRequest(
  request: Request,
  env: WebEnv,
  next: () => Promise<Response>,
) {
  const path = normalizePath(new URL(request.url).pathname);
  const { method } = request;
  const isDev = env.TAKA_STAGE === "dev";
  if (isDev || env.TAKA_STAGE === "prd") {
    // These routes independently require the Cron service's bearer secret or Stripe's webhook HMAC signature.
    const bypassRateLimit =
      method === "POST" &&
      (path === "/api/internal/schedules" ||
        path === "/api/internal/notifications" ||
        path === "/api/internal/attachments" ||
        path === "/api/internal/billing" ||
        path === "/api/billing/webhook");
    if (!bypassRateLimit) {
      const ip = request.headers.get("CF-Connecting-IP");
      const limiter =
        path.startsWith("/api/auth/") ||
        path === "/oauth/register" ||
        path === "/oauth/authorize"
          ? env.AUTH_LIMIT
          : machine(path, method)
            ? env.MCP_LIMIT
            : env.WEB_LIMIT;
      if (!ip || !limiter) return denied(503, "LIMIT_UNAVAILABLE", isDev);
      try {
        if (!(await limiter.limit({ key: ip })).success)
          return denied(429, "RATE_LIMITED", isDev);
      } catch {
        return denied(503, "LIMIT_UNAVAILABLE", isDev);
      }
    }
  } else {
    return denied(503, "STAGE_UNAVAILABLE");
  }
  const original =
    env.ASSETS &&
    (method === "GET" || method === "HEAD") &&
    (path === "/demo.mp4" ||
      path === "/demo.webm" ||
      path === "/onboarding-demo.mp4" ||
      path === "/onboarding-demo.webm")
      ? await demoVideo(request, env.ASSETS)
      : await next();
  return applySecurityHeaders(original, path, isDev);
}
