import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { jwtVerify } from "jose";
import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { copyFileSync, existsSync, readdirSync, readFileSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { build as esbuild } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { PNG } from "pngjs";

test("Cloudflare の静的ファイルに公開デモの動画とポスターが含まれる", () => {
  for (const file of [
    "recordings/demo.mp4",
    "recordings/demo.webm",
    "demo.webp",
    "recordings/onboarding-demo.mp4",
    "recordings/onboarding-demo.webm",
    "onboarding-demo.webp",
  ]) {
    const source = readFileSync("public/" + file);
    assert.ok(source.length > 0);
    assert.deepEqual(readFileSync(".open-next/assets/" + file), source);
  }
});

test("Cloudflare の静的ファイルに鷹の SVG と各サイズのアイコンが含まれる", () => {
  const asset = (name) => readFileSync(".open-next/assets/" + name);
  assert.deepEqual(asset("push-sw.js"), readFileSync("public/push-sw.js"));
  assert.deepEqual(
    asset("brand/icon.svg"),
    readFileSync("../assets/brand/icon.svg"),
  );
  const ico = asset("favicon.ico");
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 3);
  const sizes = [6, 22, 38].map((offset) => {
    assert.equal(ico[offset], ico[offset + 1]);
    return ico[offset];
  });
  assert.deepEqual(
    sizes.sort((a, b) => a - b),
    [16, 32, 48],
  );
  const png = asset("apple-touch-icon.png");
  assert.equal(png.readUInt32BE(16), 180);
  assert.equal(png.readUInt32BE(20), 180);
  const ogp = asset("ogp.png");
  assert.deepEqual(ogp, readFileSync("../assets/brand/ogp.png"));
  assert.equal(ogp.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(ogp.readUInt32BE(16), 1200);
  assert.equal(ogp.readUInt32BE(20), 630);
  for (const id of ["hayate", "nagi", "akane"]) {
    const path = id === "hayate" ? "taka.webmanifest" : `brand/taka-${id}.webmanifest`;
    const manifest = JSON.parse(asset(path));
    for (const icon of manifest.icons) assert.ok(asset(icon.src.slice(1)).length);
    assert.equal(asset(`brand/${id}-180.png`).readUInt32BE(16), 180);
    const prefix = id === "hayate" ? "" : id + "-";
    assert.equal(asset(`brand/${prefix}launch-1170x2532.png`).readUInt32BE(20), 2532);
  }
});

test("ハッシュ付きバンドルと縮小メール画像が生成され、_headers は静的アセットに含まれない", () => {
  assert.equal(existsSync(".open-next/assets/_headers"), false);
  const builtAssets = JSON.parse(readFileSync(".generated/assets.json", "utf8"));
  assert.match(
    builtAssets.accountBundle,
    /^\/live\/bundles\/account\.[a-f0-9]{10}\.bundle\.js$/,
  );
  for (const path of Object.values(builtAssets)) {
    const built = readFileSync(".open-next/assets" + path);
    assert.ok(built.length > 0, path);
    assert.deepEqual(built, readFileSync("public" + path));
  }
  const boardCoreSource = readFileSync(".open-next/assets" + builtAssets.boardCoreJs, "utf8");
  assert.ok(
    boardCoreSource.includes(builtAssets.accountBundle),
    "board-core must import content-hashed accountBundle",
  );
  assert.equal(
    boardCoreSource.includes("/live/account.bundle.js"),
    false,
    "board-core must not import unhashed /live/account.bundle.js",
  );
  const board = readFileSync(".generated/board.html", "utf8");
  const appScript = readFileSync("public/demo/app.js");
  const appHash = createHash("sha256").update(appScript).digest("hex").slice(0, 10);
  assert.equal(builtAssets.boardAppJs, `/live/bundles/board-app.${appHash}.bundle.js`);
  assert.deepEqual(readFileSync(".open-next/assets" + builtAssets.boardAppJs), appScript);
  assert.ok(board.includes(`<script src="${builtAssets.boardAppJs}"></script>`));
  assert.ok(!board.includes("/demo/app.js"));
  assert.ok(readFileSync(".open-next/assets/demo/preview.html", "utf8").includes('<script src="/demo/app.js"></script>'));
  const release = JSON.parse(readFileSync(".generated/release.json", "utf8"));
  const stylesheets = board.match(/<link[^>]+rel="stylesheet"[^>]*>/g) ?? [];
  const expectedStylesheets = [
    builtAssets.boardBaseCss,
    builtAssets.boardUiCss,
    ...(release ? ["/live/release-notice.css"] : []),
  ];
  assert.equal(stylesheets.length, expectedStylesheets.length);
  assert.deepEqual(
    stylesheets.map((tag) => tag.match(/href="([^"]+)"/)?.[1]),
    expectedStylesheets,
  );
  assert.ok(board.startsWith("<!DOCTYPE html>") || board.includes(`<head><script src="${builtAssets.preflightBundle}"></script>`));
  assert.ok(board.includes(`<head><script src="${builtAssets.preflightBundle}"></script>`));
  assert.ok(board.includes('<style data-task-filters>'));
  const emailJson = readFileSync(".generated/email-images.json", "utf8");
  assert.ok(Buffer.byteLength(emailJson) < 60_000, "Email images JSON must stay compact");
  const emailImages = JSON.parse(emailJson);
  const mascot = PNG.sync.read(Buffer.from(emailImages.mascot, "base64"));
  const wordmark = PNG.sync.read(Buffer.from(emailImages.wordmark, "base64"));
  assert.ok(mascot.width <= 196 && mascot.height <= 224);
  assert.ok(wordmark.width <= 172 && wordmark.height > 0);
});

const config = JSON.parse(readFileSync("wrangler.json", "utf8"));

// Miniflare counts requests in fixed windows aligned to the Unix epoch.
// Leave five seconds for the whole burst, including local Worker startup.
function rateLimitWaitMs(name, now) {
  const { simple } = config.ratelimits.find((rule) => rule.name === name);
  const period = simple.period * 1000;
  const remaining = period - (now % period);
  return remaining < 5000 ? remaining : 0;
}

test("レート制限の検証は集計期間の残りが5秒未満なら次の期間まで待つ", () => {
  for (const name of ["AUTH_LIMIT", "PUSH_TEST_LIMIT", "AI_LIMIT"]) {
    assert.equal(rateLimitWaitMs(name, 55_000), 0);
    assert.equal(rateLimitWaitMs(name, 55_001), 4999);
    assert.equal(rateLimitWaitMs(name, 119_999), 1);
    assert.equal(rateLimitWaitMs(name, 120_000), 0);
  }
});

async function worker(t, signupPolicy, stage = "prd", github, ai = false, releaseVersion, stripe) {
  const origin = "https://taka.example.org";
  const from = "test@example.org";
  const dir = mkdtempSync(join(tmpdir(), "taka-mail-"));
  let assetsDir = config.assets.directory;
  if (stage === "dev") {
    // Production uploads app/assets.headers as the WorkerVersion `_headers` module;
    // mirror that in Miniflare without polluting .open-next/assets/.
    assetsDir = mkdtempSync(join(tmpdir(), "taka-assets-"));
    t.after(() => rmSync(assetsDir, { recursive: true, force: true }));
    const sourceAssets = resolve(config.assets.directory);
    for (const entry of readdirSync(sourceAssets)) {
      symlinkSync(join(sourceAssets, entry), join(assetsDir, entry));
    }
    copyFileSync("assets.headers", join(assetsDir, "_headers"));
  }
  // Miniflare writes structured send_email text parts asynchronously.
  async function received(count) {
    for (let i = 0; i < 100; i++) {
      const files = readdirSync(dir, { recursive: true }).filter((f) =>
        f.endsWith(".txt"),
      );
      if (files.length === count) {
        const bodies = files.map((f) => readFileSync(join(dir, f), "utf8"));
        if (bodies.every(Boolean)) return bodies;
      }
      await delay(30);
    }
    assert.fail("Expected " + count + " local emails");
  }
  const secret = "c".repeat(32);
  const vapid = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pushes = [];
  const mf = new Miniflare({
    ...convertV4MiniflareOptions({
      email: {
        send_email: config.send_email.map((entry) => ({
          ...entry,
          allowed_sender_addresses: [from],
        })),
      },
      ratelimits: Object.fromEntries(
        config.ratelimits.map(({ name, ...setting }) => [name, setting]),
      ),
      ...(stage === "dev"
        ? {
            assets: {
              directory: assetsDir,
              binding: "ASSETS",
              run_worker_first: false,
              routerConfig: { has_user_worker: true },
            },
          }
        : {}),
      ...(ai
        ? {
            modules: [
              {
                type: "ESModule",
                path: "ai-entry.mjs",
                contents: `import app from "./worker.js";
const ai = {
  gateway() {
    return {
      async run() {
        return Response.json({
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Worker応答" }] } }],
        });
      },
    };
  },
};
export default {
  fetch(request, env, ctx) {
    return app.fetch(request, { ...env, AI: ai }, ctx);
  },
};
`,
              },
              {
                type: "ESModule",
                path: "worker.js",
                contents: readFileSync(".open-next/upload/worker.js"),
              },
            ],
          }
        : {
            modules: true,
            scriptPath: ".open-next/upload/worker.js",
          }),
      cf: false,
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
      d1Databases: ["DB"],
      r2Buckets: config.r2_buckets.map((entry) => entry.binding),
      bindings: {
        BETTER_AUTH_URL: origin,
        ...(github ? {
          TAKA_GITHUB_CLIENT_ID: "Iv1.local-worker",
          TAKA_GITHUB_CLIENT_SECRET: crypto.randomUUID(),
          TAKA_GITHUB_APP_SLUG: "taka-worker-test",
        } : {}),
        ...(ai ? {
          INTAKE_GATEWAY: `taka-intake-${stage}`,
          GEMINI_API_KEY: crypto.randomUUID(),
        } : {}),
        ...(stripe ? {
          STRIPE_SECRET_KEY: stripe.secretKey,
          STRIPE_WEBHOOK_SECRET: stripe.webhookSecret,
          STRIPE_PRICE_STANDARD_MONTHLY: stripe.standardPriceId,
          STRIPE_PRICE_PRO_MONTHLY: stripe.proPriceId,
          STRIPE_PRICE_APEX_MONTHLY: stripe.apexPriceId,
          STRIPE_PREVIOUS_PRICE_STANDARD_MONTHLY: stripe.previousStandardPriceId,
          STRIPE_PREVIOUS_PRICE_PRO_MONTHLY: stripe.previousProPriceId,
          STRIPE_PREVIOUS_PRICE_APEX_MONTHLY: stripe.previousApexPriceId,
          STRIPE_PREVIOUS_RELEASE_COUPON_ID: stripe.previousReleaseCouponId,
          ...(stripe.legacyStandardPriceId
            ? { STRIPE_LEGACY_PRICE_STANDARD_MONTHLY: stripe.legacyStandardPriceId }
            : {}),
          ...(stripe.legacyProPriceId
            ? { STRIPE_LEGACY_PRICE_PRO_MONTHLY: stripe.legacyProPriceId }
            : {}),
          ...(stripe.legacyApexPriceId
            ? { STRIPE_LEGACY_PRICE_APEX_MONTHLY: stripe.legacyApexPriceId }
            : {}),
          ...(stripe.releaseCouponId
            ? { STRIPE_INTRO_COUPON_ID: stripe.releaseCouponId }
            : {}),
          ...(stripe.legacyReleaseCouponId
            ? { STRIPE_LEGACY_RELEASE_COUPON_ID: stripe.legacyReleaseCouponId }
            : {}),
          STRIPE_PORTAL_CONFIGURATION_ID: stripe.portalConfigurationId,
        } : {}),
        TAKA_STAGE: stage,
        ...(releaseVersion !== undefined ? { TAKA_RELEASE_VERSION: releaseVersion } : {}),
        ...(signupPolicy ? { TAKA_SIGNUP_POLICY: signupPolicy } : {}),
        BETTER_AUTH_SECRET: crypto.randomUUID(),
        TAKA_CRON_SECRET: secret,
        TAKA_EMAIL_FROM: from,
        TAKA_VAPID_JWK: JSON.stringify(vapid.privateKey.export({format:"jwk"})),
      },
      outboundService: async (req) => {
        if (req.url === "https://web.push.apple.com/test-device") {
          pushes.push({ auth: req.headers.get("authorization"), body: await req.text(), method: req.method });
          return new Response(null, {status:201});
        }
        if (stripe && req.url.startsWith("https://api.stripe.com/")) {
          return stripe.handler(req);
        }
        if (github) return github(req);
        throw Error("External network disabled");
      },
    }),
    resourceTmpPath: dir,
  });
  t.after(async () => {
    await mf.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = await mf.getD1Database("DB");
  for (const file of readdirSync("drizzle")
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    await db.batch(
      readFileSync("drizzle/" + file, "utf8")
        .split("--> statement-breakpoint")
        .filter((sql) => sql.trim())
        .map((sql) => db.prepare(sql)),
    );
  }
  async function check(path, status, options = {}) {
    const res = await mf.dispatchFetch(origin + path, {
      ...options,
      headers: { "CF-Connecting-IP": "192.0.2.1", ...options.headers },
    });
    if (Array.isArray(status))
      assert.ok(status.includes(res.status), path + " " + res.status);
    else assert.equal(res.status, status, path);
    return res;
  }
  const post = (path, data, status = 200) =>
    check("/api/auth/" + path, status, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
      },
      body: JSON.stringify(data),
    });
  return { origin, secret, check, db, post, received, pushes, vapid, bucket: await mf.getR2Bucket("ATTACHMENTS") };
}

test("dev は IP 制限なしで本番同様に動作しつつ、noindex・指定アドレスの新規登録制限・既存ユーザーログインを維持する", async (t) => {
  const email = "owner@example.org";
  const other = "owner+other@example.org";
  const policy = ["first@example.org", email]
    .map((address) => createHash("sha256").update(address).digest("hex"))
    .join(",");
  const { origin, db, post, received, check } = await worker(t, policy, "dev", undefined, true);
  const anyIp = {
    headers: {
      "CF-Connecting-IP": "198.51.100.42",
    },
  };
  // Any client IP can access app/auth/MCP routes without an IP allowlist.
  const loginRes = await check("/login", 200, anyIp);
  assert.equal(loginRes.headers.get("x-robots-tag"), "noindex, nofollow");
  const unauthedApp = await check("/app", 307, { ...anyIp, redirect: "manual" });
  assert.equal(unauthedApp.headers.get("location"), "/login");
  assert.equal(unauthedApp.headers.get("x-robots-tag"), "noindex, nofollow");
  const tasksRes = await check("/api/tasks", 401, anyIp);
  assert.equal(tasksRes.headers.get("x-robots-tag"), "noindex, nofollow");
  await check("/mcp", 401, anyIp);
  await check("/api/internal/intake-gateway-check", 401, { ...anyIp, method: "POST" });
  await check("/api/internal/live-gateway-check", 401, { ...anyIp, method: "POST" });
  await check("/.well-known/oauth-authorization-server", 200, anyIp);

  const builtAssets = JSON.parse(readFileSync(".generated/assets.json", "utf8"));
  assert.equal(
    (await check("/brand/icon.svg", 200, anyIp)).headers.get("cache-control"),
    "public, max-age=86400, stale-while-revalidate=604800",
  );
  assert.equal(
    (await check("/brand/taka-nagi.webmanifest", 200, anyIp)).headers.get("cache-control"),
    "public, max-age=3600",
  );
  assert.equal(
    (await check(builtAssets.boardBaseCss, 200, anyIp)).headers.get("cache-control"),
    "public, max-age=31536000, immutable",
  );
  assert.equal(
    (await check(builtAssets.boardCoreJs, 200, anyIp)).headers.get("cache-control"),
    "public, max-age=31536000, immutable",
  );
  assert.equal(
    (await check(builtAssets.boardAppJs, 200, anyIp)).headers.get("cache-control"),
    "public, max-age=31536000, immutable",
  );
  assert.equal(
    (await check("/live/install.js", 200, anyIp)).headers.get("cache-control"),
    "public, max-age=3600, stale-while-revalidate=86400",
  );
  await check("/_headers", 404, anyIp);
  for (const format of ["mp4", "webm"]) {
    const path = "/demo." + format;
    const video = await check(path, 206, { headers: { Range: "bytes=1-15" } });
    assert.equal(video.headers.get("accept-ranges"), "bytes");
    assert.equal(video.headers.get("content-type"), "video/" + format);
    assert.equal(video.headers.get("x-robots-tag"), "noindex, nofollow");
    const source = readFileSync("public/recordings" + path);
    assert.equal(video.headers.get("content-range"), "bytes 1-15/" + source.length);
    assert.deepEqual(Buffer.from(await video.arrayBuffer()), source.subarray(1, 16));
  }
  const release = await check("/api/release", 200, anyIp);
  assert.equal(release.headers.get("cache-control"), "no-store");
  assert.equal(release.headers.get("x-robots-tag"), "noindex, nofollow");
  const current = await release.json();
  assert.deepEqual(current, JSON.parse(readFileSync(".generated/release.json", "utf8")));
  const resource = await check("/.well-known/oauth-protected-resource/mcp", 200, anyIp);
  assert.equal(resource.headers.get("X-TAKA-Release"), current ? current.sequence + ":" + current.revision : null);
  const sw = await check("/push-sw.js", 200, anyIp);
  assert.match(sw.headers.get("content-type"), /javascript/);
  assert.equal(sw.headers.get("cache-control"), "no-cache, must-revalidate");
  const send = (email, status) =>
    post("email-otp/send-verification-otp", { email, type: "sign-in" }, status);
  const denied = await send(other, 403);
  assert.equal((await denied.json()).code, "SIGNUP_RESTRICTED");
  assert.equal(
    await db.prepare("SELECT COUNT(*) AS n FROM verification").first("n"),
    0,
  );

  await send(email.toUpperCase(), 200);
  const [mail] = await received(1);
  const otp = mail.match(/確認コードは (\d{6}) です/)?.[1];
  assert.ok(otp);
  // Simulate a valid code issued just before the policy changed.
  await db
    .prepare(
      "INSERT INTO verification SELECT 'previous', ?, value, expires_at, created_at, updated_at FROM verification WHERE identifier = ?",
    )
    .bind("sign-in-otp-" + other, "sign-in-otp-" + email)
    .run();
  const blocked = await post("sign-in/email-otp", { email: other, otp }, 403);
  assert.equal((await blocked.json()).code, "SIGNUP_RESTRICTED");
  assert.equal(
    await db.prepare("SELECT COUNT(*) AS n FROM user").first("n"),
    0,
  );

  const ownerLogin = await post("sign-in/email-otp", { email, otp });
  const ownerCookie = ownerLogin.headers.getSetCookie().map((h) => h.split(";")[0]).join("; ");
  assert.equal(
    await db.prepare("SELECT email FROM user").first("email"),
    email,
  );
  // dev enforces PUSH_TEST_LIMIT and AI_LIMIT just like prd.
  const ownerVersions = await legalVersions(check, ownerCookie);
  await check("/api/legal", 200, {
    method: "POST",
    headers: { cookie: ownerCookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ ...ownerVersions, confirmed: ["terms", "privacy"] }),
  });
  const endpoint = "https://web.push.apple.com/test-device";
  await check("/api/tasks/push", 200, {
    method: "POST",
    headers: { cookie: ownerCookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ endpoint, enabled: true }),
  });
  await delay(rateLimitWaitMs("PUSH_TEST_LIMIT", Date.now()));
  for (let i = 0; i < 3; i++) {
    await check("/api/tasks/push/test", 200, {
      method: "POST",
      headers: { cookie: ownerCookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ endpoint }),
    });
  }
  await check("/api/tasks/push/test", 429, {
    method: "POST",
    headers: { cookie: ownerCookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ endpoint }),
  });
  const askRes = await check("/api/tasks/ask", 200, {
    method: "POST",
    headers: { cookie: ownerCookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ question: "こんにちは", consent: true }),
  });
  assert.deepEqual(await askRes.json(), { answer: "Worker応答" });

  await db
    .prepare(
      "INSERT INTO user(id,name,email,email_verified,created_at,updated_at) VALUES('existing','Existing',?,1,0,0)",
    )
    .bind(other)
    .run();
  await send(other, 200);
  const messages = await received(2);
  const code = (messages.find((text) => text !== mail) ?? mail).match(
    /確認コードは (\d{6}) です/,
  )?.[1];
  assert.ok(code);
  const session = await post("sign-in/email-otp", { email: other, otp: code });
  assert.equal((await session.json()).user.id, "existing");
});

