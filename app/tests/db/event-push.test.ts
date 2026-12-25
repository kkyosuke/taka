import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { health } from "../../src/server/health.ts";
import { claimEventPush, pendingEventPush, takeEventNotice } from "../../src/server/notifications/event-push.ts";
import { setChannelPreference } from "../../src/server/notifications/preferences.ts";
import { deliverPush } from "../../src/server/notifications/push.ts";
import { saveSchedule } from "../../src/server/schedules/service.ts";
import { recordEvent, writeTask } from "../../src/server/tasks/service.ts";

const owner = { boardId: "b", userId: "u" };
const other = { boardId: "c", userId: "v" };
const agent = { boardId: "b", agentId: "a" };
const endpoint = "https://fcm.googleapis.com/wp/first-device";
const second = "https://web.push.apple.com/second-device";
const secret = JSON.stringify(
  generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }),
);

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT);
    INSERT INTO user VALUES ('u','u@example.test'), ('v','v@example.test');
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b','u',0), ('c','v',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','AI',0);
    INSERT INTO legal_acceptance SELECT 'u',kind,max(version),123 FROM legal_document GROUP BY kind;
  `);
  const device = sqlite.prepare("INSERT INTO push_subscription(endpoint,user_id,registered_at) VALUES (?,?,?)");
  device.run(endpoint, "u", 1);
  const db = localDatabase(sqlite);
  const set = (topic: string, enabled = true, now = 1, channel = "push") =>
    setChannelPreference(db, owner, { channel, topic, enabled }, now);
  const news = (id: string, publishedAt: number | null) =>
    sqlite.prepare(`INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,published_at)
      VALUES (?,'u','news','非公開タイトル','非公開本文',0,0,?)`).run(id, publishedAt);
  const calls: Request[] = [];
  const flush = (now: number, status = 201) =>
    deliverPush(db, secret, "https://example.org", async (url, init) => {
      calls.push(new Request(url, init));
      return new Response(null, { status });
    }, now);
  const take = (now: number, url = endpoint) => takeEventNotice(db, owner, { endpoint: url }, now);
  return { sqlite, db, device, set, news, flush, take, calls };
}

test("定期の開始と完了はメールと独立し、選んだ本人の登録済み端末に各1件だけ通知する", async t => {
  const { db, sqlite, device, set, flush, take, calls } = fixture(t);
  device.run(second, "u", 1);
  device.run("https://web.push.apple.com/other-account", "v", 1);
  await set("completion", false, 1, "email");
  const before = await writeTask(db, agent, { title: "設定前" });
  await recordEvent(db, agent, before.id, "claim", { assignedOnly: false });
  await recordEvent(db, agent, before.id, "complete", { version: 1, message: "完了" });
  await set("schedule_start");
  await set("completion");
  const single = await writeTask(db, agent, { title: "単発" });
  await recordEvent(db, agent, single.id, "claim", { assignedOnly: false });
  assert.equal((await pendingEventPush(db, Date.now())).length, 0);
  await saveSchedule(db, agent, {
    title: "定期", brief: { goal: "運用", work: "状況を確認", done: "報告する" },
    time_zone: "Asia/Tokyo", rule: { frequency: "hourly", minute: 0 },
  }, new Date("2025-01-01T00:00:00+09:00"));
  const id = String(sqlite.prepare("SELECT id FROM task WHERE schedule_id IS NOT NULL ORDER BY scheduled_at").get()!.id);
  await recordEvent(db, agent, id, "claim", { assignedOnly: false });
  await recordEvent(db, agent, id, "complete", { version: 1, message: "非公開の報告" });
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM notification_delivery").get()!.n, 0);
  const now = Date.now();
  // Force simultaneous events and reverse the lexical ID order.
  sqlite.prepare("UPDATE event_push SET id=topic||id, due_at=?, next_at=?").run(now, now);
  assert.deepEqual((await pendingEventPush(db, now)).map(({ job }) => job.topic),
    ["schedule_start", "schedule_start", "completion", "completion"]);
  device.run("https://web.push.apple.com/later-device", "u", now + 1);
  await Promise.all([flush(now), flush(now)]);
  assert.deepEqual(calls.map(r => r.url).sort(), [endpoint, endpoint, second, second]);
  for (const request of calls) assert.equal(request.body, null);
  await assert.rejects(takeEventNotice(db, agent, { endpoint }, now), { status: 403 });
  assert.equal(await takeEventNotice(db, other, { endpoint }, now), null);
  assert.equal(await takeEventNotice(db, { ...owner, boardId: "c" }, { endpoint }, now), null);
  const results = [await take(now), await take(now)];
  assert.deepEqual(results.map(r => r?.topic), ["schedule_start", "completion"]);
  assert.deepEqual(results.map(r => r?.taskId), [id, id]);
  assert.equal(await take(now), null);
  assert.equal(await take(now + 900_001, second), null);
  const concurrent = await Promise.all([take(now, second), take(now, second)]);
  assert.deepEqual(concurrent.map(r => r?.topic).sort(), ["completion", "schedule_start"]);
});

test("予約時と再送時に設定を照合し、オフの間や再度オンにする前の完了を後から送らない", async t => {
  const { db, set, flush, calls, take } = fixture(t);
  await set("completion");
  const task = await writeTask(db, agent, { title: "検証用" });
  await recordEvent(db, agent, task.id, "claim", { assignedOnly: false });
  await recordEvent(db, agent, task.id, "complete", { version: 1, message: "完了" });
  const now = Date.now();
  assert.equal((await flush(now, 503)).retry, 1);
  assert.equal(await take(now), null);
  await set("completion", false, now + 1);
  await set("completion", true, now + 2);
  await flush(now + 60_000);
  assert.equal(calls.length, 1);
  assert.equal(await take(now + 60_000), null);
});

test("公開予約を変更・取り消しでき、公開終了で詳細を隠し、再公開しても二重送信しない", async t => {
  const { sqlite, set, news, flush, take, calls } = fixture(t);
  news("old", 10);
  await set("announcement", true, 20);
  await set("announcement", false, 20, "email");
  news("draft", null);
  news("cancel", 100);
  sqlite.exec("UPDATE announcement SET published_at=NULL WHERE id='cancel'");
  sqlite.exec("UPDATE announcement SET published_at=100 WHERE id='draft'");
  sqlite.exec("UPDATE announcement SET published_at=200 WHERE id='draft'");
  assert.equal((await flush(199)).sent, 0);
  assert.equal((await flush(200)).sent, 1);
  assert.deepEqual(await take(201), { topic: "announcement", taskId: null });
  assert.equal(await take(202), null);
  news("end", 300);
  await flush(300);
  sqlite.exec("UPDATE announcement SET published_at=NULL,ended_at=301");
  assert.equal(await take(302), null);
  sqlite.exec("UPDATE announcement SET published_at=400,ended_at=NULL WHERE id='end'");
  await flush(400);
  assert.equal(calls.length, 2);
});

test("送信枠の取得後も直前の解除、利用停止、同意の失効、公開終了、期限を確認する", async t => {
  for (const change of ["unsubscribe", "suspend", "consent", "unpublish", "off", "expired"]) {
    const { db, sqlite, set, news } = fixture(t);
    await set("announcement");
    news("notice", 100);
    const [job] = await pendingEventPush(db, 100);
    if (change === "unsubscribe") sqlite.exec("DELETE FROM push_subscription");
    if (change === "suspend") sqlite.exec("INSERT INTO user_restriction(user_id,kind,since) VALUES ('u','suspended',1)");
    if (change === "consent") sqlite.exec("INSERT INTO legal_document SELECT 'terms',max(version)+1,'2026-01-01','改定','変更' FROM legal_document WHERE kind='terms'");
    if (change === "unpublish") sqlite.exec("UPDATE announcement SET published_at=NULL");
    if (change === "off") await set("announcement", false, 101);
    const now = change === "expired" ? 100 + 86_400_000 : 101;
    assert.equal(await claimEventPush(db, job, now), undefined, change);
    assert.equal((await pendingEventPush(db, now)).length, 0, change);
  }
});

test("1回5件の上限を守り、失効した端末の配信予約を取り消す", async t => {
  const { sqlite, db, set, news, flush, calls } = fixture(t);
  await set("announcement");
  for (let i = 1; i <= 6; i++) news(String(i), i);
  assert.equal((await health(db, new Date(300_000))).push, 0);
  assert.equal((await health(db, new Date(300_001))).push, 1);
  assert.equal((await flush(6)).sent, 5);
  assert.equal((await health(db, new Date(300_006))).push, 1);
  await flush(7, 410);
  assert.equal(calls.length, 6);
  assert.equal(sqlite.prepare("SELECT * FROM event_push").get(), undefined);
});
