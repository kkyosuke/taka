import { test } from "node:test";
import assert from "node:assert/strict";
import { deployment, stateBucket } from "../config.ts";

const env = {
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org",
  TAKA_EMAIL_FROM: "notify@example.org",
  BETTER_AUTH_SECRET: "a".repeat(32),
  TAKA_CRON_SECRET: "b".repeat(32),
};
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
    { ...env, WHITELIST_IPS: "192.0.2.1", TAKA_EMAIL_FROM: "example.org" },
    "dev",
  );
  const prd = deployment(env, "prd");
  assert.equal(dev.from, "noreply@example.org");
  assert.equal(prd.from, env.TAKA_EMAIL_FROM);
  assert.match(dev.signupPolicy, /^[0-9a-f]{64}$/);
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
test("AI Gateway は dev と prd で分離し、鍵の削除後も保持する", () => {
  const input = { ...env, WHITELIST_IPS: "192.0.2.1", GEMINI_API_KEY: "test-only-gemini-key" };
  const dev = deployment(input, "dev");
  assert.deepEqual(dev.gateway, {
    accountId: env.CLOUDFLARE_ACCOUNT_ID, aiGatewayId: "taka-intake-dev",
    authentication: true, byokOnly: true, multiproviderEnabled: false,
    collectLogs: false, logpush: false, cacheTtl: 0, cacheInvalidateOnUpdate: true,
    retryMaxAttempts: 1, rateLimitingInterval: 60, rateLimitingLimit: 30, rateLimitingTechnique: "fixed",
  });
  assert.equal(dev.geminiApiKey, input.GEMINI_API_KEY);
  const paused = deployment({ ...input, GEMINI_API_KEY: "" }, "dev");
  assert.deepEqual(paused.gateway, dev.gateway);
  assert.equal(paused.geminiApiKey, undefined);
  const prd = deployment(input, "prd");
  assert.deepEqual(prd.gateway, { ...dev.gateway, aiGatewayId: "taka-intake-prd", rateLimitingLimit: 120 });
  assert.equal(prd.geminiApiKey, input.GEMINI_API_KEY);
  assert.deepEqual(deployment(env, "prd").gateway, prd.gateway);
  assert.equal(deployment(env, "prd").geminiApiKey, undefined);
  for (const value of ["bad\nkey", "x".repeat(15), "a".repeat(513)]) {
    for (const stage of ["prd", "dev"])
      assert.throws(() => deployment({ ...input, GEMINI_API_KEY: value }, stage),
        /^Error: Missing or invalid GEMINI_API_KEY$/);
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

test("dev の許可 IP は必須。prd には渡さず、不正な値をエラーに含めない", () => {
  const config = { ...env, WHITELIST_IPS: "192.0.2.1, 2001:0db8::2" };
  assert.equal(deployment(config, "dev").whitelist, "192.0.2.1,2001:db8::2");
  assert.equal(deployment(config, "prd").whitelist, undefined);
  for (const WHITELIST_IPS of [
    undefined,
    "",
    "*",
    "192.0.2.1,",
    "192.0.2.1/24",
    "2001:db8::1%eth0",
    "localhost",
    "192.0.2.1,garbage",
  ]) {
    assert.throws(
      () => deployment({ ...env, WHITELIST_IPS }, "dev"),
      /^Error: Missing or invalid WHITELIST_IPS$/,
    );
  }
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
  const devEnv = { ...env, WHITELIST_IPS: "192.0.2.1" };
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
    deployment({ ...env, WHITELIST_IPS: "192.0.2.1", TAKA_RELEASE_VERSION: "v0.1.0" }, "dev").releaseVersion,
    undefined,
  );
  for (const invalid of ["1.0.0", "v1", "v01.0.0", "v1.0.0-beta", "v1.0.0\n", "<script>"]) {
    assert.throws(
      () => deployment({ ...env, TAKA_RELEASE_VERSION: invalid }, "prd"),
      /^Error: Missing or invalid TAKA_RELEASE_VERSION$/,
    );
  }
});