test("prd で認証の上限に達したら 429 を返し、通常の Web と MCP は維持する", async (t) => {
  const { check, origin } = await worker(t, "open");
  await check("/api/internal/intake-gateway-check", 401, { method: "POST" });
  await check("/api/internal/live-gateway-check", 401, { method: "POST" });
  await check("/api/tasks/live", 426);
  await check("/api/tasks/live", 403, {
    headers: { Upgrade: "websocket", Origin: "https://evil.example" },
  });
  await check("/api/tasks/live?ticket=invalid", 401, {
    headers: { Upgrade: "websocket", Origin: origin },
  });
  // A GET exercises the auth bucket without creating clients or sending mail.
  await delay(rateLimitWaitMs("AUTH_LIMIT", Date.now()));
  const responses = await Promise.all(
    Array.from({ length: 31 }, () => check("/oauth/authorize", [200, 429])),
  );
  const limited = responses.filter((response) => response.status === 429);
  assert.equal(limited.length, 1);
  assert.equal(limited[0].headers.get("retry-after"), "60");
  await check("/login", 200);
  await check("/mcp", 401);
  await check("/oauth/authorize", 200, {
    headers: { "CF-Connecting-IP": "192.0.2.99" },
  });
});

async function legalVersions(check, cookie) {
  const { subject, documents } = await (
    await check("/api/legal", 200, { headers: { cookie } })
  ).json();
  return { subject, ...Object.fromEntries(documents.map((d) => [d.kind, d.version])) };
}

