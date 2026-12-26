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

  for (const videoPath of ["/demo.webm", "/onboarding-demo.mp4", "/onboarding-demo.webm"]) {
    const req = request(videoPath, "192.0.2.1", "GET");
    req.headers.set("Range", "bytes=1-3");
    const res = await handleWebRequest(
      req,
      {
        ...env,
        ASSETS: {
          async fetch(assetReq: Request) {
            assert.equal(new URL(assetReq.url).pathname, "/recordings" + videoPath);
            return new Response("0123456789", {
              headers: {
                "Content-Type": videoPath.endsWith(".webm") ? "video/webm" : "video/mp4",
                "Content-Length": "10",
              },
            });
          },
        },
      },
      next,
    );
    assert.equal(res.status, 206, videoPath);
    assert.equal(res.headers.get("content-range"), "bytes 1-3/10", videoPath);
    assert.equal(await res.text(), "123", videoPath);
  }
});

test("dev と prd はともに種類・IP ごとに制限し、超過した要求を処理せず、別 IP と他の種類は利用できる", async () => {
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
  for (const stage of ["dev", "prd"] as const) {
    const env = {
      TAKA_STAGE: stage,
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
      assert.equal(first.status, 200, `${stage} ${path}`);
      const retry = await handleWebRequest(
        request(path, "192.0.2.1", "POST"),
        env,
        app,
      );
      assert.equal(retry.status, 429, `${stage} ${path}`);
      assert.equal(retry.headers.get("retry-after"), "60");
      assert.equal(
        retry.headers.get("x-robots-tag"),
        stage === "dev" ? "noindex, nofollow" : null,
      );
      assert.equal(
        (await handleWebRequest(request(path, "192.0.2.2", "POST"), env, app))
          .status,
        200,
      );
    }
    assert.equal(calls, 6);
    for (const internal of [
      "/api/internal/schedules",
      "/api/internal/notifications",
      "/api/internal/attachments",
      "/api/internal/billing",
      "/api/billing/webhook",
    ]) {
      assert.equal(
        (
          await handleWebRequest(
            request(internal, "", "POST"),
            env,
            app,
          )
        ).status,
        200,
        internal,
      );
    }
    assert.equal(
      (await handleWebRequest(request("/api/billing/webhook", "", "GET"), env, app))
        .status,
      503,
      "GET /api/billing/webhook must not bypass rate limiting",
    );
    assert.equal(
      (await handleWebRequest(request("/api/internal/billing", "", "GET"), env, app))
        .status,
      503,
      "GET /api/internal/billing must not bypass rate limiting",
    );
    for (const nonBypass of [
      "/api/internal/other",
      "/api/billing/checkout",
      "/api/billing/portal",
      "/api/billing/sync",
    ]) {
      assert.equal(
        (await handleWebRequest(request(nonBypass, "", "POST"), env, app)).status,
        503,
        nonBypass,
      );
    }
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
      assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
      assert.doesNotMatch(await res.text(), /private/);
    }
    const noIp = await handleWebRequest(request("/", ""), env, app);
    assert.equal(noIp.status, 503);
    assert.equal(noIp.headers.get("x-robots-tag"), "noindex, nofollow");
  }
  assert.equal((await handleWebRequest(request("/"), {}, next)).status, 503);
});

test("マイクはボード（/app）の同一オリジンのみ許可", async () => {
  const allowAll = { async limit() { return { success: true }; } };
  for (const path of ["/", "/app", "/_admin", "/login"]) {
    const response = await handleWebRequest(
      request(path),
      { TAKA_STAGE: "dev", WEB_LIMIT: allowAll },
      next,
    );
    assert.equal(
      response.headers.get("permissions-policy"),
      `camera=(), microphone=${path === "/app" ? "(self)" : "()"}, geolocation=()`,
    );
  }
});

