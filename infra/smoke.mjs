import { setTimeout as delay } from "node:timers/promises";

const origin = "https://" + process.env.CLOUDFLARE_CUSTOM_DOMAIN;
const dev = process.argv[2] === "dev";
// GitHub-hosted runners are deliberately outside the dev allowlist.
const checks = [
  ["/", dev ? 403 : 200],
  ["/login", dev ? 403 : 200],
  ["/brand/icon.svg", dev ? 403 : 200],
  ["/api/tasks", dev ? 403 : 401],
  ["/.well-known/oauth-authorization-server", 200],
  ["/mcp", 401],
];
for (const [path, expected] of checks) {
  for (let i = 0; ; i++) {
    const response = await fetch(origin + path, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    const denied = expected === 403;
    const code = denied
      ? (await response?.json().catch(() => null))?.code
      : undefined;
    if (!denied) await response?.body?.cancel();
    if (response?.status === expected && (!denied || code === "IP_NOT_ALLOWED"))
      break;
    if (i === 11) {
      const actual = response?.status ?? "network error";
      const reason = denied ? " IP_NOT_ALLOWED" : "";
      console.error(
        `::error title=HTTPS check::${path} expected ${expected}${reason}, got ${actual}`,
      );
      process.exit(1);
    }
    await delay(5000);
  }
}
