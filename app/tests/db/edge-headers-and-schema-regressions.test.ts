import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import * as edge from "../../src/server/edge.ts";
import { instructionRevision } from "../../src/server/db/schema/instructions.ts";
import { boardPlan } from "../../src/server/db/schema/plan.ts";
import nextConfig from "../../next.config.ts";

function makeReq(path: string, ip = "192.0.2.10", method = "GET") {
  const headers = new Headers();
  if (ip) headers.set("CF-Connecting-IP", ip);
  return new Request("https://taka.example.org" + path, { method, headers });
}

test("edge.ts は 429/503 denied 応答にもセキュリティヘッダーを付与し、frame-ancestors 'none' 応答には X-Frame-Options: DENY を設定し、101 WebSocket 応答を壊さない", async () => {
  const denyLimit = { async limit() { return { success: false }; } };
  const allowLimit = { async limit() { return { success: true }; } };

  for (const res of [
    await edge.handleWebRequest(makeReq("/app"), { TAKA_STAGE: "prd", WEB_LIMIT: denyLimit }, async () => new Response("ok")),
    await edge.handleWebRequest(makeReq("/app"), {}, async () => new Response("ok")),
    await edge.handleWebRequest(makeReq("/app", ""), { TAKA_STAGE: "prd", WEB_LIMIT: allowLimit }, async () => new Response("ok")),
  ]) {
    assert.ok(res.status === 429 || res.status === 503);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(res.headers.get("strict-transport-security"), "max-age=31536000");
    assert.equal(res.headers.get("referrer-policy"), "same-origin");
    assert.equal(res.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
  }

  // Responses declaring CSP frame-ancestors 'none' (e.g. /oauth/*, /invite/*) must receive X-Frame-Options: DENY.
  const framedDeny = await edge.handleWebRequest(
    makeReq("/oauth/authorize"),
    { TAKA_STAGE: "prd", AUTH_LIMIT: allowLimit },
    async () =>
      new Response("oauth", {
        headers: {
          "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'none'",
          "Referrer-Policy": "no-referrer",
        },
      }),
  );
  assert.equal(framedDeny.headers.get("x-frame-options"), "DENY");
  assert.equal(framedDeny.headers.get("referrer-policy"), "no-referrer");

  // Normal pages without frame-ancestors 'none' keep SAMEORIGIN.
  const normal = await edge.handleWebRequest(
    makeReq("/demo/preview.html"),
    { TAKA_STAGE: "prd", WEB_LIMIT: allowLimit },
    async () => new Response("demo"),
  );
  assert.equal(normal.headers.get("x-frame-options"), "SAMEORIGIN");

  // Shared applySecurityHeaders helper must be exported and preserve 101 WebSocket upgrade responses untouched.
  const applySecurityHeaders = (edge as {
    applySecurityHeaders?: (res: Response, path: string, isDev: boolean) => Response;
  }).applySecurityHeaders;
  assert.equal(typeof applySecurityHeaders, "function", "edge.ts must export applySecurityHeaders");

  const fakeSocket = { id: "ws-101" };
  const upgrade101 = { status: 101, webSocket: fakeSocket, headers: new Headers() } as unknown as Response;
  let passthrough: Response | undefined;
  assert.doesNotThrow(() => {
    passthrough = applySecurityHeaders!(upgrade101, "/api/tasks/live", true);
  });
  assert.strictEqual(passthrough, upgrade101);

  const ws403 = applySecurityHeaders!(new Response("forbidden", { status: 403 }), "/api/tasks/live", true);
  assert.equal(ws403.status, 403);
  assert.equal(ws403.headers.get("x-content-type-options"), "nosniff");
  assert.equal(ws403.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(ws403.headers.get("strict-transport-security"), "max-age=31536000");
  assert.equal(ws403.headers.get("x-robots-tag"), "noindex, nofollow");
});

test("worker.js は probeGateway・probeLiveGateway・handleLiveWebSocket の応答にも applySecurityHeaders を通す", () => {
  const src = readFileSync("worker.js", "utf8");
  assert.match(src, /import\s*\{[^}]*applySecurityHeaders[^}]*\}\s*from\s*"\.\/src\/server\/edge\.ts";/);
  assert.match(src, /applySecurityHeaders\(await probeGateway\(request,\s*env\),\s*pathname,\s*isDev\)/);
  assert.match(src, /applySecurityHeaders\(await probeLiveGateway\(request,\s*env\),\s*pathname,\s*isDev\)/);
  assert.match(src, /applySecurityHeaders\(await handleLiveWebSocket\(request,\s*env,\s*\{\s*ctx\s*\}\),\s*pathname,\s*isDev\)/);
});

