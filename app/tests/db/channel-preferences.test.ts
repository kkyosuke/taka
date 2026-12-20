import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { board } from "../../src/server/db/schema/board.ts";
import {
  channelEnabled,
  channelPreferences,
  preferences,
  setChannelPreference,
  setPreference,
} from "../../src/server/notifications/preferences.ts";

const owner = { boardId: "b", userId: "u" };
const other = { boardId: "c", userId: "v" };
const agent = { boardId: "b", agentId: "a" };
const initial = {
  email: { question: true, completion: true, schedule_start: false, schedule_overdue: false, announcement: true },
  push: { question: true, completion: false, schedule_start: false, schedule_overdue: true, announcement: false },
};

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT);
    INSERT INTO user VALUES ('u','owner@example.test'), ('v','other@example.test');
  `);
  migrateDomain(sqlite);
  sqlite.exec("INSERT INTO board VALUES ('b','u',0), ('c','v',0)");
  return { sqlite, db: localDatabase(sqlite) };
}

test("5種類のメールとプッシュを独立して変更し、旧メール設定と同じ値を保つ", async (t) => {
  const { db, sqlite } = fixture(t);
  assert.deepEqual(await channelPreferences(db, owner), initial);
  const expected = structuredClone(initial);
  for (const channel of ["email", "push"] as const) {
    for (const topic of ["question", "completion", "schedule_start", "schedule_overdue", "announcement"] as const) {
      const enabled = !initial[channel][topic];
      const input = { channel, topic, enabled };
      assert.deepEqual(await setChannelPreference(db, owner, input), input);
      expected[channel][topic] = enabled;
      assert.deepEqual(await channelPreferences(db, owner), expected);
      assert.deepEqual(await channelPreferences(db, other), initial);
    }
  }
  migrateDomain(sqlite);
  assert.deepEqual(await channelPreferences(db, owner), expected);
  assert.deepEqual(await preferences(db, owner), {
    question: false, completion: false, schedule_start: true, announcement: false,
  });
  await setPreference(db, owner, { topic: "completion", enabled: true });
  expected.email.completion = true;
  assert.deepEqual(await channelPreferences(db, owner), expected);
  await assert.rejects(setPreference(db, owner, { topic: "schedule_overdue", enabled: true }), { status: 400 });
});

test("AIの参照・変更、他人の指定、不正な通知先・種類・値を拒否する", async (t) => {
  const { db, sqlite } = fixture(t);
  const off = { channel: "push", topic: "question", enabled: false };
  await assert.rejects(channelPreferences(db, agent), { status: 403 });
  await assert.rejects(setChannelPreference(db, agent, off), { status: 403 });
  for (const input of [
    { ...off, userId: other.userId }, { ...off, channel: "sms" }, { ...off, topic: "__proto__" },
    { ...off, enabled: 1 }, { topic: off.topic, enabled: false }, { channel: "email", topic: "question" },
  ]) await assert.rejects(setChannelPreference(db, owner, input), { status: 400 });
  const insert = sqlite.prepare("INSERT INTO notification_channel_preference VALUES ('u',?,?,?,?)");
  for (const values of [
    ["push", "invalid", 1, 0], ["sms", "completion", 1, 0], ["email", "completion", 1, 0],
    ["push", "question", 2, 0], ["email", "schedule_overdue", 1, -1],
  ]) assert.throws(() => insert.run(...values), /CHECK constraint/);
  assert.deepEqual(await channelPreferences(db, owner), initial);
});

test("オンの再保存では有効な開始時刻を変えず、オフ中の通知は再開しても送らない", async (t) => {
  const { db } = fixture(t);
  const save = (channel: string, enabled: boolean, now: number) =>
    setChannelPreference(db, owner, { channel, topic: "schedule_overdue", enabled }, now);
  const recipients = async (at: number) => {
    const query = async (channel: "push" | "email") => {
      const enabled = channelEnabled(db, board.ownerId, channel, "schedule_overdue", at);
      const rows = await db.select({ id: board.ownerId }).from(board).where(enabled);
      return rows.map((r) => r.id).sort();
    };
    return { push: await query("push"), email: await query("email") };
  };
  await save("push", true, 10);
  assert.deepEqual(await recipients(1), { push: ["u", "v"], email: [] });
  await save("push", false, 20);
  assert.deepEqual(await recipients(10), { push: ["v"], email: [] });
  for (const channel of ["push", "email"]) {
    await save(channel, true, 30);
    await save(channel, true, 40);
  }
  assert.deepEqual(await recipients(29), { push: ["v"], email: [] });
  assert.deepEqual(await recipients(30), { push: ["u", "v"], email: ["u"] });
});
