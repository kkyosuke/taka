import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deployment,
  devAccessPublicPaths,
  rateLimitBindings,
  stateBucket,
} from "../config.ts";

const env = {
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org",
  TAKA_EMAIL_FROM: "notify@example.org",
  BETTER_AUTH_SECRET: "a".repeat(32),
  TAKA_CRON_SECRET: "b".repeat(32),
};

function matchesOverride(pattern: string, path: string) {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  return new RegExp("^" + escaped + "$", "i").test(path);
}

test("prd の認証・Cron では同じ HTTPS origin を使用する", () => {
  assert.equal(deployment(env, "prd").origin, "https://taka.example.org");
  assert.throws(() => deployment(env, "other"), /prd/);
  assert.throws(
    () =>
      deployment({ ...env, TAKA_CRON_SECRET: env.BETTER_AUTH_SECRET }, "prd"),
    /separate/,
  );
  for (const key of Object.keys(env))
    assert.throws(
      () => deployment({ ...env, [key]: "" }, "prd"),
      new RegExp(key),
    );
});
test("本番ドメイン・ID・秘密鍵・メールの不正な値を拒否する", () => {
  for (const name of [
    "localhost",
    "a.example.org/",
    "a.example.org:443",
    "https://example.org",
    "-x.org",
    "1.2.3.4",
    "foo..example.org",
  ]) {
    assert.throws(
      () => deployment({ ...env, CLOUDFLARE_CUSTOM_DOMAIN: name }, "prd"),
      /DOMAIN/,
    );
  }
  for (const key of [
    "CLOUDFLARE_ACCOUNT_ID",
    "BETTER_AUTH_SECRET",
    "TAKA_CRON_SECRET",
  ]) {
    assert.throws(
      () => deployment({ ...env, [key]: "f".repeat(31) }, "prd"),
      new RegExp(key),
    );
  }
  for (const key of ["TAKA_ADMIN_EMAILS", "TAKA_EMAIL_FROM"]) {
    assert.throws(
      () => deployment({ ...env, [key]: "a@a.org\ncc:user@a.org" }, "prd"),
      new RegExp(key),
    );
  }
});
test("dev と prd は別の Worker と D1 を使う。送信元はドメインだけでも指定できる", () => {
  const dev = deployment(
    { ...env, TAKA_USER_WHITELISTS: "owner@example.org", TAKA_EMAIL_FROM: "example.org" },
    "dev",
  );
  const prd = deployment(env, "prd");
  assert.equal(dev.from, "noreply@example.org");
  assert.equal(prd.from, env.TAKA_EMAIL_FROM);
  const hashes = dev.signupPolicy.split(",");
  assert.equal(hashes.length, 2);
  assert.equal(new Set(hashes).size, 2);
  for (const hash of hashes) assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(prd.signupPolicy, "open");
  assert.equal(dev.workerSuffix, "-dev");
  assert.equal(prd.workerSuffix, "");
  assert.equal(dev.databaseName, "taka-dev");
  assert.equal(prd.databaseName, "taka-prd");
  assert.equal(dev.attachmentBucket, "taka-attachments-dev");
  assert.equal(prd.attachmentBucket, "taka-attachments-prd");
  for (const name of [dev.attachmentBucket, prd.attachmentBucket]) {
    for (const bucket of [name, `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com/${name}/`])
      assert.throws(() => deployment({ ...env, R2_STATE_BUCKET: bucket }, "prd"), /must be separate/);
  }
});
test("AI Gateway は dev と prd で分離し、上限は本番と同じ 120/分で鍵の削除後も保持する", () => {
  const input = { ...env, TAKA_USER_WHITELISTS: "owner@example.org", GEMINI_API_KEY: "test-only-gemini-key" };
  const dev = deployment(input, "dev");
  assert.deepEqual(dev.gateway, {
    accountId: env.CLOUDFLARE_ACCOUNT_ID, aiGatewayId: "taka-intake-dev",
    authentication: true, byokOnly: true, multiproviderEnabled: false,
    collectLogs: false, logpush: false, cacheTtl: 0, cacheInvalidateOnUpdate: true,
    retryMaxAttempts: 1, rateLimitingInterval: 60, rateLimitingLimit: 120, rateLimitingTechnique: "fixed",
  });
  assert.equal(dev.geminiApiKey, input.GEMINI_API_KEY);
  const paused = deployment({ ...input, GEMINI_API_KEY: "" }, "dev");
  assert.deepEqual(paused.gateway, dev.gateway);
  assert.equal(paused.geminiApiKey, undefined);
  const prd = deployment(input, "prd");
  assert.deepEqual(prd.gateway, { ...dev.gateway, aiGatewayId: "taka-intake-prd" });
  assert.equal(prd.geminiApiKey, input.GEMINI_API_KEY);
  assert.deepEqual(deployment(env, "prd").gateway, prd.gateway);
  assert.equal(deployment(env, "prd").geminiApiKey, undefined);
  for (const value of ["bad\nkey", "x".repeat(15), "a".repeat(513)]) {
    for (const stage of ["prd", "dev"])
      assert.throws(() => deployment({ ...input, GEMINI_API_KEY: value }, stage),
        /^Error: Missing or invalid GEMINI_API_KEY$/);
  }
  assert.equal(dev.aiGatewayToken, undefined);
  assert.equal(prd.aiGatewayToken, undefined);
  const withToken = { ...input, AI_GATEWAY_TOKEN: "cf-aig-run-token-123456" };
  assert.equal(deployment(withToken, "dev").aiGatewayToken, withToken.AI_GATEWAY_TOKEN);
  assert.equal(deployment(withToken, "prd").aiGatewayToken, withToken.AI_GATEWAY_TOKEN);
  assert.equal(deployment({ ...withToken, AI_GATEWAY_TOKEN: "" }, "dev").aiGatewayToken, undefined);
  for (const value of ["bad\ntoken", "x".repeat(15), "a".repeat(513)]) {
    for (const stage of ["prd", "dev"])
      assert.throws(() => deployment({ ...input, AI_GATEWAY_TOKEN: value }, stage),
        /^Error: Missing or invalid AI_GATEWAY_TOKEN$/);
  }
});
test("R2 は同一アカウントのバケット URL、またはバケット名に限定する", () => {
  const id = env.CLOUDFLARE_ACCOUNT_ID;
  const endpoint = "https://" + id + ".r2.cloudflarestorage.com";
  for (const raw of [
    "taka-dev",
    endpoint + "/taka-dev",
    endpoint + "/taka-dev/",
  ])
    assert.equal(stateBucket(raw, id), "taka-dev");
  for (const raw of [
    undefined,
    endpoint,
    endpoint + "/",
    endpoint + "/a/b",
    endpoint + "/foo?param=1",
    endpoint + "/../taka-dev",
    endpoint.replace(id, "b".repeat(32)) + "/taka-dev",
    "s3://foo",
    "a",
  ])
    assert.throws(() => stateBucket(raw, id), /R2_STATE_BUCKET/);
});