test("Worker で GitHub の認証、インストール先、レビューのタスク化、解除を確認する", async t => {
  const review = {
    id:"PR_read", number:37, title:"本棚の表示を更新", state:"OPEN",
    repository:{ nameWithOwner:"sample/reader" },
    reviewRequests:{ nodes:[{ requestedReviewer:{databaseId:42} }] },
  };
  const github = async req => {
    if (req.url === "https://github.com/login/oauth/access_token") {
      const params = new URLSearchParams(await req.text());
      assert.equal(params.get("code"), "test-code");
      assert.equal(params.get("client_id"), "Iv1.local-worker");
      return Response.json({ access_token:"worker-test-token", expires_in:3600 });
    }
    assert.equal(req.headers.get("authorization"), "Bearer worker-test-token");
    if (req.url === "https://api.github.com/user") return Response.json({ id:42, login:"aozora" });
    if (req.url === "https://api.github.com/graphql") {
      const {query,variables} = await req.json();
      assert.equal(req.method,"POST");
      if (variables.id) {
        assert.equal(variables.id,review.id);
        return Response.json({data:{node:review}});
      }
      assert.match(query,/user-review-requested:@me/);
      return Response.json({data:{search:{nodes:[review],pageInfo:{hasNextPage:false,endCursor:null}}}});
    }
    assert.equal(req.url, "https://api.github.com/user/installations?per_page=100");
    return Response.json({ total_count:1, installations:[{
      account:{ login:"example-org", type:"Organization" },
      repository_selection:"selected", permissions:{ pull_requests:"read" },
    }] });
  };
  const { origin, check, db, post, received } = await worker(t, "open", "prd", github);
  const email = "github@example.org";
  await post("email-otp/send-verification-otp", { email, type:"sign-in" });
  const otp = (await received(1))[0].match(/確認コードは (\d{6}) です/)?.[1];
  const login = await post("sign-in/email-otp", { email, otp });
  const cookie = login.headers.getSetCookie().map(h => h.split(";")[0]).join("; ");
  const headers = { cookie, origin };
  const versions = await legalVersions(check, cookie);
  await check("/api/legal", 200, {
    method:"POST", headers:{ ...headers, "content-type":"application/json" },
    body:JSON.stringify({ ...versions, confirmed:["terms", "privacy"] }),
  });
  const { boardId } = await (await check("/api/tasks/board", 200, { headers })).json();
  const call = (suffix, data, status = 200) => check("/api/tasks/github-reviews" + suffix, status, {
    method:"POST", headers:{...headers,"content-type":"application/json"}, body:JSON.stringify({ boardId,...data }),
  });
  await call("",{after:"example"},403);
  const path = "/api/account/github";
  await check(path, 409, { method:"POST", headers });
  await check(path, 204, { method:"PUT", headers });
  assert.deepEqual(await (await check(path, 200, { headers })).json(), { added:true, status:"available", login:null });
  await call("",{after:"example"},403);
  const { url } = await (await check(path, 200, { method:"POST", headers })).json();
  const state = new URL(url).searchParams.get("state");
  const result = await check(path + "/callback?code=test-code&state=" + state, 303, { headers, redirect:"manual" });
  assert.equal(result.headers.get("referrer-policy"), "no-referrer");
  assert.equal(new URL(result.headers.get("location"), origin).href, origin + "/app#integrations/connected");
  const view = await (await check(path, 200, { headers })).json();
  assert.equal(view.status, "connected");
  assert.equal(view.login, "aozora");
  assert.deepEqual(view.accounts, [{ name:"example-org", organization:true, selected:true, readable:true }]);
  const row = await db.prepare("SELECT credential FROM github_connection").first();
  assert.doesNotMatch(row.credential, /worker-test-token/);
  const {items} = await (await call("",{after:"example"})).json();
  assert.equal(items.length,1);
  const confirm = {id:review.id, title:review.title, url:"https://github.com/sample/reader/pull/37"};
  await call("/task",{...confirm,title:"差し替え"},409);
  const saved = await (await call("/task",confirm)).json();
  assert.equal((await (await call("/task",confirm)).json()).id,saved.id);
  const again = await (await call("",{after:"example"})).json();
  assert.equal(again.items[0].taskId,saved.id);
  await check(path + "?unlinked=1", 409, { method:"DELETE", headers });
  await check(path, 204, { method:"DELETE", headers });
  await call("/task",confirm,403);
  await call("",{after:"example"},403);
  assert.equal(await db.prepare("SELECT * FROM github_connection").first(), null);
});

test("登録設定が欠けた Worker は新規登録を拒否する", async (t) => {
  const { post } = await worker(t);
  const denied = await post(
    "email-otp/send-verification-otp",
    { email: "user@example.org", type: "sign-in" },
    403,
  );
  assert.equal((await denied.json()).code, "SIGNUP_RESTRICTED");
});

