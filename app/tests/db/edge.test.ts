import assert from "node:assert/strict";
import { test } from "node:test";
import { handleWebRequest } from "../../src/server/edge.ts";

function request(path: string, ip = "192.0.2.1", method = "GET") {
  const headers = new Headers({ "X-Forwarded-For": "192.0.2.1" });
  if (ip) headers.set("CF-Connecting-IP", ip);
  return new Request("https://taka.example.org" + path, { method, headers });
}
const next = async () => new Response("next");

test("dev は Cloudflare の IP の完全一致だけで画面と素材を許可する", async () => {
  const env = {
    TAKA_STAGE: "dev",
    WHITELIST_IPS: "192.0.2.1,2001:db8::1",
    ASSETS: {
      async fetch() {
        return new Response("asset");
      },
    },
  };
  for (const ip of ["192.0.2.1", "2001:db8::1"])
    assert.equal(
      await (
        await handleWebRequest(request("/favicon.ico", ip), env, next)
      ).text(),
      "asset",
    );
  for (const ip of ["", "192.0.2.10", "192.0.2.1,192.0.2.2", "2001:db8::2"]) {
    for (const path of [
      "/",
      "/admin",
      "/api/tasks",
      "/brand/icon.svg",
      "/mcp/other",
      "/oauth/authorize",
      "/oauth/token",
      "/.well-known/another",
    ]) {
      const res = await handleWebRequest(request(path, ip), env, next);
      assert.equal(res.status, 403, path);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
    }
  }
  assert.equal(
    (await handleWebRequest(request("/"), { TAKA_STAGE: "dev" }, next)).status,
    403,
  );
  assert.equal((await handleWebRequest(request("/"), {}, next)).status, 503);
});

test("許可外でも MCP の認証と内部 Cron の認証処理には到達できる", async () => {
  const env = { TAKA_STAGE: "dev" };
  for (const path of [
    "/mcp",
    "/oauth/register",
    "/oauth/token",
    "/oauth/revoke",
    "/api/internal/schedules",
    "/api/internal/notifications",
    "/api/internal/attachments",
  ]) {
    assert.equal(
      (await handleWebRequest(request(path, "", "POST"), env, next)).status,
      200,
      path,
    );
  }
  for (const path of [
    "/oauth/consent",
    "/api/internal/other",
    "/api/auth/sign-in/email-otp",
  ])
    assert.equal(
      (await handleWebRequest(request(path, "", "POST"), env, next)).status,
      403,
      path,
    );
});

test("prd は種類・IP ごとに制限し、超過した要求を処理せず、別 IP と他の種類は利用できる", async () => {
  const bucket = () => {
    const seen = new Set<string>();
    return {
      async limit({ key }: { key: string }) {
        const success = !seen.has(key);
        seen.add(key);
        return { success };
      },
    };
  };
  const env = {
    TAKA_STAGE: "prd",
    AUTH_LIMIT: bucket(),
    WEB_LIMIT: bucket(),
    MCP_LIMIT: bucket(),
  };
  let calls = 0;
  const app = async () => {
    calls++;
    return next();
  };
  for (const path of ["/api/auth/sign-in/email-otp", "/api/tasks", "/mcp"]) {
    const first = await handleWebRequest(
      request(path, "192.0.2.1", "POST"),
      env,
      app,
    );
    assert.equal(first.status, 200, path);
    const retry = await handleWebRequest(
      request(path, "192.0.2.1", "POST"),
      env,
      app,
    );
    assert.equal(retry.status, 429);
    assert.equal(retry.headers.get("retry-after"), "60");
    assert.equal(
      (await handleWebRequest(request(path, "192.0.2.2", "POST"), env, app))
        .status,
      200,
    );
  }
  assert.equal(calls, 6);
  assert.equal(
    (
      await handleWebRequest(
        request("/api/internal/schedules", "", "POST"),
        env,
        app,
      )
    ).status,
    200,
  );
  const broken = {
    async limit() {
      throw Error("private");
    },
  };
  for (const WEB_LIMIT of [undefined, broken]) {
    const res = await handleWebRequest(
      request("/"),
      { ...env, WEB_LIMIT },
      app,
    );
    assert.equal(res.status, 503);
    assert.doesNotMatch(await res.text(), /private/);
  }
});

test("マイクはボードの同一オリジンのみ許可", async () => {
  for (const path of ["/", "/admin", "/login"]) {
    const response = await handleWebRequest(request(path), { TAKA_STAGE:"dev", WHITELIST_IPS:"192.0.2.1" }, next);
    assert.equal(response.headers.get("permissions-policy"), `camera=(), microphone=${path === "/" ? "(self)" : "()"}, geolocation=()`);
  }
});
