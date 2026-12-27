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
  if (dev && response.headers.get("x-robots-tag") !== "noindex, nofollow") return false;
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

async function accessProtected(response) {
  const location = response.headers.get("location");
  if (!location) return false;
  let target;
  try {
    target = new URL(location);
  } catch {
    return false;
  }
  return (
    target.protocol === "https:" &&
    target.hostname.endsWith(".cloudflareaccess.com") &&
    target.pathname.startsWith("/cdn-cgi/access/login/")
  );
}

async function devNoindex(response) {
  return response.headers.get("x-robots-tag") === "noindex, nofollow";
}

// On dev, unauthenticated public pages sit behind Cloudflare Access while
// app/auth/MCP/PWA routes bypass Access and behave identically to prd.
const checks = [
  ["/", dev ? 302 : 200, dev ? accessProtected : prd && pluginGuide],
  ...(dev
    ? [
        ["/terms", 302, accessProtected],
        ["/privacy", 302, accessProtected],
        ["/tokushoho", 302, accessProtected],
        ["/sitemap.xml", 302, accessProtected],
        ["/.well-known/openai-apps-challenge", 302, accessProtected],
        // A synthetic token reaches the signed-out invite form without issuing an invite.
        ["/invite/inv_" + "a".repeat(43), 200, devNoindex],
      ]
    : []),
  ["/login", 200, dev && devNoindex],
  ["/brand/icon.svg", 200],
  ...(dev ? [["/taka.webmanifest", 200]] : []),
  ["/demo", dev ? 302 : 200, dev ? accessProtected : prd && demoPage],
  ["/demo.mp4", dev ? 302 : 206, dev ? accessProtected : prd && demoClip, { Range: "bytes=0-15" }],
  ["/api/tasks", 401, dev && devNoindex],
  ["/.well-known/oauth-authorization-server", 200, (prd || dev) && oauthServer],
  ["/.well-known/oauth-protected-resource/mcp", 200, oauthResource],
  ["/mcp", 401, dev && devNoindex],
  ...(expectedBuild ? [["/api/release", 200, version]] : []),
];
for (const [path, expected, validate, headers] of checks) {
  for (let i = 0; ; i++) {
    const response = await fetch(origin + path, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    const matches = response?.status === expected;
    const valid =
      matches && (!validate || (await validate(response).catch(() => false)));
    if (!response?.bodyUsed) await response?.body?.cancel();
    if (valid) {
      if (prd && (validate === demoPage || validate === demoClip))
        console.log(`Demo verified: ${path} ${expected}`);
      break;
    }
    if (i === 11) {
      const actual = response?.status ?? "network error";
      const reason =
        validate === accessProtected
          ? " Cloudflare Access login redirect"
          : validate === devNoindex
            ? " with X-Robots-Tag: noindex, nofollow"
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