test("本番 Worker で D1・OTP・セッション・Cron 認証が動く", async (t) => {
  const email = "user@example.org";
  const { origin, secret, check, db, post, received, bucket, pushes, vapid } = await worker(t, "open");
  const challenge = await check("/.well-known/openai-apps-challenge", 200);
  assert.match(challenge.headers.get("content-type"), /^text\/plain\b/);
  assert.equal(challenge.headers.get("set-cookie"), null);
  const robotsRes = await check("/robots.txt", 200);
  const robotsText = await robotsRes.text();
  assert.match(robotsText, /Disallow:\s*\/app\b/);
  assert.match(robotsText, /Disallow:\s*\/_admin\b/);
  assert.match(robotsText, /Disallow:\s*\/api\//);
  assert.match(robotsText, /Sitemap:\s*https:\/\/taka\.kyosuke\.dev\/sitemap\.xml/);
  const sitemapRes = await check("/sitemap.xml", 200);
  const sitemapText = await sitemapRes.text();
  assert.match(sitemapText, /<loc>https:\/\/taka\.kyosuke\.dev\/<\/loc>/);
  assert.match(sitemapText, /<loc>https:\/\/taka\.kyosuke\.dev\/terms<\/loc>/);
  assert.match(sitemapText, /<loc>https:\/\/taka\.kyosuke\.dev\/privacy<\/loc>/);
  const home = await check("/", 200);
  assert.equal(home.headers.get("x-robots-tag"), null);
  const homeHtml = await home.text();
  assert.ok(homeHtml.includes('<link rel="canonical" href="https://taka.kyosuke.dev/" />'));
  assert.ok(homeHtml.includes('<meta property="og:image" content="https://taka.kyosuke.dev/ogp.png" />'));
  assert.match(homeHtml, /href="\/login"/);
  const unauthedApp = await check("/app", 307, { redirect: "manual" });
  assert.equal(unauthedApp.headers.get("location"), "/login");
  const legacyLaunch = await check("/?launch=home", 307, { redirect: "manual" });
  assert.equal(legacyLaunch.headers.get("location"), "/app?launch=home");
  const unauthedAdmin = await check("/_admin", 307, { redirect: "manual" });
  assert.equal(unauthedAdmin.headers.get("location"), "/login");
  const oldAdmin = await check("/admin", 404);
  assert.match(await oldAdmin.text(), /ページが見つかりません/);
  const login = await check("/login", 200);
  assert.equal(login.headers.get("x-content-type-options"), "nosniff");
  assert.equal(login.headers.get("x-frame-options"), "SAMEORIGIN");
  await check("/api/tasks", 401);
  await check("/mcp", 401, { method: "POST" });
  await post("email-otp/send-verification-otp", { email, type: "sign-in" });
  const [codeMail] = await received(1);
  const otp = codeMail.match(/確認コードは (\d{6}) です/)?.[1];
  assert.ok(otp);
  const session = await post("sign-in/email-otp", { email, otp });
  const cookie = session.headers
    .getSetCookie()
    .map((h) => h.split(";")[0])
    .join("; ");
  const initial = await legalVersions(check, cookie);
  const accept = async (versions, confirmed, status = 200) => {
    return check("/api/legal", status, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ ...versions, confirmed }),
    });
  };
  await check("/terms", 200);
  await check("/privacy", 200);
  const tokushoho = await check("/tokushoho", 200);
  assert.equal(tokushoho.headers.get("set-cookie"), null);
  const tokushohoHtml = await tokushoho.text();
  assert.match(tokushohoHtml, /特定商取引法に基づく表記/);
  assert.match(tokushohoHtml, /¥350／月（税込）/);
  assert.match(tokushohoHtml, /id="refund-policy"/);
  assert.match(tokushohoHtml, /返金には原則として応じられません/);
  const missingPage = await check("/does-not-exist-check", 404);
  assert.equal(missingPage.headers.get("set-cookie"), null);
  assert.equal(missingPage.headers.get("x-content-type-options"), "nosniff");
  assert.equal(missingPage.headers.get("x-frame-options"), "SAMEORIGIN");
  const missingHtml = await missingPage.text();
  const mainMatch = missingHtml.match(/<main>([\s\S]*?)<\/main>/);
  assert.ok(mainMatch, "Expected <main> in 404 HTML");
  assert.match(mainMatch[1], /ページが見つかりません/);
  assert.equal(mainMatch[1].includes("does-not-exist-check"), false);
  const missingTerms = await check("/terms?v=999", 404);
  assert.match(await missingTerms.text(), /ページが見つかりません/);
  await db.prepare("ALTER TABLE legal_document RENAME TO legal_document_500_test").run();
  try {
    const serverErr = await check("/terms", 500);
    assert.equal(serverErr.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal(serverErr.headers.get("x-content-type-options"), "nosniff");
    assert.equal(serverErr.headers.get("x-frame-options"), "SAMEORIGIN");
    const errHtml = await serverErr.text();
    assert.match(errHtml, /<meta name="robots" content="noindex"/);
    assert.match(errHtml, /\\"errorScripts\\":\[\[/);
    assert.match(errHtml, /E\{\\"digest\\":\\"[A-Za-z0-9_-]{1,64}\\"\}/);
    assert.equal(errHtml.includes("legal_document_500_test"), false);
    assert.equal(errHtml.includes("no such table"), false);
    assert.equal(errHtml.includes("D1_ERROR"), false);
  } finally {
    await db.prepare("ALTER TABLE legal_document_500_test RENAME TO legal_document").run();
  }
  const recoveredTerms = await check("/terms", 200);
  assert.equal(recoveredTerms.headers.get("x-robots-tag"), null);
  const demo = await check("/demo", 200);
  assert.equal(demo.headers.get("set-cookie"), null);
  assert.match(await demo.text(), /<video\b[^>]*\bcontrols\b/);
  await check("/api/tasks/board", 403, { headers: { cookie } });
  await accept(initial, ["terms", "privacy"]);
  const authedSite = await check("/", 200, { headers: { cookie } });
  assert.equal(authedSite.headers.get("x-robots-tag"), null);
  assert.match(await authedSite.text(), /href="\/app"[^>]*>ボードを開く/);
  const authedApp = await check("/app", 200, { headers: { cookie } });
  assert.equal(authedApp.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.match(await authedApp.text(), /<body data-authenticated/);
  const integrations = "/api/account/github";
  const unloaded = await check(integrations, 200, { headers: { cookie } });
  assert.deepEqual(await unloaded.json(), { added: false, status: "unconfigured", login: null });
  for (const method of ["PUT", "POST"])
    await check(integrations, 503, { method, headers: { cookie, origin } });
  assert.equal(await db.prepare("SELECT * FROM github_connection").first(), null);
  const create = {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({
      title: "Worker からの依頼",
      requestId: crypto.randomUUID(),
    }),
  };
  const { id: createdTask } = await (await check("/api/tasks/requests", 201, create)).json();
  await check("/api/tasks/requests", 201, create);
  const attachmentPath = "/api/tasks/" + createdTask + "/attachments";
  const mount = (name, media, body) => check(attachmentPath, 201, {
    method: "POST",
    headers: { cookie, origin, "content-type": media, "x-attachment-name": name },
    body,
  });
  const htmlAttachment = await (await mount("summary.html", "text/html", "<h1>合計</h1><img src='https://example.org/sample.png'>")).json();
  const preview = await check(attachmentPath + "/" + htmlAttachment.id, 200, { headers: { cookie } });
  assert.match(preview.headers.get("content-security-policy") ?? "", /^sandbox;/);
  assert.equal(preview.headers.get("referrer-policy"), "no-referrer");
  const markup = await preview.text();
  assert.match(markup, /<h1>合計<\/h1>/);
  assert.doesNotMatch(markup, /example.org|<img/);
  assert.equal("objectKey" in htmlAttachment, false);
  const stored = await db.prepare("SELECT * FROM task_attachment WHERE id=?").bind(htmlAttachment.id).first();
  assert.equal(stored.preview, null);
  assert.equal(await (await bucket.get(stored.object_key)).text(), markup);
  const legacyId = crypto.randomUUID();
  await db.prepare("INSERT INTO task_attachment(id,board_id,task_id,name,media,size,preview) VALUES(?,?,?,?,?,?,?)")
    .bind(legacyId, stored.board_id, createdTask, "old.html", "text/html", stored.size, Buffer.from(markup).toString("base64")).run();
  const getLegacy = async () => (await check(attachmentPath + "/" + legacyId, 200, { headers: { cookie } })).text();
  assert.equal(await getLegacy(), markup);
  await check("/api/internal/attachments", 401, { method: "POST", headers: { cookie } });
  const sweep = async () => (await check("/api/internal/attachments", 200, {
    method: "POST", headers: { authorization: "Bearer " + secret },
  })).json();
  assert.deepEqual(await sweep(), { migrated: 1, removed: 0, failed: 0, remaining: 0 });
  assert.deepEqual(await sweep(), { migrated: 0, removed: 0, failed: 0, remaining: 0 });
  assert.equal(await getLegacy(), markup);
  await check(attachmentPath + "/" + htmlAttachment.id, 204, { method: "DELETE", headers: { cookie, origin } });
  assert.equal(await bucket.get(stored.object_key), null);
  const png = new PNG({ width: 1, height: 1 });
  png.data.fill(255);
  const image = await (await mount("sample.png", "image/png", PNG.sync.write(png))).json();
  const picture = await check(attachmentPath + "/" + image.id, 200, { headers: { cookie } });
  assert.equal(picture.headers.get("content-type"), "image/png");
  assert.equal(PNG.sync.read(Buffer.from(await picture.arrayBuffer())).width, 1);
  const board = await check("/api/tasks/board", 200, { headers: { cookie } });
  assert.equal(board.headers.get("cache-control"), "private, no-store");
  const boardEtag = board.headers.get("etag");
  assert.match(boardEtag ?? "", /^W\/"[A-Za-z0-9_-]{22}"$/);
  assert.match(await board.text(), /Worker からの依頼/);
  const boardNotModified = await check("/api/tasks/board", 304, {
    headers: { cookie, "if-none-match": boardEtag },
  });
  assert.equal(boardNotModified.headers.get("cache-control"), "private, no-store");
  assert.equal(boardNotModified.headers.get("etag"), boardEtag);
  assert.equal(await boardNotModified.text(), "");
  assert.equal(
    await db.prepare("SELECT count(*) AS n FROM task").first("n"),
    1,
  );
  const forbiddenAdmin = await check("/_admin", 403, { headers: { cookie } });
  assert.equal(forbiddenAdmin.headers.get("x-robots-tag"), "noindex, nofollow");
  await check("/admin", 404, { headers: { cookie } });
  await check("/api/internal/schedules", 200, {
    method: "POST",
    headers: {
      authorization: "Bearer " + secret,
      "content-type": "application/json",
    },
    body: JSON.stringify({ date: "2026-01-01" }),
  });
  const publish = (id) => db
    .prepare(
      "INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,published_at) SELECT ?,id,'news','更新','お知らせ本文',0,0,? FROM user",
    )
    .bind(id, Date.now())
    .run();
  await publish("news");
  await check("/api/internal/notifications", 401, { method: "POST" });
  const dispatch = async () =>
    (
      await check("/api/internal/notifications", 200, {
        method: "POST",
        headers: { authorization: "Bearer " + secret },
      })
    ).json();
  assert.deepEqual(await dispatch(), {
    sent: 1,
    failed: 0,
    retry: 0,
    skipped: 0,
  });
  assert.deepEqual(await dispatch(), {
    sent: 0,
    failed: 0,
    retry: 0,
    skipped: 0,
  });
  assert.ok(
    (await received(2)).some(
      (text) =>
        text.includes("お知らせ本文") &&
        text.includes(origin + "/app#notifications"),
    ),
  );
  // Exercise packaged Next.js routes and the real D1 column mappings.
  const discovery = await check("/.well-known/oauth-protected-resource/mcp", 200);
  const built = JSON.parse(readFileSync(".generated/release.json", "utf8"));
  assert.equal(discovery.headers.get("X-TAKA-Release"), built ? built.sequence + ":" + built.revision : null);
  const metadata = await discovery.json();
  assert.equal(metadata.resource, origin + "/mcp");
  await check("/.well-known/oauth-authorization-server", 200);
  const redirect_uri = "http://localhost:8082/callback";
  const registration = await check("/oauth/register", 201, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Codex",
      redirect_uris: [redirect_uri],
    }),
  });
  const { client_id } = await registration.json();
  const code_verifier = "A".repeat(43);
  const query = new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: "code",
    state: "roundtrip",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256")
      .update(code_verifier)
      .digest("base64url"),
    resource: metadata.resource,
    scope: "mcp",
  }).toString();
  const consent = await check("/oauth/authorize?" + query, 200, {
    headers: { cookie },
  });
  assert.match(
    consent.headers.get("content-security-policy") ?? "",
    /frame-ancestors 'none'/,
  );
  const html = await consent.text();
  const fields = new URLSearchParams({ agent: "new", decision: "allow" });
  for (const name of ["query", "time", "approval"]) {
    const match = html.match(new RegExp('name="' + name + '" value="([^"]+)"'));
    assert.ok(match, name);
    fields.set(name, match[1].replaceAll("&amp;", "&"));
  }
  const redirect = await check("/oauth/consent", 303, {
    method: "POST",
    headers: {
      cookie,
      origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: fields.toString(),
    redirect: "manual",
  });
  assert.equal(redirect.headers.get("referrer-policy"), "no-referrer");
  const code = new URL(redirect.headers.get("location")).searchParams.get(
    "code",
  );
  assert.ok(code);
  const tokens = await check("/oauth/token", 200, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id,
      redirect_uri,
      code_verifier,
    }).toString(),
  });
  const { access_token } = await tokens.json();
  const mcp = {
    method: "POST",
    headers: {
      authorization: "Bearer " + access_token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  };
  await check("/mcp", 200, mcp);
  await db
    .prepare(
      "INSERT INTO legal_document SELECT 'privacy',max(version)+1,'2026-12-20','改定','プライバシー改定' FROM legal_document WHERE kind='privacy'",
    )
    .run();
  await check("/mcp", 403, mcp);
  await check("/api/tasks/board", 403, { headers: { cookie } });
  await accept(initial, ["privacy"], 409);
  await accept({ ...initial, privacy: initial.privacy + 1 }, ["privacy"]);
  await check("/mcp", 200, mcp);
  await check("/oauth/revoke", 200, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id, token: access_token }).toString(),
  });
  await check("/mcp", 401, mcp);
  // Use the real compiled Worker and D1. Only the external push service is replaced.
  const endpoint = "https://web.push.apple.com/test-device";
  const pushPath = "/api/tasks/push";
  const config = await (await check(pushPath, 200, {headers:{cookie}})).json();
  assert.deepEqual(Object.keys(config), ["publicKey"]);
  assert.equal(Buffer.from(config.publicKey, "base64url").length, 65);
  const ownerPost = (path, body, status=200) => check("/api/tasks/"+path, status, {
    method:"POST", headers:{cookie,origin,"content-type":"application/json"}, body:JSON.stringify(body),
  });
  await ownerPost("push", {endpoint,enabled:true});
  const actor = await (await ownerPost("agents",{name:"Push test"})).json();
  const {token} = await (await ownerPost("agents/"+actor.id+"/key",{})).json();
  const report = (action, body, taskId = createdTask) => check("/api/tasks/"+taskId+"/"+action, 200, {
    method:"POST", headers:{authorization:"Bearer "+token,"content-type":"application/json"}, body:JSON.stringify(body),
  });
  await report("claim",{assignedOnly:false});
  await report("questions",{version:1,message:"通知に含めない質問"});
  await check("/api/tasks/notifications",200,{
    method:"PATCH",headers:{cookie,origin,"content-type":"application/json"},
    body:JSON.stringify({topic:"question",enabled:false}),
  });
  // Testing the subscription must not consume the queued notification.
  await delay(rateLimitWaitMs("PUSH_TEST_LIMIT", Date.now()));
  for (let i=0;i<3;i++) await ownerPost("push/test",{endpoint});
  await ownerPost("push/test",{endpoint},429);
  assert.equal(pushes.length,3);
  assert.deepEqual(await dispatch(), {sent:1,skipped:1,retry:0,failed:0});
  assert.deepEqual(await dispatch(), {sent:0,skipped:0,retry:0,failed:0});
  assert.equal(pushes.length,4);
  // Backdate a device and occurrence. Exercise the deployed Cron route,
  // subscription lookup and owner-only handoff without waiting an hour.
  const slot = (Math.floor(Date.now() / 60000) - 61) * 60000;
  const jst = new Date(slot + 9 * 3600000);
  const scheduleId = crypto.randomUUID();
  const occurrenceId = crypto.randomUUID();
  await db.batch([
    db.prepare("UPDATE push_subscription SET registered_at=? WHERE endpoint=?").bind(slot, endpoint),
    db.prepare("INSERT INTO schedule(id,board_id,created_by,created_at) VALUES (?,?,?,?)")
      .bind(scheduleId, stored.board_id, actor.id, slot),
    db.prepare(`INSERT INTO schedule_revision
      (schedule_id,effective_at,board_id,changed_by,enabled,title,description,time_zone,frequency,minute,hour)
      VALUES (?,?,?,?,1,'定期点検','非公開','Asia/Tokyo','daily',?,?)`)
      .bind(scheduleId, slot, stored.board_id, actor.id, jst.getUTCMinutes(), jst.getUTCHours()),
    db.prepare(`INSERT INTO task(id,board_id,title,description,created_at,schedule_id,revision_at,scheduled_at)
      VALUES (?,?,'定期点検','非公開',?,?,?,?)`)
      .bind(occurrenceId, stored.board_id, slot, scheduleId, slot, slot),
  ]);
  assert.deepEqual(await dispatch(), {sent:1,skipped:0,retry:0,failed:0});
  assert.deepEqual(await dispatch(), {sent:0,skipped:0,retry:0,failed:0});
  assert.equal(pushes.length,5);
  const notice = async () => (await ownerPost("push/notice", {endpoint})).json();
  assert.deepEqual(await notice(), {taskId:occurrenceId, badgeCount:1});
  assert.deepEqual(await notice(), {taskId:null, badgeCount:1});
  // Owner push delivery is independent of who may pick up this occurrence.
  async function pending() {
    const response = await check("/mcp", 200, {
      ...mcp, headers: { ...mcp.headers, authorization: "Bearer " + token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "get_pending_actions", arguments: {} } }),
    });
    const { result } = await response.json();
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  }
  assert.deepEqual((await pending()).actions, []);
  await db.prepare("UPDATE task SET assigned_agent_id=? WHERE id=?").bind(actor.id, occurrenceId).run();
  const due = await pending();
  assert.deepEqual(due.agent_inbox, {
    has_pending_replies: false, has_pending_actions: true, assigned_ready: 1, scheduled_overdue: 1,
  });
  assert.deepEqual(due.actions.map(a => [a.id, a.reason, a.since]), [
    [occurrenceId, "scheduled_overdue", new Date(slot).toISOString()],
  ]);
  // Keep the previous email preference, then opt in to completion on push only.
  const channelsPath = "/api/tasks/notifications/channels";
  const channels = async () => (await check(channelsPath, 200, { headers: { cookie } })).json();
  const initialChannels = await channels();
  assert.equal(initialChannels.emailEnabled, true);
  assert.equal(initialChannels.email.question, false);
  assert.equal(initialChannels.push.question, true);
  assert.equal(initialChannels.email.completion, true);
  assert.equal(initialChannels.push.completion, false);
  await check(channelsPath, 403, { headers: { authorization: "Bearer " + token } });
  const saveChannel = async (change) => {
    const saved = await check(channelsPath, 200, {
      method: "PATCH",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(change),
    });
    assert.deepEqual(await saved.json(), change);
  };
  await saveChannel({ channel: "email", topic: "completion", enabled: false });
  await saveChannel({ channel: "push", topic: "completion", enabled: true });
  const selected = await channels();
  assert.equal(selected.email.completion, false);
  assert.equal(selected.push.completion, true);
  await report("claim", { assignedOnly: true }, occurrenceId);
  await report("complete", { version: 1, message: "非公開の報告" }, occurrenceId);
  assert.deepEqual(await dispatch(), { sent: 1, skipped: 0, retry: 0, failed: 0 });
  assert.deepEqual(await dispatch(), { sent: 0, skipped: 0, retry: 0, failed: 0 });
  assert.equal(pushes.length, 6);
  // Older workers treat any taskId as an overdue reminder.
  assert.deepEqual(await notice(), { topic: "completion", eventTaskId: occurrenceId, badgeCount: 1 });
  assert.deepEqual(await notice(), { taskId: null, badgeCount: 1 });
  // The email switch suppresses queued and new announcements without clearing
  // topic choices. Re-enabling it only allows new mail.
  assert.equal(selected.email.announcement, true);
  await publish("queued");
  await saveChannel({ channel: "email", enabled: false });
  assert.deepEqual(await channels(), { ...selected, emailEnabled: false });
  await publish("muted");
  assert.deepEqual(await dispatch(), { sent: 0, skipped: 1, retry: 0, failed: 0 });
  await received(2);
  await saveChannel({ channel: "email", enabled: true });
  assert.deepEqual(await channels(), selected);
  assert.deepEqual(await dispatch(), { sent: 0, skipped: 0, retry: 0, failed: 0 });
  await publish("resumed");
  assert.deepEqual(await dispatch(), { sent: 1, skipped: 0, retry: 0, failed: 0 });
  await received(3);
  assert.equal(pushes.length, 6);
  for (const push of pushes) {
    assert.equal(push.method,"POST");
    assert.equal(push.body,"");
    const [,jwt, key] = /^vapid t=([^,]+), k=(.+)$/.exec(push.auth);
    assert.equal(key,config.publicKey);
    const {payload} = await jwtVerify(jwt, vapid.publicKey, {
      audience:"https://web.push.apple.com", subject:origin, algorithms:["ES256"],
    });
    assert.deepEqual(Object.keys(payload).sort(),["aud","exp","sub"]);
  }
});

