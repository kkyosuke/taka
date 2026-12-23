import assert from "node:assert/strict";
import { test } from "node:test";
import { handleWebRequest } from "../../src/server/edge.ts";

function request(path: string, ip = "192.0.2.1", method = "GET") {
  const headers = new Headers({ "X-Forwarded-For": "192.0.2.1" });
  if (ip) headers.set("CF-Connecting-IP", ip);
  return new Request("https://taka.example.org" + path, { method, headers });
}
const next = async () => new Response("next");

test("本番のデモ動画だけに単一範囲を返し、末尾指定と範囲外を区別する", async () => {
  const env = {
    TAKA_STAGE: "prd",
    WEB_LIMIT: { async limit() { return { success: true }; } },
    ASSETS: {
      async fetch(req: Request) {
        assert.equal(new URL(req.url).pathname, "/recordings/demo.mp4");
        return new Response(req.method === "HEAD" ? null : "0123456789", {
          headers: { "Content-Type": "video/mp4", "Content-Length": "10" },
        });
      },
    },
  };
  const read = (range: string, method = "GET") => {
    const req = request("/demo.mp4", "192.0.2.1", method);
    if (range) req.headers.set("Range", range);
    return handleWebRequest(req, env, next);
  };
  for (const [range, expected, span] of [
    ["0-0", "0", "0-0"],
    ["4-6", "456", "4-6"],
    ["8-", "89", "8-9"],
    ["-3", "789", "7-9"],
    ["9-14", "9", "9-9"],
  ]) {
    const res = await read("bytes=" + range);
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-range"), "bytes " + span + "/10");
    assert.equal(res.headers.get("content-length"), String(expected.length));
    assert.equal(await res.text(), expected);
  }
  for (const range of ["bytes=10-", "bytes=6-3", "bytes=-0"]) {
    const res = await read(range);
    assert.equal(res.status, 416);
    assert.equal(res.headers.get("content-range"), "bytes */10");
  }
  for (const range of ["", "bytes=-", "bytes=0-1,3-4"]) {
    const res = await read(range);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "0123456789");
  }
  const head = await read("bytes=0-1", "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("accept-ranges"), "bytes");
  assert.equal(await head.text(), "");
  assert.equal(await (await read("", "POST")).text(), "next");
  assert.equal(await (await handleWebRequest(request("/demo"), env, next)).text(), "next");
});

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
      "/app",
      "/_admin",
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

test("許可外でも MCP の認証、内部 Cron、Stripe Webhook の認証処理には到達できる", async () => {
  const env = { TAKA_STAGE: "dev" };
  for (const path of [
    "/mcp",
    "/oauth/register",
    "/oauth/token",
    "/oauth/revoke",
    "/api/internal/schedules",
    "/api/internal/notifications",
    "/api/internal/attachments",
    "/api/billing/webhook",
  ]) {
    assert.equal(
      (await handleWebRequest(request(path, "", "POST"), env, next)).status,
      200,
      path,
    );
  }
  assert.equal(
    (await handleWebRequest(request("/api/billing/webhook", "", "GET"), env, next)).status,
    403,
    "GET /api/billing/webhook",
  );
  for (const path of [
    "/oauth/consent",
    "/api/internal/other",
    "/api/auth/sign-in/email-otp",
    "/api/billing/checkout",
    "/api/billing/portal",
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

test("マイクはボード（/app）の同一オリジンのみ許可", async () => {
  for (const path of ["/", "/app", "/_admin", "/login"]) {
    const response = await handleWebRequest(request(path), { TAKA_STAGE:"dev", WHITELIST_IPS:"192.0.2.1" }, next);
    assert.equal(response.headers.get("permissions-policy"), `camera=(), microphone=${path === "/app" ? "(self)" : "()"}, geolocation=()`);
  }
});

test("5xx 応答には X-Robots-Tag: noindex, nofollow を付与し、200 公開応答には付与しない", async () => {
  const env = { TAKA_STAGE: "dev", WHITELIST_IPS: "192.0.2.1" };
  const ok = await handleWebRequest(request("/terms"), env, async () => new Response("ok", { status: 200 }));
  assert.equal(ok.headers.get("x-robots-tag"), null);

  const err500 = await handleWebRequest(
    request("/terms"),
    env,
    async () => new Response("error", { status: 500 }),
  );
  assert.equal(err500.status, 500);
  assert.equal(err500.headers.get("x-robots-tag"), "noindex, nofollow");

  const denied503 = await handleWebRequest(request("/terms"), {}, next);
  assert.equal(denied503.status, 503);
  assert.equal(denied503.headers.get("x-robots-tag"), "noindex, nofollow");

  const denied403 = await handleWebRequest(request("/terms", ""), env, next);
  assert.equal(denied403.status, 403);
  assert.equal(denied403.headers.get("x-robots-tag"), null);
});

test("公開デモ動画は 200・206 Range の両方で 1 日キャッシュを許可し、404 は透過する", async () => {
  const { demoVideo } = await import("../../src/server/demo-video.ts");
  const payload = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
  const assets = {
    async fetch(req: Request) {
      if (new URL(req.url).pathname === "/recordings/demo.mp4") {
        return new Response(payload, { status: 200, headers: { "Content-Type": "video/mp4" } });
      }
      return new Response("Not Found", { status: 404 });
    },
  };
  const full = await demoVideo(new Request("https://taka.example/demo.mp4"), assets);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("cache-control"), "public, max-age=86400");
  assert.equal(full.headers.get("accept-ranges"), "bytes");

  const partial = await demoVideo(
    new Request("https://taka.example/demo.mp4", { headers: { Range: "bytes=2-5" } }),
    assets,
  );
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("cache-control"), "public, max-age=86400");
  assert.equal(partial.headers.get("content-range"), "bytes 2-5/8");
  assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), new Uint8Array([2, 3, 4, 5]));

  const notFound = await demoVideo(new Request("https://taka.example/missing.mp4"), assets);
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get("cache-control"), null);
});
