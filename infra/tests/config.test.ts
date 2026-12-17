import { test } from "node:test";
import assert from "node:assert/strict";
import { production } from "../config.ts";

const env = {
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  CLOUDFLARE_ZONE_ID: "b".repeat(32),
  CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org",
  TAKA_EMAIL_FROM: "notify@example.org",
  BETTER_AUTH_SECRET: "a".repeat(32),
  TAKA_CRON_SECRET: "b".repeat(32),
  RESEND_API_KEY: "dummy",
};
test("prd の認証・Cron では同じ HTTPS origin を使用する", () => {
  assert.equal(production(env, "prd").origin, "https://taka.example.org");
  assert.throws(() => production(env, "dev"), /prd/);
  assert.throws(
    () =>
      production({ ...env, TAKA_CRON_SECRET: env.BETTER_AUTH_SECRET }, "prd"),
    /separate/,
  );
  for (const key of Object.keys(env))
    assert.throws(
      () => production({ ...env, [key]: "" }, "prd"),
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
      () => production({ ...env, CLOUDFLARE_CUSTOM_DOMAIN: name }, "prd"),
      /DOMAIN/,
    );
  }
  for (const key of [
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_ZONE_ID",
    "BETTER_AUTH_SECRET",
    "TAKA_CRON_SECRET",
  ]) {
    assert.throws(
      () => production({ ...env, [key]: "f".repeat(31) }, "prd"),
      new RegExp(key),
    );
  }
  for (const key of ["TAKA_ADMIN_EMAILS", "TAKA_EMAIL_FROM"]) {
    assert.throws(
      () => production({ ...env, [key]: "a@a.org\ncc:user@a.org" }, "prd"),
      new RegExp(key),
    );
  }
});