test("D1 に管理者が作成したIDでログインでき、公開登録とメール認証は使えない", async (t) => {
  const { origin, check, post, db, received } = await worker(t, "open");
  const email = "owner@example.org";
  await post("email-otp/send-verification-otp", { email, type: "sign-in" });
  const otp = (await received(1))[0].match(/確認コードは (\d{6}) です/)?.[1];
  assert.ok(otp);
  const session = await post("sign-in/email-otp", { email, otp });
  const cookies = (res) =>
    res.headers
      .getSetCookie()
      .map((h) => h.split(";")[0])
      .join("; ");
  const accept = async (cookie) => {
    const versions = await legalVersions(check, cookie);
    await check("/api/legal", 200, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({
        ...versions,
        confirmed: ["terms", "privacy"],
      }),
    });
  };
  await accept(cookies(session));
  await db
    .prepare(
      "INSERT INTO operator(user_id,role,granted_at) SELECT id,'admin',0 FROM user",
    )
    .run();
  const password = crypto.randomUUID();
  const create = {
    method: "POST",
    headers: {
      origin,
      cookie: cookies(session),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      action: "createPasswordUser",
      loginId: "Review-1",
      password,
    }),
  };
  const created = await check("/api/admin", 200, create);
  assert.deepEqual(Object.keys(await created.json()), ["id"]);
  await check("/api/admin", 409, create);
  const address = "review-1@id.taka.invalid";
  await post(
    "email-otp/send-verification-otp",
    { email: address, type: "sign-in" },
    403,
  );
  await post("sign-in/email-otp", { email: address, otp }, 403);
  await post(
    "sign-up/email",
    { name: "Test", email: "other@example.org", password },
    404,
  );
  await post("sign-in/email", { email, password }, 403);
  await post(
    "sign-in/email",
    { email: address, password: crypto.randomUUID() },
    401,
  );
  const login = await post("sign-in/email", { email: address, password });
  const headers = { cookie: cookies(login) };
  await check("/api/tasks/board", 403, { headers });
  await accept(headers.cookie);
  await check("/api/tasks/board", 200, { headers });
  await check("/api/admin", 403, { headers });
  await check("/api/auth/passkey/generate-register-options", 403, { headers });
  await received(1);
});

