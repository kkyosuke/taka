import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { health } from "../../src/server/health.ts";
import { deliverPending, type Mail } from "../../src/server/notifications/delivery.ts";
import { setChannelPreference } from "../../src/server/notifications/preferences.ts";
import { manageSchedule, saveSchedule } from "../../src/server/schedules/service.ts";
import { completeOwnTask, recordEvent } from "../../src/server/tasks/service.ts";

const owner = { boardId: "b", userId: "u" };
const agent = { boardId: "b", agentId: "a" };
const slot = Date.parse("2025-02-03T23:00:00+09:00");
const due = slot + 3_600_000;
const daily = {
  title: "非公開の定期タスク",
  brief: { goal: "非公開の確認", work: "作業", done: "報告" },
  time_zone: "Asia/Tokyo",
  rule: { frequency: "daily" as const, hour: 23, minute: 0 },
};

async function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,emailVerified INTEGER);
    INSERT INTO user VALUES ('u','owner@example.test',1),('v','other@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b','u',0),('c','v',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','AI',0);
    INSERT INTO legal_acceptance SELECT 'u',kind,max(version),1 FROM legal_document GROUP BY kind;
  `);
  const db = localDatabase(sqlite);
  const plan = await saveSchedule(db, agent, daily, new Date(slot));
  const id = String(sqlite.prepare("SELECT id FROM task WHERE scheduled_at=?").get(slot)!.id);
  const messages: Mail[] = [];
  const deliver = (now: number, fail = false) => deliverPending(db, {
    authSchema: "local",
    origin: "https://taka.example",
    now: () => now,
    send: async mail => {
      messages.push(mail);
      if (fail) throw Error("temporary");
    },
  });
  const enable = (at: number, enabled = true, actor = owner) => setChannelPreference(
    db, actor, { channel: "email", topic: "schedule_overdue", enabled }, at,
  );
  return { db, sqlite, plan, id, messages, deliver, enable };
}

test("未着手メールは初期オフで、通知時刻の後にオンにしても過去の回には送らない", async t => {
  const { deliver, enable, sqlite, messages } = await fixture(t);
  await enable(slot, true, { boardId: "c", userId: "v" });
  await deliver(due);
  await enable(due + 1);
  await deliver(due + 60_000);
  assert.deepEqual(messages, []);
  assert.equal(sqlite.prepare("SELECT * FROM schedule_email").get(), undefined);
});

test("メール全体の停止中の未着手メールは、個別設定がオンでも再開後に予約しない", async t => {
  const { db, deliver, enable, sqlite, messages } = await fixture(t);
  await enable(slot);
  await setChannelPreference(db, owner, { channel: "email", enabled: false }, slot);
  await deliver(due);
  await setChannelPreference(db, owner, { channel: "email", enabled: true }, due + 1);
  await deliver(due + 60_000);
  assert.equal(sqlite.prepare("SELECT * FROM schedule_email").get(), undefined);
  assert.deepEqual(messages, []);
});

test("端末登録がなくても、23時の回は翌0時から所有者に1通。重複Cronでも本文と件名にタスク名を含めない", async t => {
  const { db, id, deliver, enable, messages, sqlite } = await fixture(t);
  await setChannelPreference(db, owner, { channel: "push", topic: "schedule_overdue", enabled: false }, slot);
  await enable(due);
  assert.equal((await deliver(due - 1)).sent, 0);
  await Promise.all([deliver(due), deliver(due)]);
  await deliver(due + 60_000);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, "owner@example.test");
  assert.match(messages[0].subject, /1時間/);
  assert.ok(messages[0].text.includes("https://taka.example/app#tasks/" + id));
  assert.ok(messages[0].text.includes("https://taka.example/app#notifications"));
  assert.doesNotMatch(JSON.stringify(messages), /非公開/);
  assert.equal(sqlite.prepare("SELECT status FROM schedule_email").get()!.status, "sent");
  await deliver(due + 86_400_000);
  assert.equal(sqlite.prepare("SELECT * FROM schedule_email").get(), undefined);
});

test("未着手メールは1分後に同じ配信IDで再試行し、滞留集計は次回配信時刻から5分後", async t => {
  const { db, deliver, enable, messages } = await fixture(t);
  await enable(slot);
  assert.equal((await deliver(due, true)).retry, 1);
  assert.equal((await health(db, new Date(due + 359_999))).mail, 0);
  assert.equal((await health(db, new Date(due + 360_000))).mail, 1);
  assert.equal((await deliver(due + 59_999)).sent, 0);
  assert.equal((await deliver(due + 60_000)).sent, 1);
  assert.equal(messages[0].id, messages[1].id);
  assert.equal((await health(db, new Date(due + 360_000))).mail, 0);
});

test("再試行前にメールの許可、認証・同意、タスクの現在状態を確認する", async t => {
  for (const state of ["off", "reenable", "mail_off", "mail_reenable", "unverified", "consent", "withdrawn", "claim", "pause", "cancel"]) {
    const { db, id, sqlite, plan, deliver, enable, messages } = await fixture(t);
    await enable(slot);
    assert.equal((await deliver(due, true)).retry, 1);
    if (state === "off" || state === "reenable") await enable(due + 1, false);
    if (state === "reenable") await enable(due + 2);
    if (state === "mail_off" || state === "mail_reenable")
      await setChannelPreference(db, owner, { channel: "email", enabled: false }, due + 1);
    if (state === "mail_reenable")
      await setChannelPreference(db, owner, { channel: "email", enabled: true }, due + 2);
    if (state === "unverified") sqlite.exec("UPDATE user SET emailVerified=0");
    if (state === "consent") sqlite.exec("INSERT INTO legal_document SELECT 'terms',max(version)+1,'2026-12-20','変更','変更' FROM legal_document WHERE kind='terms'");
    if (state === "withdrawn") sqlite.exec("INSERT INTO user_restriction(user_id,kind,since) VALUES('u','withdrawn',1)");
    if (state === "claim") await recordEvent(db, agent, id, "claim", { assignedOnly: false });
    if (state === "pause") await saveSchedule(db, agent, { schedule_id: plan.id, version: plan.version, enabled: false }, new Date(due));
    if (state === "cancel") sqlite.prepare("UPDATE task SET cancelled_at=? WHERE id=?").run(due, id);
    assert.equal((await deliver(due + 60_000)).skipped, 1, state);
    assert.equal(messages.length, 1, state);
  }
});

test("未着手メールは6回の送信失敗で打ち切り、同じ回を再度予約しない", async t => {
  const { deliver, enable, messages } = await fixture(t);
  await enable(slot);
  for (const minutes of [0, 1, 3, 7, 15]) {
    assert.equal((await deliver(due + minutes * 60_000, true)).retry, 1);
  }
  assert.equal((await deliver(due + 31 * 60_000, true)).failed, 1);
  await deliver(due + 64 * 60_000);
  assert.equal(messages.length, 6);
  assert.equal(new Set(messages.map(mail => mail.id)).size, 1);
});

test("既存メールと未着手メールは古い順に合わせて5件ずつ配信し、24時間を過ぎた回は送らない", async t => {
  const { db, deliver, enable, messages, sqlite } = await fixture(t);
  for (let i = 1; i < 5; i++)
    await saveSchedule(db, agent, { ...daily, title: "回" + i }, new Date(slot));
  sqlite.prepare("INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,published_at) VALUES ('news','u','news','公開','告知',0,0,?)").run(due - 1);
  await enable(slot);
  assert.equal((await deliver(due)).sent, 5);
  assert.match(messages[0].subject, /お知らせ/);
  assert.match(messages[1].subject, /お知らせ/);
  assert.equal((await deliver(due + 60_000)).sent, 2);
  const expired = await fixture(t);
  await expired.enable(slot);
  assert.equal((await expired.deliver(due + 86_400_000)).sent, 0);
});

test("自分担当の定期タスクが1時間未完了なら所有者向け文言でメールを送り、完了後は再送しない", async t => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,emailVerified INTEGER);
    INSERT INTO user VALUES ('u','owner@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b','u',0);
    INSERT INTO legal_acceptance SELECT 'u',kind,max(version),1 FROM legal_document GROUP BY kind;
  `);
  const db = localDatabase(sqlite);
  await manageSchedule(db, owner, { ...daily, assignee: "owner" }, new Date(slot));
  const id = String(sqlite.prepare("SELECT id FROM task WHERE scheduled_at=?").get(slot)!.id);
  await setChannelPreference(db, owner, { channel: "email", topic: "schedule_overdue", enabled: true }, slot);
  const messages: Mail[] = [];
  const deliver = (now: number, fail = false) => deliverPending(db, {
    authSchema: "local",
    origin: "https://taka.example",
    now: () => now,
    send: async mail => {
      messages.push(mail);
      if (fail) throw Error("temporary");
    },
  });
  assert.equal((await deliver(due)).sent, 1);
  assert.equal(messages.length, 1);
  assert.match(messages[0].subject, /自分担当の定期タスクが未完了/);
  assert.ok(messages[0].text.includes("https://taka.example/app#tasks/" + id));
  assert.doesNotMatch(JSON.stringify(messages), /非公開/);

  // Once owner completes a retrying overdue reminder, retry is skipped.
  const sqlite2 = new DatabaseSync(":memory:");
  t.after(() => sqlite2.close());
  sqlite2.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,emailVerified INTEGER);
    INSERT INTO user VALUES ('u','owner@example.test',1);
  `);
  migrateDomain(sqlite2);
  sqlite2.exec(`
    INSERT INTO board VALUES ('b','u',0);
    INSERT INTO legal_acceptance SELECT 'u',kind,max(version),1 FROM legal_document GROUP BY kind;
  `);
  const db2 = localDatabase(sqlite2);
  await manageSchedule(db2, owner, { ...daily, assignee: "owner" }, new Date(slot));
  const id2 = String(sqlite2.prepare("SELECT id FROM task WHERE scheduled_at=?").get(slot)!.id);
  await setChannelPreference(db2, owner, { channel: "email", topic: "schedule_overdue", enabled: true }, slot);
  const messages2: Mail[] = [];
  const deliver2 = (now: number, fail = false) => deliverPending(db2, {
    authSchema: "local",
    origin: "https://taka.example",
    now: () => now,
    send: async mail => {
      messages2.push(mail);
      if (fail) throw Error("temporary");
    },
  });
  assert.equal((await deliver2(due, true)).retry, 1);
  await completeOwnTask(db2, owner, id2, { assignmentVersion: 0 }, new Date(due + 1000));
  assert.equal((await deliver2(due + 60_000)).skipped, 1);
  assert.equal(messages2.length, 1);
});
