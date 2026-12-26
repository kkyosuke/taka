import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  preferences,
  setChannelPreference,
  setPreference,
} from "../../src/server/notifications/preferences.ts";
import {
  deliverPending,
  type Mail,
} from "../../src/server/notifications/delivery.ts";
import { cloudflareMailer } from "../../src/server/cloudflare-mail.ts";
import { notificationMailer } from "../../src/server/notifications/mail.ts";
import { controlTask, recordEvent, writeTask } from "../../src/server/tasks/service.ts";
import { saveSchedule } from "../../src/server/schedules/service.ts";

const owner = { userId: "u", boardId: "b" };
const agent = { agentId: "a", boardId: "b" };
function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,emailVerified INTEGER); INSERT INTO user VALUES ('u','user@example.test',1),('v','other@example.test',1)",
  );
  migrateDomain(sqlite);
  migrateDomain(sqlite);
  sqlite.exec(
    "INSERT INTO board VALUES('b','u',0); INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','Codex',0)",
  );
  const db = localDatabase(sqlite);
  let now = Date.now() + 60000;
  const messages: Mail[] = [];
  const send = async (mail: Mail) => {
    messages.push(mail);
  };
  const deliver = (transport = send) =>
    deliverPending(db, {
      origin: "https://taka.example",
      send: transport,
      authSchema: "local",
      now: () => now,
    });
  const question = async () => {
    const task = await writeTask(db, agent, { title: "secret title" });
    await recordEvent(db, agent, task.id, "claim", { assignedOnly: false });
    return recordEvent(db, agent, task.id, "questions", {
      version: 1,
      message: "secret message",
    });
  };
  return {
    sqlite,
    db,
    messages,
    deliver,
    question,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
const zero = { sent: 0, retry: 0, failed: 0, skipped: 0 };
test("本人だけが通知設定を変更でき、別のユーザーやトピックに影響しない", async (t) => {
  const { db } = fixture(t);
  const initial = {
    question: true,
    completion: true,
    schedule_start: false,
    announcement: true,
  };
  assert.deepEqual(await preferences(db, owner), initial);
  const off = { topic: "question", enabled: false };
  await assert.rejects(preferences(db, agent), { status: 403 });
  await assert.rejects(setPreference(db, agent, off), { status: 403 });
  for (const input of [
    { ...off, userId: "v" },
    { ...off, topic: "invalid" },
    { ...off, enabled: "0" },
    { topic: "question" },
  ])
    await assert.rejects(setPreference(db, owner, input), { status: 400 });
  await setPreference(db, owner, off);
  assert.deepEqual(await preferences(db, owner), {
    ...initial,
    question: false,
  });
  assert.deepEqual(
    await preferences(db, { userId: "v", boardId: "other" }),
    initial,
  );
  await setPreference(db, owner, { ...off, enabled: true });
  assert.deepEqual(await preferences(db, owner), initial);
});

test("質問と完了を各1回、本人にだけ送る。本文や成果物をメールに複製しない", async (t) => {
  const { db, messages, question, deliver } = fixture(t);
  const q = await question();
  await Promise.all([deliver(), deliver()]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, "user@example.test");
  assert.match(messages[0].subject, /質問/);
  assert.ok(messages[0].text.includes("https://taka.example/app#tasks/" + q.id));
  assert.ok(messages[0].text.includes("https://taka.example/app#notifications"));
  await recordEvent(db, owner, q.id, "replies", {
    version: 2,
    questionId: q.latestEventId,
    message: "secret answer",
  });
  await recordEvent(db, agent, q.id, "resume", {
    version: 3,
    message: "secret resume",
  });
  await recordEvent(db, agent, q.id, "progress", {
    version: 4,
    message: "secret progress",
  });
  await recordEvent(db, agent, q.id, "complete", {
    version: 5,
    message: "secret completion",
    artifactUrl: "https://secret.example",
  });
  assert.deepEqual(await deliver(), { ...zero, sent: 1 });
  assert.match(messages[1].subject, /完了/);
  assert.notEqual(messages[0].id, messages[1].id);
  assert.ok(!JSON.stringify(messages).includes("secret"));
  assert.deepEqual(await deliver(), zero);
});
test("定期タスクの開始は設定オンで実際に引き受けた回だけを通知する", async (t) => {
  const { db, messages, deliver, sqlite } = fixture(t);
  await saveSchedule(
    db,
    agent,
    {
      title: "定期",
      brief: { goal: "運用を確認", work: "前回からの変更を確認する", done: "結果を報告する" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "hourly", minute: 0 },
    },
    new Date("2025-01-01T00:00:00+09:00"),
  );
  const runs = sqlite
    .prepare("SELECT id FROM task ORDER BY scheduled_at")
    .all();
  await recordEvent(db, agent, String(runs[0].id), "claim", { assignedOnly: false });
  await setPreference(db, owner, { topic: "schedule_start", enabled: true });
  assert.deepEqual(await deliver(), zero);
  const single = await writeTask(db, agent, { title: "単発" });
  await recordEvent(db, agent, single.id, "claim", { assignedOnly: false });
  await recordEvent(db, agent, String(runs[1].id), "claim", { assignedOnly: false });
  assert.deepEqual(await deliver(), { ...zero, sent: 1 });
  assert.match(messages[0].subject, /定期タスク/);
});
test("通知オフの間は予約しない。配信直前にも設定・利用状態・確認済みメール・回答を確認する", async (t) => {
  const { sqlite, db, deliver, question, messages } = fixture(t);
  const toggle = (enabled: boolean) =>
    setPreference(db, owner, { topic: "question", enabled });
  await toggle(false);
  await question();
  await toggle(true);
  assert.deepEqual(await deliver(), zero);
  await question();
  await toggle(false);
  assert.deepEqual(await deliver(), { ...zero, skipped: 1 });
  await toggle(true);
  const q = await question();
  await recordEvent(db, owner, q.id, "replies", {
    version: 2,
    questionId: q.latestEventId,
    message: "はい",
  });
  assert.deepEqual(await deliver(), { ...zero, skipped: 1 });
  await question();
  sqlite.exec("UPDATE user SET emailVerified=0");
  assert.deepEqual(await deliver(), { ...zero, skipped: 1 });
  sqlite.exec("UPDATE user SET emailVerified=1");
  await question();
  sqlite.exec(
    "INSERT INTO user_restriction(user_id,kind,since) VALUES('u','suspended',1)",
  );
  assert.deepEqual(await deliver(), { ...zero, skipped: 1 });
  assert.deepEqual(messages, []);
});
test("メール全体の停止中は4種類とも予約せず、質問のプッシュと他の人のお知らせは維持する", async (t) => {
  const { sqlite, db, deliver, question, messages } = fixture(t);
  await setPreference(db, owner, { topic: "schedule_start", enabled: true });
  await setChannelPreference(db, owner, { channel: "email", enabled: false });
  sqlite.exec("INSERT INTO push_subscription(endpoint,user_id,registered_at) VALUES ('device','u',0)");
  const q = await question();
  assert.equal(sqlite.prepare("SELECT event_id FROM push_subscription").get()!.event_id, q.latestEventId);
  await saveSchedule(db, agent, {
    title: "定期", brief: { goal: "運用", work: "確認", done: "報告" },
    time_zone: "Asia/Tokyo", rule: { frequency: "hourly", minute: 0 },
  }, new Date("2025-01-01T00:00:00+09:00"));
  const id = String(sqlite.prepare("SELECT id FROM task WHERE schedule_id IS NOT NULL").get()!.id);
  await recordEvent(db, agent, id, "claim", { assignedOnly: false });
  await recordEvent(db, agent, id, "complete", { version: 1, message: "完了" });
  sqlite.exec(`INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,published_at)
    VALUES ('news','u','news','更新','内容',0,0,1)`);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM notification_delivery WHERE user_id='u'").get()!.n, 0);
  assert.deepEqual(await deliver(), { ...zero, sent: 1 });
  assert.deepEqual(messages.map((m) => m.to), ["other@example.test"]);
  await setChannelPreference(db, owner, { channel: "email", enabled: true });
  await question();
  assert.deepEqual(await deliver(), { ...zero, sent: 1 });
  assert.equal(messages[1].to, "user@example.test");
});

test("停止前の質問・お知らせをメール再開後に再送せず、停止中に公開時刻を迎えた予約も送らない", async (t) => {
  const { db, sqlite, deliver, question, messages, advance } = fixture(t);
  await setPreference(db, { userId: "v", boardId: "c" }, { topic: "announcement", enabled: false });
  await question();
  const start = Date.now();
  sqlite.prepare(`INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,published_at)
    VALUES ('now','u','news','即時','内容',0,0,?), ('later','u','news','予約','内容',0,0,?)`).run(start, start + 90_000);
  assert.deepEqual(await deliver(async () => { throw Error("temporary"); }), { ...zero, retry: 2 });
  await setChannelPreference(db, owner, { channel: "email", enabled: false }, start + 70_000);
  await setChannelPreference(db, owner, { channel: "email", enabled: true }, start + 100_000);
  advance(150_000);
  assert.deepEqual(await deliver(), { ...zero, skipped: 3 });
  assert.deepEqual(messages, []);
});

test("D1の宛先確認直後にメールを停止したら最終予約で取り消す", async (t) => {
  for (const change of ["off", "reenable", "topic"]) {
    const { sqlite, db, question, messages } = fixture(t);
    sqlite.exec("ALTER TABLE user ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1");
    const q = await question();
    const now = Date.now() + 60_000;
    let updates = 0;
    const racing = new Proxy(db, {
      get(target, key, receiver) {
        // The first UPDATE claims the job. The next one reserves the D1 send.
        if (key === "update" && ++updates === 2) {
          if (change === "topic")
            sqlite.exec("INSERT INTO notification_preference(user_id,topic,enabled) VALUES ('u','question',0)");
          else
            sqlite.prepare("INSERT INTO notification_channel_preference VALUES ('u','email','all',?,?)")
              .run(Number(change === "reenable"), now);
        }
        return Reflect.get(target, key, receiver);
      },
    });
    const result = await deliverPending(racing, {
      origin: "https://taka.example", authSchema: "d1", now: () => now,
      send: async (mail) => { messages.push(mail); },
    });
    assert.deepEqual(messages, [], change);
    assert.deepEqual(result, { ...zero, skipped: 1 }, change);
    assert.equal(sqlite.prepare("SELECT status FROM notification_delivery WHERE event_id=?").get(q.latestEventId!)!.status, "skipped");
  }
});

test("お知らせは下書き・公開取消・予約を区別し、再公開しても重複しない", async (t) => {
  const { db, sqlite, deliver, messages, advance } = fixture(t);
  await setPreference(db, owner, { topic: "announcement", enabled: false });
  sqlite.exec(
    "INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,published_at) VALUES('news','u','news','更新','内容',0,0,NULL)",
  );
  assert.deepEqual(await deliver(), zero);
  sqlite
    .prepare("UPDATE announcement SET published_at=?")
    .run(Date.now() + 120000);
  assert.deepEqual(await deliver(), zero);
  sqlite.exec("UPDATE announcement SET published_at=NULL");
  advance(180000);
  assert.deepEqual(await deliver(), zero);
  sqlite.exec("UPDATE announcement SET published_at=1");
  assert.deepEqual(await deliver(), { ...zero, sent: 1 });
  assert.equal(messages[0].to, "other@example.test");
  assert.match(messages[0].text, /更新\n\n内容/);
  sqlite.exec(
    "UPDATE announcement SET published_at=NULL; UPDATE announcement SET published_at=2",
  );
  assert.deepEqual(await deliver(), zero);
  sqlite.exec(
    "INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,published_at) VALUES('now','u','news','即時','内容',0,0,1)",
  );
  assert.deepEqual(await deliver(), { ...zero, sent: 1 });
});
test("失敗後は同じ配信 ID で再試行し、上限と長時間停止後は送信を打ち切る", async (t) => {
  const { advance, deliver, question, messages } = fixture(t);
  const ids: string[] = [];
  const fail = async (mail: Mail) => {
    ids.push(mail.id);
    throw Error("temporary");
  };
  await question();
  assert.deepEqual(await deliver(fail), { ...zero, retry: 1 });
  advance(59999);
  assert.deepEqual(await deliver(), zero);
  advance(1);
  assert.deepEqual(await deliver(), { ...zero, sent: 1 });
  assert.equal(messages[0].id, ids[0]);
  await question();
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(await deliver(fail), { ...zero, retry: 1 });
    advance(60000 * 2 ** i);
  }
  assert.deepEqual(await deliver(fail), { ...zero, failed: 1 });
  advance(3600000);
  assert.deepEqual(await deliver(), zero);
  await question();
  await deliver(fail);
  advance(23 * 3600000);
  assert.deepEqual(await deliver(), { ...zero, failed: 1 });
  assert.equal(messages.length, 1);
});
test("Cloudflare のバインディングと送信元を必須にし、本番ではローカルに保存しない", async () => {
  const env = {
    NODE_ENV: "production",
    BETTER_AUTH_URL: "https://taka.example",
  } as const;
  assert.throws(() => notificationMailer({ ...env, TAKA_LOCAL_MAIL: "1" }));
  assert.throws(() => notificationMailer(env));
  const from = "sender@example.org";
  const messages: unknown[] = [];
  const binding = {
    async send(message: unknown) {
      messages.push(message);
      return { messageId: "accepted" };
    },
  };
  assert.throws(() => cloudflareMailer(undefined, from), /not configured/);
  assert.throws(() => cloudflareMailer(binding, ""), /not configured/);
  const mail = {
    id: "internal",
    to: "person@example.org",
    subject: "確認",
    text: "本文",
  };
  await cloudflareMailer(binding, from)(mail);
  assert.deepEqual(messages, [
    { from, to: mail.to, subject: mail.subject, text: mail.text },
  ]);
  for (const sender of [
    {
      async send() {
        throw Error("private recipient information");
      },
    },
    {
      async send() {
        return { messageId: "" };
      },
    },
  ])
    await assert.rejects(cloudflareMailer(sender, from)(mail), {
      message: "Email delivery failed",
    });
});

