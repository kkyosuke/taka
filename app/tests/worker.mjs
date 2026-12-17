import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

test("本番 Worker で D1・OTP・セッション・Cron 認証が動く", async (t) => {
  const config = JSON.parse(readFileSync("wrangler.json", "utf8"));
  const origin = "https://taka.example.org";
  const email = "user@example.org";
  const from = "test@example.org";
  const dir = mkdtempSync(join(tmpdir(), "taka-mail-"));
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
  const mf = new Miniflare({
    ...convertV4MiniflareOptions({
      email: {
        send_email: config.send_email.map((entry) => ({
          ...entry,
          allowed_sender_addresses: [from],
        })),
      },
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
        TAKA_EMAIL_FROM: from,
      },
      outboundService: async () => {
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
  const [codeMail] = await received(1);
  const otp = codeMail.match(/確認コードは (\d{6}) です/)?.[1];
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
  await db
    .prepare(
      "INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,published_at) SELECT 'news',id,'news','更新','お知らせ本文',0,0,1 FROM user",
    )
    .run();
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
        text.includes(origin + "/#notifications"),
    ),
  );
});
