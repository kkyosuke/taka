import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { Miniflare, convertV4MiniflareOptions, Response } from "miniflare";
import worker from "../src/index.ts";

const secret = "s".repeat(32);
const env = { TAKA_ORIGIN: "https://taka.example", TAKA_CRON_SECRET: secret };
test("Cloudflare の scheduled イベントから JST の対象日を認証付きで送信する", async (t) => {
  const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
  assert.deepEqual(config.triggers.crons, ["0 15 * * *", "* * * * *", "*/5 * * * *", "17 * * * *"]);
  const requests: unknown[] = [];
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      compatibilityDate: config.compatibility_date,
      modules: true,
      bindings: env,
      script: stripTypeScriptTypes(readFileSync(config.main, "utf8")),
      outboundService: async (request) => {
        const payload = await request.json();
        requests.push([
          request.method,
          request.url,
          request.headers.get("authorization"),
          payload,
        ]);
        return Response.json({ date: "2026-01-01", written: 24 });
      },
    }),
  );
  t.after(() => mf.dispose());
  const service = await mf.getWorker();
  const result = await service.scheduled({
    scheduledTime: new Date("2025-12-31T15:00Z"),
    cron: config.triggers.crons[0],
  });
  assert.equal(result.outcome, "ok");
  assert.deepEqual(requests, [
    [
      "POST",
      "https://taka.example/api/internal/schedules",
      "Bearer " + secret,
      { date: "2026-01-01" },
    ],
  ]);
});
test("不正な接続先・短い秘密鍵・失敗応答を成功扱いしない", async (t) => {
  const event = {
    cron: "0 15 * * *",
    scheduledTime: Date.parse("2025-12-31T15:00Z"),
  };
  const send = async (bindings = env) =>
    worker.scheduled(event as Parameters<typeof worker.scheduled>[0], bindings);
  await assert.rejects(
    send({ ...env, TAKA_ORIGIN: "http://taka.example" }),
    /configuration/,
  );
  await assert.rejects(
    send({ ...env, TAKA_CRON_SECRET: "short" }),
    /configuration/,
  );
  t.mock.method(
    globalThis,
    "fetch",
    async () => new globalThis.Response("bad", { status: 503 }),
  );
  await assert.rejects(send(), /503/);
});

test("リダイレクトに認証情報を転送せず、対象日が違う応答を拒否する", async (t) => {
  const event = {
    cron: "0 15 * * *",
    scheduledTime: Date.parse("2025-12-31T15:00Z"),
  } as Parameters<typeof worker.scheduled>[0];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    assert.equal(init.redirect, "manual");
    return globalThis.Response.json({ date: "2025-12-31", written: 24 });
  });
  await assert.rejects(worker.scheduled(event, env), /Unexpected/);
});

test("毎分の起動は通知だけを処理し、配信失敗と不正な応答を検知する", async (t) => {
  const event = {
    cron: "* * * * *",
    scheduledTime: Date.parse("2025-12-31T15:00Z"),
  } as Parameters<typeof worker.scheduled>[0];
  const counts = { sent: 1, skipped: 0, retry: 0, failed: 0 };
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.href, "https://taka.example/api/internal/notifications");
    assert.equal(init.redirect, "manual");
    assert.equal(
      new Headers(init.headers).get("Authorization"),
      "Bearer " + secret,
    );
    return globalThis.Response.json(counts);
  });
  await assert.rejects(
    worker.scheduled({ ...event, cron: "0 0 * * *" }, env),
    /Unknown cron/,
  );
  await assert.doesNotReject(worker.scheduled(event, env));
  counts.retry = 1;
  await assert.rejects(worker.scheduled(event, env), /retry/);
  counts.retry = 0;
  counts.failed = 1;
  await assert.rejects(worker.scheduled(event, env), /failed/);
  counts.failed = -1;
  await assert.rejects(worker.scheduled(event, env), /Unexpected/);
});