test("Cloudflare が通知を拒否した場合は再試行し、受付後の次回起動で重複送信しない", async (t) => {
  const { deliver, advance, question } = fixture(t);
  await question();
  let attempts = 0;
  const send = cloudflareMailer(
    {
      async send() {
        if (++attempts === 1) throw Error("service unavailable");
        return { messageId: "receipt" };
      },
    },
    "sender@example.org",
  );
  assert.deepEqual(await deliver(send), { ...zero, retry: 1 });
  assert.deepEqual(await deliver(send), zero);
  advance(60000);
  assert.deepEqual(await deliver(send), { ...zero, sent: 1 });
  advance(60000);
  assert.deepEqual(await deliver(send), zero);
  assert.equal(attempts, 2);
});

test("配信予約の上限と再実行、使用停止後の通知を確認する", async (t) => {
  const { sqlite, deliver, question, messages } = fixture(t);
  for (let i = 0; i < 6; i++) await question();
  assert.deepEqual(await deliver(), { ...zero, sent: 5 });
  assert.equal(new Set(messages.map((m) => m.id)).size, 5);
  sqlite.exec(
    "INSERT INTO user_restriction(user_id,kind,since) VALUES('u','withdrawn',1)",
  );
  assert.deepEqual(await deliver(), { ...zero, skipped: 1 });
  assert.deepEqual(await deliver(), zero);
});

test("配信中にプロセスが止まった場合は1分後に回収し、古い処理で結果を上書きしない", async (t) => {
  const { advance, deliver, question, messages, sqlite } = fixture(t);
  await question();
  await deliver(async (mail) => {
    advance(59999);
    assert.deepEqual(await deliver(), zero);
    advance(1);
    assert.deepEqual(await deliver(), { ...zero, sent: 1 });
    assert.equal(mail.id, messages[0].id);
    throw Error("timeout");
  });
  const row = sqlite
    .prepare("SELECT status,attempts FROM notification_delivery")
    .get();
  assert.equal(row?.status, "sent");
  assert.equal(row?.attempts, 2);
  advance(60000);
  assert.deepEqual(await deliver(), zero);
});

test("中止したタスクの未配信の質問メールは送らない", async (t) => {
  const { db, question, deliver, messages } = fixture(t);
  const q = await question();
  await controlTask(db, owner, q.id, "cancel", { version: q.version });
  assert.deepEqual(await deliver(), { ...zero, skipped: 1 });
  assert.deepEqual(messages, []);
});