test("assets.headers は /* セキュリティヘッダー・/_next/static/*・/onboarding-demo.webp を定義し、next.config.ts は /invite/:path* を保護する", async () => {
  const assetsHeaders = readFileSync("assets.headers", "utf8");
  assert.match(
    assetsHeaders,
    /^\/\*\n(?:\s+[^\n]+\n)*?\s+X-Content-Type-Options: nosniff\n/m,
    "assets.headers must set X-Content-Type-Options on /*",
  );
  for (const line of [
    "X-Frame-Options: SAMEORIGIN",
    "Strict-Transport-Security: max-age=31536000",
    "Referrer-Policy: same-origin",
    "Permissions-Policy: camera=(), microphone=(), geolocation=()",
  ]) {
    assert.ok(assetsHeaders.includes(`  ${line}`), `assets.headers missing /* header: ${line}`);
  }
  assert.match(
    assetsHeaders,
    /\/_next\/static\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/,
  );
  assert.match(
    assetsHeaders,
    /\/onboarding-demo\.webp\n\s+Cache-Control: public, max-age=86400, stale-while-revalidate=604800/,
  );

  const configured = await nextConfig.headers!();
  const inviteRule = configured.find((rule) => rule.source === "/invite/:path*");
  assert.ok(inviteRule, "next.config.ts must define security headers for /invite/:path*");
  const headerMap = new Map(inviteRule.headers.map((h) => [h.key.toLowerCase(), h.value]));
  assert.equal(headerMap.get("content-security-policy"), "frame-ancestors 'none'; base-uri 'none'");
  assert.equal(headerMap.get("referrer-policy"), "no-referrer");
  assert.equal(headerMap.get("cache-control"), "private, no-store");
});

test(".gitleaks.toml と infra/ci/test-scan.sh は AI_GATEWAY_TOKEN と TAKA_GITHUB_CLIENT_SECRET を検出対象に含める", () => {
  const gitleaks = readFileSync("../.gitleaks.toml", "utf8");
  assert.match(gitleaks, /AI_GATEWAY_TOKEN/);
  assert.match(gitleaks, /TAKA_GITHUB_CLIENT_SECRET/);

  const testScan = readFileSync("../infra/ci/test-scan.sh", "utf8");
  assert.match(testScan, /AI_GATEWAY_TOKEN=/);
  assert.match(testScan, /TAKA_GITHUB_CLIENT_SECRET=/);
});

test("Drizzle スキーマの board_plan と instruction_revision が適用済み SQL マイグレーションの CHECK 制約と一致する", () => {
  const planChecks = getTableConfig(boardPlan).checks.map((c) => c.name);
  assert.ok(planChecks.includes("board_plan_id"), "board_plan_id CHECK");
  assert.ok(planChecks.includes("board_plan_tier"), "board_plan_tier CHECK matching 0055");
  assert.ok(planChecks.includes("board_plan_canonical_tier"), "board_plan_canonical_tier CHECK matching 0073");
  assert.ok(planChecks.includes("board_plan_code"), "board_plan_code CHECK matching 0086");

  const instChecks = getTableConfig(instructionRevision).checks.map((c) => c.name);
  assert.ok(instChecks.includes("instruction_extra_hooks"), "instruction_extra_hooks CHECK matching 0059");
});