test("prd は 5xx のみに、dev はすべての応答に X-Robots-Tag: noindex, nofollow を付与する", async () => {
  const allowAll = { async limit() { return { success: true }; } };
  const prdEnv = { TAKA_STAGE: "prd", WEB_LIMIT: allowAll };
  const devEnv = { TAKA_STAGE: "dev", WEB_LIMIT: allowAll };

  const prdOk = await handleWebRequest(request("/terms"), prdEnv, async () => new Response("ok", { status: 200 }));
  assert.equal(prdOk.headers.get("x-robots-tag"), null);

  const devOk = await handleWebRequest(request("/terms"), devEnv, async () => new Response("ok", { status: 200 }));
  assert.equal(devOk.headers.get("x-robots-tag"), "noindex, nofollow");

  const err500 = await handleWebRequest(
    request("/terms"),
    prdEnv,
    async () => new Response("error", { status: 500 }),
  );
  assert.equal(err500.status, 500);
  assert.equal(err500.headers.get("x-robots-tag"), "noindex, nofollow");

  const denied503 = await handleWebRequest(request("/terms"), {}, next);
  assert.equal(denied503.status, 503);
  assert.equal(denied503.headers.get("x-robots-tag"), "noindex, nofollow");

  const denyLimit = { async limit() { return { success: false }; } };
  const prd429 = await handleWebRequest(request("/terms"), { TAKA_STAGE: "prd", WEB_LIMIT: denyLimit }, next);
  assert.equal(prd429.status, 429);
  assert.equal(prd429.headers.get("x-robots-tag"), null);

  const dev429 = await handleWebRequest(request("/terms"), { TAKA_STAGE: "dev", WEB_LIMIT: denyLimit }, next);
  assert.equal(dev429.status, 429);
  assert.equal(dev429.headers.get("x-robots-tag"), "noindex, nofollow");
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

test("RFC 3986 の非予約文字パーセントエンコードでも AUTH_LIMIT・Permissions-Policy が適用される", async () => {
  const hits: string[] = [];
  const track = (name: string) => ({
    async limit({ key }: { key: string }) {
      hits.push(`${name}:${key}`);
      return { success: true };
    },
  });
  const env = {
    TAKA_STAGE: "prd",
    AUTH_LIMIT: track("AUTH"),
    MCP_LIMIT: track("MCP"),
    WEB_LIMIT: track("WEB"),
  };
  for (const [encoded, method, expectedBucket] of [
    ["/%6fauth/register", "POST", "AUTH"],
    ["/%6fauth/authorize", "GET", "AUTH"],
    ["/%61pi/auth/sign-in/email", "POST", "AUTH"],
    ["/%6dcp", "POST", "MCP"],
  ] as const) {
    hits.length = 0;
    const res = await handleWebRequest(request(encoded, "192.0.2.9", method), env, next);
    assert.equal(res.status, 200, encoded);
    assert.deepEqual(hits, [`${expectedBucket}:192.0.2.9`], encoded);
  }
  const appRes = await handleWebRequest(request("/%61pp", "192.0.2.9", "GET"), env, next);
  assert.equal(
    appRes.headers.get("permissions-policy"),
    "camera=(), microphone=(self), geolocation=()",
  );
});

test("内部 Cron・Webhook の POST も未設定ステージを 503 で拒否し、エッジのセキュリティヘッダーと dev の noindex を付与する", async () => {
  for (const internal of [
    "/api/internal/schedules",
    "/api/internal/notifications",
    "/api/internal/attachments",
    "/api/internal/billing",
    "/api/billing/webhook",
  ]) {
    let called = false;
    const noStage = await handleWebRequest(
      request(internal, "", "POST"),
      {},
      async () => {
        called = true;
        return new Response("ok");
      },
    );
    assert.equal(noStage.status, 503, internal);
    assert.equal(called, false, internal);

    const devRes = await handleWebRequest(
      request(internal, "", "POST"),
      { TAKA_STAGE: "dev" },
      async () => new Response("ok"),
    );
    assert.equal(devRes.status, 200, internal);
    assert.equal(devRes.headers.get("x-robots-tag"), "noindex, nofollow", internal);
    assert.equal(devRes.headers.get("x-content-type-options"), "nosniff", internal);
    assert.equal(devRes.headers.get("strict-transport-security"), "max-age=31536000", internal);

    const prdErr = await handleWebRequest(
      request(internal, "", "POST"),
      { TAKA_STAGE: "prd" },
      async () => new Response("err", { status: 500 }),
    );
    assert.equal(prdErr.status, 500, internal);
    assert.equal(prdErr.headers.get("x-robots-tag"), "noindex, nofollow", internal);
  }
});

