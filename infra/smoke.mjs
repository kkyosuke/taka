import { setTimeout as delay } from "node:timers/promises";

const origin = "https://" + process.env.CLOUDFLARE_CUSTOM_DOMAIN;
const dev = process.argv[2] === "dev";
const prd = process.argv[2] === "prd";

async function pluginGuide(response) {
  const html = await response.text();
  return (
    html.includes('id="plugins"') &&
    html.includes("codex plugin marketplace add kkyosuke/taka-plugin\ncodex plugin add taka@taka") &&
    html.includes(origin + "/mcp")
  );
}

async function oauthServer(response) {
  const metadata = await response.json();
  return (
    metadata.issuer === origin &&
    metadata.registration_endpoint === origin + "/oauth/register" &&
    metadata.authorization_response_iss_parameter_supported === true &&
    metadata.code_challenge_methods_supported.includes("S256")
  );
}

async function oauthResource(response) {
  const metadata = await response.json();
  return (
    metadata.resource === origin + "/mcp" &&
    metadata.authorization_servers.includes(origin)
  );
}

// GitHub-hosted runners are deliberately outside the dev allowlist.
const checks = [
  ["/", dev ? 403 : 200, prd && pluginGuide],
  ["/login", dev ? 403 : 200],
  ["/brand/icon.svg", dev ? 403 : 200],
  ["/api/tasks", dev ? 403 : 401],
  ["/.well-known/oauth-authorization-server", 200, prd && oauthServer],
  ["/.well-known/oauth-protected-resource/mcp", 200, prd && oauthResource],
  ["/mcp", 401],
];
for (const [path, expected, validate] of checks) {
  for (let i = 0; ; i++) {
    const response = await fetch(origin + path, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    const denied = expected === 403;
    const code = denied
      ? (await response?.json().catch(() => null))?.code
      : undefined;
    const matches = response?.status === expected;
    const valid =
      matches && (!validate || (await validate(response).catch(() => false)));
    if (!denied && !response?.bodyUsed) await response?.body?.cancel();
    if (valid && (!denied || code === "IP_NOT_ALLOWED")) break;
    if (i === 11) {
      const actual = response?.status ?? "network error";
      const reason = denied
        ? " IP_NOT_ALLOWED"
        : validate
          ? " with plugin configuration"
          : "";
      console.error(
        `::error title=HTTPS check::${path} expected ${expected}${reason}, got ${actual}`,
      );
      process.exit(1);
    }
    await delay(5000);
  }
}