test("prd の AI_LIMIT はユーザーごとに毎分 10 回まで許可し、超過時は 429 と Retry-After を返しつつ別ユーザーを阻害しない", async (t) => {
  const { origin, check, post, received } = await worker(t, "open", "prd", undefined, true);
  const cookies = (res) =>
    res.headers
      .getSetCookie()
      .map((h) => h.split(";")[0])
      .join("; ");
  const seenMails = new Set();
  const signIn = async (email, expectedMailCount) => {
    await post("email-otp/send-verification-otp", { email, type: "sign-in" });
    const mails = await received(expectedMailCount);
    const mail = mails.find((body) => !seenMails.has(body)) ?? mails[0];
    seenMails.add(mail);
    const otp = mail.match(/確認コードは (\d{6}) です/)?.[1];
    assert.ok(otp);
    const cookie = cookies(await post("sign-in/email-otp", { email, otp }));
    const versions = await legalVersions(check, cookie);
    await check("/api/legal", 200, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ ...versions, confirmed: ["terms", "privacy"] }),
    });
    return cookie;
  };
  const cookieA = await signIn("ai-limit-a@example.org", 1);
  const cookieB = await signIn("ai-limit-b@example.org", 2);
  const ask = (cookie, status = 200) =>
    check("/api/tasks/ask", status, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ question: "こんにちは", consent: true }),
    });

  await delay(rateLimitWaitMs("AI_LIMIT", Date.now()));
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(await (await ask(cookieA, 200)).json(), { answer: "Worker応答" });
  }
  const limited = await ask(cookieA, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  const limitedBody = await limited.json();
  assert.equal(limitedBody.code, "AI_USER_RATE_LIMITED");
  assert.match(limitedBody.error, /一時的な上限/);
  // Another user sharing the same IP is unaffected.
  assert.deepEqual(await (await ask(cookieB, 200)).json(), { answer: "Worker応答" });
});

test("prd の TAKA_RELEASE_VERSION は正規の SemVer だけを /app と /api/release に反映する", async (t) => {
  const built = JSON.parse(readFileSync(".generated/release.json", "utf8"));
  for (const [input, expectedTag] of [
    ["v1.2.3", "v1.2.3"],
    ["<script>alert(1)</script>", null],
  ]) {
    const { origin, check, post, received } = await worker(t, "open", "prd", undefined, false, input);
    const release = await (await check("/api/release", 200)).json();
    assert.deepEqual(release, built ? (expectedTag ? { ...built, version: expectedTag } : built) : null);
    const email = expectedTag ? "ver-ok@example.org" : "ver-bad@example.org";
    await post("email-otp/send-verification-otp", { email, type: "sign-in" });
    const [mail] = await received(1);
    const otp = mail.match(/確認コードは (\d{6}) です/)?.[1];
    assert.ok(otp);
    const login = await post("sign-in/email-otp", { email, otp });
    const cookie = login.headers.getSetCookie().map((h) => h.split(";")[0]).join("; ");
    const versions = await legalVersions(check, cookie);
    await check("/api/legal", 200, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ ...versions, confirmed: ["terms", "privacy"] }),
    });
    const html = await (await check("/app", 200, { headers: { cookie } })).text();
    const badges = html.match(/<small class="board-version">[^<]*<\/small>/g) ?? [];
    assert.equal(badges.length, 2);
    if (expectedTag) {
      assert.deepEqual(badges, [
        `<small class="board-version">バージョン ${expectedTag}</small>`,
        `<small class="board-version">バージョン ${expectedTag}</small>`,
      ]);
    } else {
      assert.ok(badges.every((badge) => !badge.includes("<script>")));
    }
  }
});