test("本番の Cron は公開ネットワークを経由せず Web binding を使う", async () => {
  let sent = false;
  const WEB = {
    async fetch(url: URL | string | Request) {
      assert.equal(
        String(url),
        env.TAKA_ORIGIN + "/api/internal/notifications",
      );
      sent = true;
      return globalThis.Response.json({
        sent: 0,
        skipped: 0,
        retry: 0,
        failed: 0,
      });
    },
  };
  await worker.scheduled(
    { cron: "* * * * *", scheduledTime: 0 } as Parameters<
      typeof worker.scheduled
    >[0],
    { ...env, WEB },
  );
  assert.ok(sent);
});

test("添付の移行と削除は専用の起動で認証し、不正な件数や部分失敗を検知する", async () => {
  const event = { cron: "*/5 * * * *", scheduledTime: 0 } as Parameters<typeof worker.scheduled>[0];
  const counts = { migrated: 2, removed: 1, failed: 0, remaining: 6 };
  const run = () =>
    worker.scheduled(event, {
      ...env,
      WEB: {
        async fetch(url, init) {
          assert.equal(String(url), env.TAKA_ORIGIN + "/api/internal/attachments");
          assert.equal(init?.method, "POST");
          assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + secret);
          assert.equal(init?.body, undefined);
          return globalThis.Response.json(counts);
        },
      },
    });
  await run();
  counts.failed = 1;
  await assert.rejects(run(), /maintenance failed/);
  counts.failed = -1;
  await assert.rejects(run(), /Unexpected/);
});

test("課金の定期突き合わせは毎時専用の起動で認証し、不正な件数や部分失敗を検知する", async () => {
  const event = { cron: "17 * * * *", scheduledTime: 0 } as Parameters<typeof worker.scheduled>[0];
  const counts = { checked: 3, updated: 1, failed: 0, remaining: 0 };
  const run = () =>
    worker.scheduled(event, {
      ...env,
      WEB: {
        async fetch(url, init) {
          assert.equal(String(url), env.TAKA_ORIGIN + "/api/internal/billing");
          assert.equal(init?.method, "POST");
          assert.equal(init?.redirect, "manual");
          assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + secret);
          assert.equal(init?.body, undefined);
          return globalThis.Response.json(counts);
        },
      },
    });
  await run();
  counts.failed = 1;
  await assert.rejects(run(), /reconcile failed/);
  counts.failed = -1;
  await assert.rejects(run(), /Unexpected/);
});

test("定期生成は部分失敗を飛ばして後続ページを処理した後、失敗件数を返す", async () => {
  const event = { cron: "0 15 * * *", scheduledTime: Date.parse("2025-12-31T15:00Z") } as Parameters<typeof worker.scheduled>[0];
  const date = "2026-01-01";
  const seen: unknown[] = [];
  await assert.rejects(worker.scheduled(event, {
    ...env,
    WEB: {
      async fetch(_url, init) {
        const body = JSON.parse(init!.body as string);
        seen.push(body);
        return body.cursor === undefined
          ? globalThis.Response.json({ date, written: 2, failed: 1, nextCursor: "cursor-a" }, { status: 503 })
          : globalThis.Response.json({ date, written: 3 });
      },
    },
  }), /^Error: Schedule generation failed for 1 schedule\(s\)$/);
  assert.deepEqual(seen, [{ date }, { date, cursor: "cursor-a" }]);
});

test("定期生成は不正・逆行する進捗を拒否し、1回の起動を32ページに制限する", async () => {
  const event = { cron: "0 15 * * *", scheduledTime: Date.parse("2025-12-31T15:00Z") } as Parameters<typeof worker.scheduled>[0];
  const date = "2026-01-01";
  for (const mode of ["repeated", "bounded", "invalid"] as const) {
    let pages = 0;
    const run = worker.scheduled(event, {
      ...env,
      WEB: {
        async fetch() {
          pages++;
          return globalThis.Response.json({
            date, written: 1, failed: 0,
            nextCursor: mode === "invalid" ? "/" : mode === "repeated" ? "same" : "cursor-" + String(pages).padStart(2, "0"),
          }, { status: 503 });
        },
      },
    });
    await assert.rejects(run, mode === "bounded" ? /page limit/ : /Unexpected/);
    assert.equal(pages, mode === "bounded" ? 32 : mode === "repeated" ? 2 : 1);
  }
});