test("dev の Cloudflare Access 許可メールは必須。prd には渡さず、不正な値をエラーに含めない", () => {
  const config = {
    ...env,
    TAKA_USER_WHITELISTS: "Owner@Example.org, reviewer@example.net, owner@example.org",
  };
  assert.deepEqual(deployment(config, "dev").access, {
    emails: ["owner@example.org", "reviewer@example.net"],
    publicPaths: devAccessPublicPaths,
  });
  assert.equal(deployment(config, "prd").access, undefined);
  for (const TAKA_USER_WHITELISTS of [
    undefined,
    "",
    "   ",
    "*",
    "owner@example.org,",
    ",owner@example.org",
    "owner@localhost",
    "owner@-bad.example.org",
    "owner@bad..example.org",
    "owner@example.org\ncc:other@example.org",
    "not-an-email",
    "owner@example.org,bad",
  ]) {
    assert.throws(
      () => deployment({ ...env, TAKA_USER_WHITELISTS }, "dev"),
      /^Error: Missing or invalid TAKA_USER_WHITELISTS$/,
    );
  }
});

test("dev の Cloudflare Access public path override は上限25件以内で、公開画面を保護しつつアプリ・認証・MCP・PWAを通す", () => {
  assert.ok(devAccessPublicPaths.length > 0 && devAccessPublicPaths.length <= 25);
  assert.equal(new Set(devAccessPublicPaths).size, devAccessPublicPaths.length);
  for (const pattern of devAccessPublicPaths) {
    assert.ok(pattern.startsWith("/"), pattern);
    for (const segment of pattern.slice(1).split("/")) {
      assert.ok((segment.match(/\*/g) ?? []).length <= 1, pattern);
    }
  }
  const isBypassed = (path: string) =>
    devAccessPublicPaths.some((pattern) => matchesOverride(pattern, path));

  // Unauthenticated public pages and assets must stay behind Cloudflare Access.
  for (const protectedPath of [
    "/",
    "/site/site.css",
    "/site/site.js",
    "/terms",
    "/privacy",
    "/tokushoho",
    "/demo",
    "/demo/preview.html",
    "/demo/data.js",
    "/demo.mp4",
    "/demo.webm",
    "/demo.webp",
    "/recordings/demo.mp4",
    "/onboarding-demo.mp4",
    "/onboarding-demo.webm",
    "/onboarding-demo.webp",
    "/recordings/onboarding-demo.mp4",
    "/robots.txt",
    "/sitemap.xml",
    "/ogp.png",
    "/.well-known/openai-apps-challenge",
    "/invite",
    "/invite-preview/example",
    "/unknown-page",
  ]) {
    assert.equal(isBypassed(protectedPath), false, `Must stay protected: ${protectedPath}`);
  }

  // App, auth, admin, MCP, OAuth, APIs, and PWA assets must bypass Cloudflare Access.
  for (const appPath of [
    "/app",
    "/_admin",
    "/_admin/users",
    "/_admin/logs",
    "/account",
    "/account/support",
    "/account/support/history",
    "/consent",
    "/login",
    "/register",
    "/invite/inv_" + "a".repeat(43),
    "/invite/lnk_" + "b".repeat(43),
    "/oauth/authorize",
    "/oauth/consent",
    "/oauth/register",
    "/oauth/token",
    "/oauth/revoke",
    "/api/auth/sign-in/email-otp",
    "/api/tasks",
    "/api/tasks/board",
    "/api/release",
    "/api/internal/intake-gateway-check",
    "/mcp",
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/_next/static/chunks/app.js",
    "/live/bundles/board-core.js",
    "/live/release-notice.js",
    "/demo/app.js",
    "/demo/headermetrics.css",
    "/demo/admin/admin.css",
    "/demo/admin/admin.js",
    "/brand/icon.svg",
    "/brand/taka-nagi.webmanifest",
    "/taka.webmanifest",
    "/push-sw.js",
    "/favicon.ico",
    "/apple-touch-icon.png",
  ]) {
    assert.equal(isBypassed(appPath), true, `Must bypass Access: ${appPath}`);
  }
});

