import { setTimeout as delay } from "node:timers/promises";

import { deploymentRelease, parseSemverTag } from "../app/scripts/deployment-release.mjs";

const expectedBuild = deploymentRelease(process.env);
if (process.env.GITHUB_ACTIONS === "true" && !expectedBuild) throw Error("Invalid deployment metadata");
const origin = "https://" + process.env.CLOUDFLARE_CUSTOM_DOMAIN;
const dev = process.argv[2] === "dev";
const prd = process.argv[2] === "prd";
const expectedVersion = prd && process.env.TAKA_RELEASE_VERSION
  ? parseSemverTag(process.env.TAKA_RELEASE_VERSION)
  : null;
if (prd && process.env.TAKA_RELEASE_VERSION && !expectedVersion)
  throw Error("Invalid deployment version");

async function pluginGuide(response) {
  const html = await response.text();
  return (
    html.includes('id="plugins"') &&
    html.includes("codex plugin marketplace add kkyosuke/taka-plugin\ncodex plugin add taka@taka") &&
    html.includes(origin + "/mcp")
  );
}

async function demoPage(response) {
  const html = await response.text();
  return /<video\b[^>]*\bcontrols\b/.test(html) && html.includes('src="/demo.mp4"');
}

async function demoClip(response) {
  if (!response.headers.get("content-type")?.startsWith("video/mp4") ||
      !response.headers.get("content-range")?.startsWith("bytes 0-15/")) return false;
  const bytes = Buffer.from(await response.arrayBuffer());
  return bytes.length === 16 && bytes.toString("ascii", 4, 8) === "ftyp";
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

async function version(response) {
  const current = await response.json();
  if (current.sequence !== expectedBuild.sequence || current.revision !== expectedBuild.revision)
    return false;
  return expectedVersion ? current.version === expectedVersion : current.version === undefined;
}

async function oauthResource(response) {
  if (dev && expectedBuild && response.headers.get("X-TAKA-Release") !==
      expectedBuild.sequence + ":" + expectedBuild.revision) return false;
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
  ["/demo", dev ? 403 : 200, prd && demoPage],
  ["/demo.mp4", dev ? 403 : 206, prd && demoClip, { Range: "bytes=0-15" }],
  ["/api/tasks", dev ? 403 : 401],
  ["/.well-known/oauth-authorization-server", 200, prd && oauthServer],
  ["/.well-known/oauth-protected-resource/mcp", 200, oauthResource],
  ["/mcp", 401],
  ...(expectedBuild ? [["/api/release", dev ? 403 : 200, prd && version]] : []),
];
for (const [path, expected, validate, headers] of checks) {
  for (let i = 0; ; i++) {
    const response = await fetch(origin + path, {
      headers,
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
    if (valid && (!denied || code === "IP_NOT_ALLOWED")) {
      if (prd && (validate === demoPage || validate === demoClip))
        console.log(`Demo verified: ${path} ${expected}`);
      break;
    }
    if (i === 11) {
      const actual = response?.status ?? "network error";
      const reason = denied
        ? " IP_NOT_ALLOWED"
        : validate === version || (dev && validate === oauthResource)
          ? " with current deployment version"
          : validate === demoPage || validate === demoClip
          ? " with demo recording"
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