test("Worker で Stripe Checkout・リダイレクト拒否・Webhook 同期・画面内解約／変更・請求書取得・Customer Portal が動く", async (t) => {
  const secretKey = ["sk", "test", "w".repeat(24)].join("_");
  const webhookSecret = ["whsec", "test", "w".repeat(24)].join("_");
  const standardPriceId = "price_worker_standard_monthly_regular";
  const proPriceId = "price_worker_pro_monthly_regular";
  const apexPriceId = "price_worker_apex_monthly_regular";
  const legacyStandardPriceId = "price_worker_standard_monthly_legacy";
  const legacyProPriceId = "price_worker_pro_monthly_legacy";
  const legacyReleaseCouponId = "coupon_worker_release_50_legacy";
  const releaseCouponId = "coupon_worker_release_30";
  const portalConfigurationId = "bpc_worker_test";
  const stripeCalls = [];
  let redirectNextPortal = true;
  let capturedBoardId = "";
  const introEnd = Math.floor(Date.now() / 1000) + 182 * 86400;
  let liveSub = {
    id: "sub_worker_1",
    customer: "cus_worker_1",
    status: "active",
    current_period_end: 1_800_000_000,
    cancel_at_period_end: false,
    metadata: { board_id: "", taka_offer: "intro" },
    items: { data: [{ id: "si_worker_1", price: { id: standardPriceId } }] },
    discounts: [{ coupon: { id: releaseCouponId }, end: introEnd }],
  };

  const stripe = {
    secretKey,
    webhookSecret,
    standardPriceId,
    proPriceId,
    apexPriceId,
    previousStandardPriceId: "price_worker_previous_standard",
    previousProPriceId: "price_worker_previous_pro",
    previousApexPriceId: "price_worker_previous_apex",
    previousReleaseCouponId: "coupon_worker_release_50",
    legacyStandardPriceId,
    legacyProPriceId,
    legacyReleaseCouponId,
    releaseCouponId,
    portalConfigurationId,
    handler: async (req) => {
      assert.equal(req.headers.get("authorization"), `Bearer ${secretKey}`);
      const url = new URL(req.url);
      const bodyText = req.method === "POST" ? await req.text() : "";
      stripeCalls.push({ method: req.method, path: url.pathname, body: bodyText });
      if (req.method === "POST" && url.pathname === "/v1/customers") {
        const params = new URLSearchParams(bodyText);
        assert.equal(params.get("email"), "billing-worker@example.org");
        assert.equal(params.get("metadata[board_id]"), capturedBoardId);
        assert.equal(req.headers.get("idempotency-key"), `taka-customer-${capturedBoardId}`);
        return Response.json({ id: "cus_worker_1" });
      }
      if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
        const params = new URLSearchParams(bodyText);
        assert.equal(params.get("mode"), "subscription");
        assert.equal(params.get("customer"), "cus_worker_1");
        assert.equal(params.get("line_items[0][price]"), standardPriceId);
        assert.equal(params.get("discounts[0][coupon]"), releaseCouponId);
        assert.equal(params.get("subscription_data[metadata][taka_offer]"), "intro");
        assert.match(params.get("custom_text[submit][message]"), /初回6か月.*7か月目.*¥500／月/);
        assert.match(params.get("custom_text[submit][message]") ?? "", /返金は原則行いません/);
        assert.equal(params.get("success_url"), "https://taka.example.org/app?billing=success#plan");
        assert.equal(params.get("cancel_url"), "https://taka.example.org/app?billing=cancel#plan");
        assert.equal(params.get("client_reference_id"), capturedBoardId);
        return Response.json({
          id: "cs_worker_1",
          url: "https://checkout.stripe.com/c/pay/cs_worker_1",
        });
      }
      if (req.method === "GET" && url.pathname === "/v1/subscriptions") {
        assert.equal(url.searchParams.get("customer"), "cus_worker_1");
        assert.equal(url.searchParams.get("status"), "all");
        liveSub.metadata.board_id = capturedBoardId;
        return Response.json({ data: [liveSub] });
      }
      if (req.method === "GET" && url.pathname === "/v1/subscriptions/sub_worker_1") {
        liveSub.metadata.board_id = capturedBoardId;
        if (url.searchParams.getAll("expand[]").includes("default_payment_method")) {
          return Response.json({
            ...liveSub,
            default_payment_method: {
              id: "pm_worker_1",
              card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 },
            },
          });
        }
        return Response.json(liveSub);
      }
      if (req.method === "POST" && url.pathname === "/v1/subscriptions/sub_worker_1") {
        const params = new URLSearchParams(bodyText);
        if (params.has("cancel_at_period_end")) {
          liveSub = {
            ...liveSub,
            cancel_at_period_end: params.get("cancel_at_period_end") === "true",
          };
        }
        if (params.get("items[0][price]")) {
          assert.equal(params.get("items[0][id]"), "si_worker_1");
          assert.equal(params.get("proration_behavior"), "create_prorations");
          liveSub = {
            ...liveSub,
            items: {
              data: [{ id: "si_worker_1", price: { id: params.get("items[0][price]") } }],
            },
          };
        }
        return Response.json(liveSub);
      }
      if (req.method === "GET" && url.pathname === "/v1/invoices") {
        assert.equal(url.searchParams.get("customer"), "cus_worker_1");
        return Response.json({
          data: [
            {
              id: "in_worker_1",
              number: "TAKA-WORKER-0001",
              status: "paid",
              created: 1_797_000_000,
              currency: "jpy",
              amount_due: 350,
              amount_paid: 350,
              subtotal: 500,
              total: 350,
              total_discount_amounts: [{ amount: 150 }],
              hosted_invoice_url: "https://invoice.stripe.com/i/acct_w/in_worker_1",
              invoice_pdf: "https://pay.stripe.com/invoice/acct_w/in_worker_1/pdf",
              lines: {
                data: [
                  {
                    description: "1 × TAKA Standard（月額・通常価格）",
                    amount: 500,
                    currency: "jpy",
                    period: { start: 1_797_000_000, end: 1_800_000_000 },
                  },
                ],
              },
            },
          ],
        });
      }
      if (req.method === "POST" && url.pathname === "/v1/billing_portal/sessions") {
        if (redirectNextPortal) {
          redirectNextPortal = false;
          return new Response(null, {
            status: 302,
            headers: { Location: "https://evil.example/steal" },
          });
        }
        const params = new URLSearchParams(bodyText);
        assert.equal(params.get("customer"), "cus_worker_1");
        assert.equal(params.get("configuration"), portalConfigurationId);
        assert.equal(params.get("return_url"), "https://taka.example.org/app?billing=portal#plan");
        assert.equal(params.get("flow_data[type]"), "payment_method_update");
        return Response.json({
          id: "bps_worker_1",
          url: "https://billing.stripe.com/p/session/bps_worker_1",
        });
      }
      assert.fail(`Unexpected Stripe API request: ${req.method} ${req.url}`);
    },
  };

  const { origin, check, db, post, received } = await worker(
    t,
    "open",
    "prd",
    undefined,
    false,
    undefined,
    stripe,
  );
  const email = "billing-worker@example.org";
  await post("email-otp/send-verification-otp", { email, type: "sign-in" });
  const otp = (await received(1))[0].match(/確認コードは (\d{6}) です/)?.[1];
  assert.ok(otp);
  const login = await post("sign-in/email-otp", { email, otp });
  const cookie = login.headers.getSetCookie().map((h) => h.split(";")[0]).join("; ");
  const headers = { cookie, origin, "content-type": "application/json" };
  const versions = await legalVersions(check, cookie);
  await check("/api/legal", 200, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...versions, confirmed: ["terms", "privacy"] }),
  });

  const initialBoard = await (await check("/api/tasks/board", 200, { headers: { cookie } })).json();
  capturedBoardId = initialBoard.boardId;
  const initialPlan = await (await check("/api/account/plan", 200, { headers: { cookie } })).json();
  assert.equal(initialPlan.plan.id, "free");
  assert.equal(initialPlan.billing.mode, "stripe");
  assert.equal(initialPlan.billing.managedByStripe, false);

  const checkout = await check("/api/billing/checkout", 200, {
    method: "POST",
    headers,
    body: JSON.stringify({ planId: "standard", boardId: capturedBoardId, returnTo: "plan" }),
  });
  assert.deepEqual(await checkout.json(), {
    url: "https://checkout.stripe.com/c/pay/cs_worker_1",
  });
  const storedBilling = await db
    .prepare("SELECT stripe_customer_id FROM board_billing WHERE board_id = ?")
    .bind(capturedBoardId)
    .first();
  assert.equal(storedBilling?.stripe_customer_id, "cus_worker_1");

  // 3xx redirects from Stripe must be rejected without following Location.
  const redirectedPortal = await check("/api/billing/portal", 502, {
    method: "POST",
    headers,
    body: JSON.stringify({ boardId: capturedBoardId, returnTo: "plan" }),
  });
  assert.match((await redirectedPortal.json()).error, /契約管理ページ/);

  const nowSec = Math.floor(Date.now() / 1000);
  const webhookBody = JSON.stringify({
    id: "evt_worker_checkout_1",
    type: "checkout.session.completed",
    created: nowSec,
    data: {
      object: {
        mode: "subscription",
        subscription: "sub_worker_1",
        client_reference_id: capturedBoardId,
      },
    },
  });
  const signature = createHmac("sha256", webhookSecret)
    .update(`${nowSec}.${webhookBody}`)
    .digest("hex");
  const webhookRes = await check("/api/billing/webhook", 200, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": `t=${nowSec},v1=${signature}`,
    },
    body: webhookBody,
  });
  assert.deepEqual(await webhookRes.json(), {
    received: true,
    boardId: capturedBoardId,
    planId: "standard",
  });

  const upgradedPlan = await (await check("/api/account/plan", 200, { headers: { cookie } })).json();
  assert.equal(upgradedPlan.plan.id, "standard");
  assert.equal(upgradedPlan.billing.managedByStripe, true);
  assert.equal(upgradedPlan.billing.status, "active");
  assert.equal(upgradedPlan.plan.monthlyPriceYen, 350);
  assert.equal(upgradedPlan.plan.discount.percentOff, 30);
  assert.equal(upgradedPlan.billing.offer, "intro");
  assert.equal(upgradedPlan.billing.introEndsAt, new Date(introEnd * 1000).toISOString());

  // In-app period-end cancel, resume, and Standard -> Pro -> Apex upgrade on real workerd + D1.
  const canceled = await (
    await check("/api/billing/subscription", 200, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ action: "cancel", boardId: capturedBoardId }),
    })
  ).json();
  assert.equal(canceled.billing.cancelAtPeriodEnd, true);

  const resumed = await (
    await check("/api/billing/subscription", 200, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ action: "resume", boardId: capturedBoardId }),
    })
  ).json();
  assert.equal(resumed.billing.cancelAtPeriodEnd, false);

  const switched = await (
    await check("/api/billing/subscription", 200, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        action: "change_plan",
        planId: "pro",
        boardId: capturedBoardId,
      }),
    })
  ).json();
  assert.equal(switched.plan.id, "pro");

  const switchedApex = await (
    await check("/api/billing/subscription", 200, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        action: "change_plan",
        planId: "apex",
        boardId: capturedBoardId,
      }),
    })
  ).json();
  assert.equal(switchedApex.plan.id, "apex");

  // Same-second stale customer.subscription.updated webhook carrying old Standard + cancel_at_period_end=true
  // must re-fetch authoritative liveSub (Apex + cancel_at_period_end=false) from Stripe.
  const staleHookBody = JSON.stringify({
    id: "evt_worker_stale_sub_update",
    type: "customer.subscription.updated",
    created: nowSec,
    data: {
      object: {
        id: "sub_worker_1",
        customer: "cus_worker_1",
        status: "active",
        cancel_at_period_end: true,
        items: { data: [{ id: "si_worker_1", price: { id: standardPriceId } }] },
      },
    },
  });
  const staleHookSig = createHmac("sha256", webhookSecret)
    .update(`${nowSec}.${staleHookBody}`)
    .digest("hex");
  const staleHookRes = await (
    await check("/api/billing/webhook", 200, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${nowSec},v1=${staleHookSig}`,
      },
      body: staleHookBody,
    })
  ).json();
  assert.equal(staleHookRes.planId, "apex");

  // On-demand POST /api/billing/sync reconciles an out-of-band Stripe change (back to Standard + cancelAtPeriodEnd=true).
  liveSub = {
    ...liveSub,
    cancel_at_period_end: true,
    items: { data: [{ id: "si_worker_1", price: { id: standardPriceId } }] },
  };
  const synced = await (
    await check("/api/billing/sync", 200, {
      method: "POST",
      headers,
      body: JSON.stringify({ boardId: capturedBoardId }),
    })
  ).json();
  assert.equal(synced.synced, true);
  assert.equal(synced.changed, true);
  assert.equal(synced.plan.id, "standard");
  assert.equal(synced.billing.cancelAtPeriodEnd, true);

  // Cron POST /api/internal/billing requires Cron secret (401 without), respects the 5-minute
  // cooldown for recently synced rows, and reconciles once past cooldown while logging heartbeat.
  await check("/api/internal/billing", 401, { method: "POST" });
  liveSub = {
    ...liveSub,
    status: "canceled",
    cancel_at_period_end: false,
    current_period_end: nowSec - 60,
  };
  await db
    .prepare("UPDATE board_billing SET current_period_end = ? WHERE board_id = ?")
    .bind(Date.now() - 120_000, capturedBoardId)
    .run();
  const cooledDown = await (
    await check("/api/internal/billing", 200, {
      method: "POST",
      headers: { authorization: "Bearer " + "c".repeat(32) },
    })
  ).json();
  assert.deepEqual(cooledDown, { checked: 0, updated: 0, failed: 0, remaining: 0 });
  await db
    .prepare("UPDATE board_billing SET updated_at = ? WHERE board_id = ?")
    .bind(Date.now() - 10 * 60_000, capturedBoardId)
    .run();
  const reconciled = await (
    await check("/api/internal/billing", 200, {
      method: "POST",
      headers: { authorization: "Bearer " + "c".repeat(32) },
    })
  ).json();
  assert.deepEqual(reconciled, { checked: 1, updated: 1, failed: 0, remaining: 0 });
  const afterCronPlan = await (await check("/api/account/plan", 200, { headers: { cookie } })).json();
  assert.equal(afterCronPlan.plan.id, "free");
  assert.equal(afterCronPlan.billing.status, "canceled");
  const beat = await db
    .prepare("SELECT job, processed, failures FROM heartbeat WHERE job = 'billing'")
    .first();
  assert.deepEqual(beat, { job: "billing", processed: 1, failures: 0 });

  const invoicePayload = await (
    await check("/api/billing/invoices", 200, { headers: { cookie } })
  ).json();
  assert.equal(invoicePayload.mode, "stripe");
  assert.deepEqual(invoicePayload.paymentMethod, {
    brand: "visa",
    last4: "4242",
    expMonth: 12,
    expYear: 2030,
  });
  assert.equal(invoicePayload.invoices.length, 1);
  assert.equal(invoicePayload.invoices[0].number, "TAKA-WORKER-0001");
  assert.equal(invoicePayload.invoices[0].subtotal, 500);
  assert.equal(invoicePayload.invoices[0].discountAmount, 150);
  assert.equal(invoicePayload.invoices[0].total, 350);

  const portal = await check("/api/billing/portal", 200, {
    method: "POST",
    headers,
    body: JSON.stringify({
      boardId: capturedBoardId,
      returnTo: "plan",
      flow: "payment_method_update",
    }),
  });
  assert.deepEqual(await portal.json(), {
    url: "https://billing.stripe.com/p/session/bps_worker_1",
  });
  assert.ok(stripeCalls.some((c) => c.method === "POST" && c.path === "/v1/subscriptions/sub_worker_1"));
  assert.ok(stripeCalls.some((c) => c.method === "GET" && c.path === "/v1/subscriptions"));
  assert.ok(stripeCalls.some((c) => c.method === "GET" && c.path === "/v1/invoices"));
});

test("workerd 上の connectLiveGatewaySocket は 101 確立後に timeoutMs を超えても切断されず、未確立ハング時は中断する", async (t) => {
  const bundled = await esbuild({
    entryPoints: ["src/server/live/gateway.ts"],
    bundle: true,
    format: "esm",
    write: false,
    platform: "neutral",
    mainFields: ["module", "main"],
  });
  const gatewayCode = bundled.outputFiles[0].text;
  const upstreamScript = `
    export default {
      async fetch(request) {
        if (request.headers.get("upgrade") !== "websocket") return new Response("upgrade required", { status: 426 });
        if (request.headers.get("x-test-mode") === "hang") {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 300);
            request.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              resolve();
            }, { once: true });
          });
          if (request.signal?.aborted) return new Response("aborted", { status: 499 });
        }
        const pair = new WebSocketPair();
        pair[1].accept();
        pair[1].addEventListener("message", (event) => {
          pair[1].send("echo:" + String(event.data));
        });
        return new Response(null, { status: 101, webSocket: pair[0] });
      },
    };
  `;
  const clientScript = `
    import { connectLiveGatewaySocket, LiveConnectTimeoutError } from "./gateway.mjs";
    const cfg = {
      stage: "dev",
      accountId: "${"a".repeat(32)}",
      gatewayId: "taka-intake-dev",
      gatewayToken: "test-aig-${"0".repeat(12)}",
      geminiApiKey: "test-key-${"0".repeat(12)}",
      model: "gemini-live-1",
    };
    export default {
      async fetch(request, env) {
        const mode = new URL(request.url).searchParams.get("mode");
        if (mode === "timeout") {
          try {
            await connectLiveGatewaySocket(
              cfg,
              (input, init) => env.UPSTREAM.fetch(input, {
                ...init,
                headers: { ...(init?.headers ?? {}), "x-test-mode": "hang" },
              }),
              60,
            );
            return Response.json({ timedOut: false });
          } catch (error) {
            return Response.json({
              timedOut: error instanceof LiveConnectTimeoutError,
              name: error instanceof Error ? error.name : String(error),
            });
          }
        }
        const ws = await connectLiveGatewaySocket(
          cfg,
          (input, init) => env.UPSTREAM.fetch(input, init),
          80,
        );
        const events = [];
        ws.addEventListener("message", (event) => events.push("msg:" + String(event.data)));
        ws.addEventListener("close", (event) => events.push("close:" + String(event.code)));
        ws.addEventListener("error", () => events.push("error"));
        ws.send("before");
        await new Promise((resolve) => setTimeout(resolve, 220));
        try {
          ws.send("after");
        } catch (error) {
          events.push("sendErr:" + (error instanceof Error ? error.message : String(error)));
        }
        await new Promise((resolve) => setTimeout(resolve, 60));
        try {
          ws.close(1000, "done");
        } catch {
          /* ignore */
        }
        return Response.json({ events });
      },
    };
  `;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: "live-client",
          compatibilityDate: config.compatibility_date,
          compatibilityFlags: config.compatibility_flags,
          modules: [
            { type: "ESModule", path: "client.mjs", contents: clientScript },
            { type: "ESModule", path: "gateway.mjs", contents: gatewayCode },
          ],
          serviceBindings: { UPSTREAM: "live-upstream" },
        },
        {
          name: "live-upstream",
          compatibilityDate: config.compatibility_date,
          compatibilityFlags: config.compatibility_flags,
          modules: [{ type: "ESModule", path: "upstream.mjs", contents: upstreamScript }],
        },
      ],
    }),
  );
  t.after(() => mf.dispose());

  const stayOpen = await (await mf.dispatchFetch("https://live.example.test/?mode=stay-open")).json();
  assert.deepEqual(stayOpen, { events: ["msg:echo:before", "msg:echo:after"] });

  const timedOut = await (await mf.dispatchFetch("https://live.example.test/?mode=timeout")).json();
  assert.deepEqual(timedOut, { timedOut: true, name: "LiveConnectTimeoutError" });
});