test("dev と prd のレート制限バインディングは同一の上限を持ち、アカウント内で namespace_id を分離する", () => {
  const rules = [
    { name: "AUTH_LIMIT", namespace_id: "40101", simple: { limit: 30, period: 60 } },
    { name: "WEB_LIMIT", namespace_id: "40102", simple: { limit: 240, period: 60 } },
    { name: "MCP_LIMIT", namespace_id: "40103", simple: { limit: 600, period: 60 } },
    { name: "PUSH_TEST_LIMIT", namespace_id: "40104", simple: { limit: 3, period: 60 } },
    { name: "AI_LIMIT", namespace_id: "40105", simple: { limit: 10, period: 60 } },
  ];
  const prd = rateLimitBindings(rules, "prd");
  const dev = rateLimitBindings(rules, "dev");
  assert.equal(dev.length, prd.length);
  const prdNamespaces = new Set(prd.map((entry) => entry.namespaceId));
  const devNamespaces = new Set(dev.map((entry) => entry.namespaceId));
  assert.equal(prdNamespaces.size, prd.length);
  assert.equal(devNamespaces.size, dev.length);
  for (const [index, rule] of prd.entries()) {
    assert.equal(dev[index].name, rule.name);
    assert.deepEqual(dev[index].simple, rule.simple);
    assert.equal(rule.namespaceId, rules[index].namespace_id);
    assert.equal(dev[index].namespaceId, String(Number(rule.namespaceId) + 100));
    assert.equal(prdNamespaces.has(dev[index].namespaceId), false);
  }
  assert.throws(
    () =>
      rateLimitBindings(
        [{ name: "BAD", namespace_id: "not-a-number", simple: { limit: 1, period: 60 } }],
        "dev",
      ),
    /namespace_id/,
  );
});

