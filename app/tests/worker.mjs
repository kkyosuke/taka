import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions, Response } from "miniflare";

test("本番 Worker で D1・OTP・セッション・Cron 認証が動く", async (t) => {
  const config = JSON.parse(readFileSync("wrangler.json", "utf8"));
  const origin = "https://taka.example.org";
  const email = "user@example.org";
  let otp;
  const secret = "c".repeat(32);
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: ".open-next/upload/worker.js",
      cf: false,
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
      d1Databases: ["DB"],
      bindings: {
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: crypto.randomUUID(),
        TAKA_CRON_SECRET: secret,
        RESEND_API_KEY: "fake",
        TAKA_EMAIL_FROM: "test@example.org",
      },
      outboundService: async (req) => {
        assert.equal(req.url, "https://api.resend.com/emails");
        const mail = await req.json();
        assert.deepEqual(mail.to, [email]);
        otp = mail.text.match(/\d{6}/)[0];
        return Response.json({ id: "test" });
      },
    }),
  );
  t.after(() => mf.dispose());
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
    const res = await mf.dispatchFetch(origin + path, options);
    assert.equal(res.status, status, path);
    return res;
  }
  await check("/", 200);
  await check("/login", 200);
  await check("/api/tasks", 401);
  await check("/mcp", 401, { method: "POST" });
  const post = (path, data) =>
    check("/api/auth/" + path, 200, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "cf-connecting-ip": "192.0.2.1",
      },
      body: JSON.stringify(data),
    });
  await post("email-otp/send-verification-otp", { email, type: "sign-in" });
  assert.ok(otp);
  const session = await post("sign-in/email-otp", { email, otp });
  const cookie = session.headers
    .getSetCookie()
    .map((h) => h.split(";")[0])
    .join("; ");
  const create = {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({
      title: "Worker からの依頼",
      requestId: crypto.randomUUID(),
    }),
  };
  await check("/api/tasks/requests", 201, create);
  await check("/api/tasks/requests", 201, create);
  const board = await check("/api/tasks/board", 200, { headers: { cookie } });
  assert.match(await board.text(), /Worker からの依頼/);
  assert.equal(
    await db.prepare("SELECT count(*) AS n FROM task").first("n"),
    1,
  );
  await check("/admin", 403, { headers: { cookie } });
  await check("/api/internal/schedules", 200, {
    method: "POST",
    headers: {
      authorization: "Bearer " + secret,
      "content-type": "application/json",
    },
    body: JSON.stringify({ date: "2026-01-01" }),
  });
  await check("/api/internal/notifications", 401, { method: "POST" });
  await check("/api/internal/notifications", 200, {
    method: "POST",
    headers: { authorization: "Bearer " + secret },
  });
});