test("GitHub App は任意で、設定した環境だけ3項目をまとめて検証する", () => {
  assert.equal(deployment(env, "prd").github, undefined);
  const github = {
    TAKA_GITHUB_CLIENT_ID: "Iv1.example-id",
    TAKA_GITHUB_CLIENT_SECRET: "s".repeat(40),
    TAKA_GITHUB_APP_SLUG: "taka-example",
  };
  const configured = { ...env, ...github };
  assert.equal(deployment(configured, "prd").github?.slug, "taka-example");
  for (const key of Object.keys(github))
    assert.throws(() => deployment({ ...configured, [key]: "" }, "prd"), new RegExp(key));
  assert.throws(() => deployment({ ...configured, TAKA_GITHUB_APP_SLUG:"bad/slug" }, "prd"), /TAKA_GITHUB_APP_SLUG/);
  for (const value of ["s".repeat(15), "s".repeat(513), "s ".repeat(10)])
    assert.throws(() => deployment({ ...configured, TAKA_GITHUB_CLIENT_SECRET:value }, "prd"),
      /^Error: Missing or invalid TAKA_GITHUB_CLIENT_SECRET$/);
});

test("Stripe は任意で、dev はテスト鍵・prd は本番鍵のみ許可する", () => {
  const devEnv = { ...env, TAKA_USER_WHITELISTS: "owner@example.org" };
  assert.equal(deployment(devEnv, "dev").stripe, undefined);
  assert.equal(deployment(env, "prd").stripe, undefined);
  const testKey = "sk_" + "test_" + "a".repeat(24);
  const restrictedTestKey = "rk_" + "test_" + "b".repeat(24);
  const liveKey = "sk_" + "live_" + "c".repeat(24);
  const restrictedLiveKey = "rk_" + "live_" + "d".repeat(24);
  assert.equal(deployment({ ...devEnv, STRIPE_SECRET_KEY: testKey }, "dev").stripe?.secretKey, testKey);
  assert.equal(deployment({ ...devEnv, STRIPE_SECRET_KEY: restrictedTestKey }, "dev").stripe?.secretKey, restrictedTestKey);
  assert.equal(deployment({ ...env, STRIPE_SECRET_KEY: liveKey }, "prd").stripe?.secretKey, liveKey);
  assert.equal(deployment({ ...env, STRIPE_SECRET_KEY: restrictedLiveKey }, "prd").stripe?.secretKey, restrictedLiveKey);
  // Cross-environment keys and malformed keys are strictly rejected.
  assert.throws(() => deployment({ ...devEnv, STRIPE_SECRET_KEY: liveKey }, "dev"), /^Error: Missing or invalid STRIPE_SECRET_KEY$/);
  assert.throws(() => deployment({ ...env, STRIPE_SECRET_KEY: testKey }, "prd"), /^Error: Missing or invalid STRIPE_SECRET_KEY$/);
  for (const bad of ["pk_" + "live_" + "a".repeat(24), "sk_" + "live_" + "a".repeat(15), liveKey + " bad"])
    assert.throws(() => deployment({ ...env, STRIPE_SECRET_KEY: bad }, "prd"), /^Error: Missing or invalid STRIPE_SECRET_KEY$/);
});

test("SemVer のリリース版は prd だけで検証して渡し、dev には渡さない", () => {
  assert.equal(deployment(env, "prd").releaseVersion, undefined);
  assert.equal(
    deployment({ ...env, TAKA_RELEASE_VERSION: "v0.1.0" }, "prd").releaseVersion,
    "v0.1.0",
  );
  assert.equal(
    deployment({ ...env, TAKA_USER_WHITELISTS: "owner@example.org", TAKA_RELEASE_VERSION: "v0.1.0" }, "dev").releaseVersion,
    undefined,
  );
  for (const invalid of ["1.0.0", "v1", "v01.0.0", "v1.0.0-beta", "v1.0.0\n", "<script>"]) {
    assert.throws(
      () => deployment({ ...env, TAKA_RELEASE_VERSION: invalid }, "prd"),
      /^Error: Missing or invalid TAKA_RELEASE_VERSION$/,
    );
  }
});
