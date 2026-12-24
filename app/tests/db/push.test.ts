import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { decodeJwt } from "jose";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { health } from "../../src/server/health.ts";
import { setChannelPreference } from "../../src/server/notifications/preferences.ts";
import { configurePush, deliverPush, testPush } from "../../src/server/notifications/push.ts";
import { pendingSchedulePush, takeScheduleNotice } from "../../src/server/notifications/schedule-push.ts";
import { manageSchedule, saveSchedule } from "../../src/server/schedules/service.ts";
import { completeOwnTask, recordEvent, saveRequest } from "../../src/server/tasks/service.ts";

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'),('v','v@example.test')",
  );
  migrateDomain(sqlite);
  sqlite.exec(
    "INSERT INTO board VALUES ('b','u',0),('c','v',0); INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','AI',0); INSERT INTO legal_acceptance SELECT 'u',kind,max(version),123 FROM legal_document GROUP BY kind",
  );
  const db = localDatabase(sqlite),
    owner = { boardId: "b", userId: "u" },
    ai = { boardId: "b", agentId: "a" };
  const secret = JSON.stringify(
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }),
  );
  const endpoint = "https://fcm.googleapis.com/fcm/send/abc";
  const input = { endpoint, enabled: true };
  const ask = async () => {
    const task = await saveRequest(db, owner, { requestId: crypto.randomUUID(), title: "社外秘" });
    await recordEvent(db, ai, task.id, "claim", { assignedOnly: false });
    return recordEvent(db, ai, task.id, "questions", { version: 1, message: "質問" });
  };
  return { db, sqlite, owner, ai, secret, input, ask, endpoint };
}

const slot = Date.parse("2025-02-03T23:00:00+09:00");
const due = slot + 3_600_000;
const daily = {
  title: "社外秘の定期作業",
  brief: { goal: "定期点検", work: "点検する", done: "結果を報告" },
  time_zone: "Asia/Tokyo",
  rule: { frequency: "daily" as const, hour: 23, minute: 0 },
};

async function scheduled(t: TestContext) {
  const f = fixture(t);
  const { db, sqlite, ai, owner, secret, input } = f;
  const plan = await saveSchedule(db, ai, daily, new Date(slot - 12 * 3_600_000));
  const id = sqlite.prepare("SELECT id FROM task WHERE scheduled_at=?").get(slot)!.id as string;
  await configurePush(db, owner, secret, input);
  sqlite.prepare("UPDATE push_subscription SET registered_at=?").run(slot);
  const calls: Request[] = [];
  const flush = (time: number, status = 201) =>
    deliverPush(db, secret, "https://example.org", async (url, init) => {
      calls.push(new Request(url, init));
      return new Response(null, { status });
    }, time);
  return { ...f, plan, id, flush, calls };
}

test("質問のプッシュだけを止めてもメール・未着手の通知・端末登録を維持する", async t => {
  const { db, owner, sqlite, ask, flush, secret, endpoint } = await scheduled(t);
  await setChannelPreference(db, owner, { channel: "push", topic: "question", enabled: false }, slot);
  const q = await ask();
  assert.equal(sqlite.prepare("SELECT next_at FROM push_subscription").get()!.next_at, null);
  assert.equal(sqlite.prepare("SELECT topic FROM notification_delivery WHERE event_id=?").get(q.latestEventId)!.topic, "question");
  assert.equal((await flush(due)).sent, 1);
  assert.deepEqual(await configurePush(db, owner, secret, { endpoint, check: true }), { enabled: true });
});

test("質問の再送をオフにして再度オンにしても過去の質問は再送しない", async t => {
  const { db, owner, secret, input, ask } = fixture(t);
  await configurePush(db, owner, secret, input);
  await ask();
  let calls = 0;
  const send = async () => {
    calls++;
    return new Response(null, { status: 503 });
  };
  const now = Date.now() + 1_000;
  const flush = (time: number) => deliverPush(db, secret, "https://example.org", send, time);
  assert.equal((await flush(now)).retry, 1);
  const setting = { channel: "push", topic: "question" };
  await setChannelPreference(db, owner, { ...setting, enabled: false }, now + 1);
  await setChannelPreference(db, owner, { ...setting, enabled: true }, now + 2);
  assert.equal((await flush(now + 60_000)).skipped, 1);
  assert.equal(calls, 1);
});

test("未着手のプッシュは通知予定時刻までにオンの回だけを予約し、再送時にも設定を確認する", async t => {
  const setting = { channel: "push", topic: "schedule_overdue" };
  const early = await scheduled(t);
  await setChannelPreference(early.db, early.owner, { ...setting, enabled: false }, slot);
  await setChannelPreference(early.db, early.owner, { ...setting, enabled: true }, due);
  assert.equal((await early.flush(due, 503)).retry, 1);
  await setChannelPreference(early.db, early.owner, { ...setting, enabled: false }, due + 1);
  assert.equal((await early.flush(due + 60_000)).skipped, 1);
  assert.equal(early.calls.length, 1);

  const late = await scheduled(t);
  await setChannelPreference(late.db, late.owner, { ...setting, enabled: false }, slot);
  assert.deepEqual(await pendingSchedulePush(late.db, due), []);
  await setChannelPreference(late.db, late.owner, { ...setting, enabled: true }, due + 1);
  assert.deepEqual(await pendingSchedulePush(late.db, due + 60_000), []);
});

test("23時の回は翌0時に初めて端末ごとに1回。重複Cron・別ボード・後からの登録を除く", async t => {
  const { db, sqlite, owner, ai, secret, input, endpoint, flush, calls, id } = await scheduled(t);
  const second = endpoint + "-second";
  await configurePush(db, owner, secret, { ...input, endpoint: second });
  await configurePush(db, { boardId: "c", userId: "v" }, secret, { ...input, endpoint: endpoint + "-other" });
  sqlite.prepare("UPDATE push_subscription SET registered_at=?").run(slot);
  await configurePush(db, owner, secret, { ...input, endpoint: endpoint + "-new" });
  await saveRequest(db, owner, { title: "通常の依頼", requestId: crypto.randomUUID() });
  assert.equal((await flush(due - 1)).sent, 0);
  await Promise.all([flush(due), flush(due)]);
  assert.deepEqual(calls.map(c => c.url).sort(), [endpoint, second]);
  for (const call of calls) assert.equal(call.body, null);
  await assert.rejects(takeScheduleNotice(db, ai, { endpoint }, due), { status: 403 });
  const other = { boardId: "c", userId: "v" };
  assert.equal((await takeScheduleNotice(db, other, { endpoint }, due)).taskId, null);
  assert.equal((await takeScheduleNotice(db, owner, { endpoint }, due)).taskId, id);
  assert.equal((await takeScheduleNotice(db, owner, { endpoint }, due)).taskId, null);
  assert.equal((await takeScheduleNotice(db, owner, { endpoint: second }, due + 901_000)).taskId, null);
  assert.equal((await flush(due + 60_000)).sent, 0);
  await flush(due + 86_400_000);
  assert.equal(calls.length, 2);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM schedule_push").get()!.n, 0);
});

test("同時刻の別の予定を区別し、配信の滞留を数え、端末が並行取得しても同じ回を返さない", async t => {
  const { db, sqlite, owner, ai, endpoint, flush, id } = await scheduled(t);
  const second = await saveSchedule(db, ai, { ...daily, title: "別の定期点検" }, new Date(slot));
  const otherId = sqlite.prepare("SELECT id FROM task WHERE schedule_id=?").get(second.id)!.id;
  await pendingSchedulePush(db, due);
  assert.equal((await health(db, new Date(due + 299_999))).push, 0);
  assert.equal((await health(db, new Date(due + 300_000))).push, 2);
  const now = due + 300_000;
  assert.equal((await flush(now)).sent, 2);
  assert.equal((await health(db, new Date(now))).push, 0);
  const notices = await Promise.all([1, 2].map(() => takeScheduleNotice(db, owner, { endpoint }, now)));
  assert.deepEqual(notices.map(n => n.taskId).sort(), [id, otherId].sort());
});

test("通知処理の再開が遅れても直近24時間だけ補い、配信後に着手した回の詳細は返さない", async t => {
  const { db, ai, owner, id, endpoint, flush } = await scheduled(t);
  const now = due + 86_399_999;
  assert.equal((await flush(now)).sent, 1);
  await recordEvent(db, ai, id, "claim", { assignedOnly: false });
  assert.equal((await takeScheduleNotice(db, owner, { endpoint }, now)).taskId, null);
  const expired = await scheduled(t);
  assert.equal((await expired.flush(due + 86_400_000)).sent, 0);
  assert.equal(expired.calls.length, 0);
});

test("定期タスクの配信処理が失敗しても質問は配信する", async t => {
  const { sqlite, ask, flush, calls } = await scheduled(t);
  await ask();
  sqlite.prepare("UPDATE push_subscription SET next_at=?").run(due);
  sqlite.exec(`CREATE TRIGGER fail_schedule_push BEFORE INSERT ON schedule_push
    BEGIN SELECT RAISE(ABORT,'schedule error'); END`);
  await assert.rejects(flush(due), /schedule_push/);
  assert.equal(calls.length, 1);
  sqlite.exec("DROP TRIGGER fail_schedule_push");
  assert.equal((await flush(due + 60_000)).sent, 1);
  assert.equal(calls.length, 2);
});

test("再送前にも着手・中止・停止・利用制限・規約と登録を再確認する", async t => {
  for (const state of ["claim", "cancel", "pause", "suspend", "consent", "unsubscribe"]) {
    const { db, sqlite, ai, owner, secret, plan, id, endpoint, flush, calls } = await scheduled(t);
    assert.equal((await flush(due, 503)).retry, 1);
    assert.equal((await takeScheduleNotice(db, owner, { endpoint }, due)).taskId, null);
    if (state === "claim") await recordEvent(db, ai, id, "claim", { assignedOnly: false });
    if (state === "cancel") sqlite.prepare("UPDATE task SET cancelled_at=? WHERE id=?").run(due, id);
    if (state === "pause") await saveSchedule(db, ai, { schedule_id: plan.id, version: plan.version, enabled: false }, new Date(due));
    if (state === "suspend") sqlite.exec("INSERT INTO user_restriction(user_id,kind,since) VALUES ('u','suspended',1)");
    if (state === "consent") sqlite.exec("INSERT INTO legal_document SELECT 'terms',max(version)+1,'2026-01-01','変更','変更' FROM legal_document WHERE kind='terms'");
    if (state === "unsubscribe") await configurePush(db, owner, secret, { endpoint, enabled: false });
    await flush(due + 60_000);
    assert.equal(calls.length, 1, state);
  }
});

test("質問配信とは別に未着手を再試行し、期限切れの端末と配信記録を削除する", async t => {
  const { sqlite, ask, calls, flush } = await scheduled(t);
  await ask();
  sqlite.prepare("UPDATE push_subscription SET next_at=?").run(due);
  assert.equal((await flush(due, 429)).retry, 2);
  assert.equal((await flush(due + 59_999)).sent, 0);
  assert.equal((await flush(due + 60_000)).retry, 0);
  assert.equal(calls.length, 4);
  const expired = await scheduled(t);
  assert.equal((await expired.flush(due, 410)).skipped, 1);
  assert.equal(expired.sqlite.prepare("SELECT * FROM push_subscription").get(), undefined);
  assert.equal(expired.sqlite.prepare("SELECT * FROM schedule_push").get(), undefined);
});

test("先行タスク待ち・前回待ちと引き受け済みの回は知らせない", async t => {
  const { db, ai, sqlite, owner, id, calls, flush } = await scheduled(t);
  const before = await saveRequest(db, owner, { title: "先行", requestId: crypto.randomUUID() });
  await saveSchedule(db, ai, {
    ...daily, title: "先行あり", workflow: { overlap: "parallel", depends_on: [before.id], steps: [] },
  }, new Date(slot - 60_000));
  await saveSchedule(db, ai, {
    ...daily, title: "直列", rule: { frequency: "hourly", minute: 0 },
    workflow: { overlap: "serial", depends_on: [], steps: [] },
  }, new Date(slot - 3_600_000));
  const first = sqlite.prepare("SELECT id FROM task WHERE scheduled_at=?").get(slot - 3_600_000)!.id as string;
  await recordEvent(db, ai, first, "claim", { assignedOnly: false });
  await recordEvent(db, ai, id, "claim", { assignedOnly: false });
  await flush(due);
  assert.equal(calls.length, 0);
  await recordEvent(db, ai, first, "complete", { version: 1, message: "完了" });
  assert.equal((await flush(due + 60_000)).sent, 1);
});

test("Web Pushは所有者の質問だけを本文なしで通知し、期限切れの端末を解除", async (t) => {
  const { db, sqlite, owner, ai, secret, input, ask, endpoint } = fixture(t);
  await assert.rejects(configurePush(db, ai, secret, input), { status: 403 });
  await assert.rejects(
    configurePush(db, owner, secret, {
      ...input,
      endpoint: "https://fcm.googleapis.com.example.org/fcm/send/abc",
    }),
    { status: 400, code: "PUSH_ENDPOINT_UNSUPPORTED" },
  );
  await configurePush(db, owner, secret, input);
  await assert.rejects(configurePush(db, { boardId: "c", userId: "v" }, secret, input), {
    status: 403, code: "PUSH_DEVICE_IN_USE",
  });
  const q = await ask();
  await recordEvent(db, owner, q.id, "replies", {
    version: 2,
    questionId: q.latestEventId,
    message: "回答",
  });
  const requests: Request[] = [];
  const send: typeof fetch = async (url, init) => {
    requests.push(new Request(url, init));
    return new Response(null, { status: 410 });
  };
  const flush = () => deliverPush(db, secret, "https://example.org", send);
  await flush();
  assert.equal(requests.length, 0);
  await ask();
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, endpoint);
  assert.equal(requests[0].body, null);
  assert.match(requests[0].headers.get("Authorization")!, /^vapid t=.+, k=/);
  assert.equal(sqlite.prepare("SELECT * FROM push_subscription").get(), undefined);
});

test("Chrome Beta・Devの購読を本人の端末に登録し、発行元のままテストと質問を配信する", async (t) => {
  const { db, owner, secret, ask } = fixture(t);
  const endpoint = "https://jmt17.google.com/fcm/send/abc-DEF_123:APA91test";
  const origin = "https://taka.example.org";
  const check = () => configurePush(db, owner, secret, { endpoint, check: true });
  assert.deepEqual(await check(), { enabled: false });
  await configurePush(db, owner, secret, { endpoint, enabled: true });
  assert.deepEqual(await check(), { enabled: true });
  const calls: Request[] = [];
  const send: typeof fetch = async (url, init) => {
    calls.push(new Request(url, init));
    return new Response(null, { status: 201 });
  };
  await testPush(db, owner, secret, origin, { endpoint }, async () => true, send);
  await ask();
  assert.equal((await deliverPush(db, secret, origin, send)).sent, 1);
  assert.equal(calls.length, 2);
  for (const request of calls) {
    assert.equal(request.url, endpoint);
    assert.equal(request.redirect, "manual");
    assert.equal(request.body, null);
    const token = /^vapid t=([^,]+), k=/.exec(request.headers.get("Authorization")!);
    assert.ok(token);
    assert.equal(decodeJwt(token[1]).aud, "https://jmt17.google.com");
  }
  await configurePush(db, owner, secret, { endpoint, enabled: false });
  assert.deepEqual(await check(), { enabled: false });
});

test("Chrome Beta・Devの通知先は指定ホストのHTTPSとFCMの購読パスに限定する", async (t) => {
  const { db, owner, secret, sqlite } = fixture(t);
  for (const endpoint of [
    "http://jmt17.google.com/fcm/send/device",
    "https://jmt17.google.com.example.org/fcm/send/device",
    "https://other.google.com/fcm/send/device",
    "https://user@jmt17.google.com/fcm/send/device",
    "https://jmt17.google.com:444/fcm/send/device",
    "https://jmt17.google.com/fcm/send/device#fragment",
    "https://jmt17.google.com/anything/device",
    "https://jmt17.google.com/fcm/send/",
    "https://jmt17.google.com/fcm/send/device/extra",
    "https://jmt17.google.com/fcm/send/device?extra=1",
  ]) {
    await assert.rejects(
      configurePush(db, owner, secret, { endpoint, enabled: true }),
      { status: 400, code: "PUSH_ENDPOINT_UNSUPPORTED" },
      endpoint,
    );
  }
  assert.equal(sqlite.prepare("SELECT * FROM push_subscription").get(), undefined);
});

test("端末とアカウントの組み合わせを確認するだけでは購読を追加・移管しない", async (t) => {
  const { db, sqlite, owner, ai, secret, input, endpoint } = fixture(t);
  const other = { boardId: "c", userId: "v" };
  const check = { endpoint, check: true };
  assert.deepEqual(await configurePush(db, owner, undefined), { publicKey: null });
  assert.deepEqual(await configurePush(db, owner, secret, check), { enabled: false });
  assert.equal(sqlite.prepare("SELECT * FROM push_subscription").get(), undefined);
  await configurePush(db, owner, secret, input);
  assert.deepEqual(await configurePush(db, owner, secret, check), { enabled: true });
  await assert.rejects(configurePush(db, ai, secret, check), { status: 403 });
  assert.deepEqual(await configurePush(db, other, secret, check), { enabled: false });
  await configurePush(db, other, secret, { endpoint, enabled: false });
  assert.deepEqual(await configurePush(db, owner, secret, check), { enabled: true });
  await configurePush(db, owner, undefined, { endpoint, enabled: false });
  assert.deepEqual(await configurePush(db, owner, secret, check), { enabled: false });
});

test("あとでにした質問は指定時刻まで通知せず、別の質問はすぐに通知する", async (t) => {
  const { db, sqlite, owner, secret, input, ask } = fixture(t);
  await configurePush(db, owner, secret, input);
  const q = await ask();
  const now = Date.now();
  sqlite.prepare("INSERT INTO task_snooze VALUES (?,?)").run(q.latestEventId, now + 60000);
  let count = 0;
  const send = async () => {
    count++;
    return new Response(null, { status: 201 });
  };
  const flush = (time: number) => deliverPush(db, secret, "https://taka.example.org", send, time);
  await flush(now);
  assert.equal(count, 0);
  await flush(now + 60000);
  assert.equal(count, 1);
  const next = await ask();
  sqlite.prepare("INSERT INTO task_snooze VALUES (?,?)").run(next.latestEventId, now + 600000);
  await flush(now + 61000);
  await ask();
  await flush(now + 62000);
  await flush(now + 600000);
  assert.equal(count, 2);
  const cancelled = await ask();
  sqlite.prepare("INSERT INTO task_snooze VALUES (?,?)").run(cancelled.latestEventId, now + 900000);
  await flush(now + 610000);
  assert.equal(count, 2);
  sqlite.prepare("DELETE FROM task_snooze WHERE question_id=?").run(cancelled.latestEventId);
  await flush(now + 620000);
  assert.equal(count, 3);
});

test("テスト配信は登録した本人だけ。本文と転送先を受け付けず、期限切れを解除", async (t) => {
  const { db, owner, ai, secret, endpoint, input } = fixture(t);
  const origin = "https://taka.example.org";
  const calls: Request[] = [];
  let status = 201;
  const send: typeof fetch = async (url, init) => {
    calls.push(new Request(url, init));
    return new Response(null, { status, headers: { Location: "https://other.example/" } });
  };
  const other = { boardId: "c", userId: "v" };
  const allow = async (userId: string) => {
    assert.equal(userId, owner.userId);
    return true;
  };
  const run = () => testPush(db, owner, secret, origin, { endpoint }, allow, send);
  assert.deepEqual(await run(), { enabled: false });
  await configurePush(db, owner, secret, input);
  await assert.rejects(testPush(db, ai, secret, origin, { endpoint }, allow, send), { status: 403 });
  assert.deepEqual(await testPush(db, other, secret, origin, { endpoint }, allow, send), {
    enabled: false,
  });
  await assert.rejects(testPush(db, owner, secret, origin, { endpoint, url: origin }, allow, send), {
    status: 400,
  });
  await assert.rejects(
    testPush(db, owner, secret, origin, { endpoint }, async () => false, send),
    { status: 429 },
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(await run(), { enabled: true });
  status = 302;
  await assert.rejects(run(), { status: 502 });
  status = 410;
  assert.deepEqual(await run(), { enabled: false });
  assert.deepEqual(await run(), { enabled: false });
  assert.equal(calls.length, 3);
  for (const request of calls) {
    assert.equal(request.url, endpoint);
    assert.equal(request.redirect, "manual");
    assert.equal(request.body, null);
  }
});

test("再試行は2回まで。新しい質問と重複起動を区別し、配信前に規約・停止も再確認", async (t) => {
  const { db, sqlite, owner, secret, input, ask } = fixture(t);
  await configurePush(db, owner, secret, input);
  await ask();
  let sent = 0;
  const now = Date.now() + 500;
  const send = async () => {
    sent++;
    if (sent === 1) throw Error("unreachable");
    return new Response(null, { status: sent === 2 ? 429 : 503 });
  };
  const flush = (minutes: number) =>
    deliverPush(db, secret, "https://taka.example.org", send, now + minutes * 60000);
  await Promise.all([flush(0), flush(0)]);
  assert.equal(sent, 1);
  assert.equal((await flush(1)).retry, 1);
  assert.equal((await flush(2)).retry, 0);
  assert.equal((await flush(3)).failed, 1);
  await flush(10);
  assert.equal(sent, 3);
  await ask();
  assert.equal((await flush(11)).retry, 1);
  sqlite.exec(
    "INSERT INTO legal_document SELECT 'privacy',max(version)+1,'2026-12-20','改定','プライバシー改定' FROM legal_document WHERE kind='privacy'",
  );
  assert.equal((await flush(12)).skipped, 1);
  sqlite.exec("INSERT INTO legal_acceptance SELECT 'u','privacy',max(version),234 FROM legal_document WHERE kind='privacy'");
  await ask();
  sqlite.exec("INSERT INTO user_restriction(user_id,kind,since) VALUES ('u','suspended',1)");
  assert.equal((await flush(13)).skipped, 1);
  assert.equal(sent, 4);
});

test("不正な鍵は表示せず停止し、端末数の上限は5件で同じ購読の再登録は可能", async (t) => {
  const { db, owner, secret, input, endpoint } = fixture(t);
  await assert.rejects(configurePush(db, owner, "not-a-key"), { status: 503 });
  for (let i = 0; i < 5; i++)
    await configurePush(db, owner, secret, { ...input, endpoint: endpoint + i });
  await configurePush(db, owner, secret, { ...input, endpoint: endpoint + "0" });
  await assert.rejects(configurePush(db, owner, secret, input), {
    status: 409, code: "PUSH_DEVICE_LIMIT",
  });
});

test("一時的に端末保存できない場合は安全なエラーを返し、復旧後は登録できる", async (t) => {
  const { db, sqlite, owner, secret, input } = fixture(t);
  sqlite.exec(`CREATE TRIGGER test_push_outage BEFORE INSERT ON push_subscription
    BEGIN SELECT RAISE(ABORT,'synthetic-private-error'); END;`);
  await assert.rejects(configurePush(db, owner, secret, input), {
    status: 503, code: "PUSH_SAVE_UNAVAILABLE", message: "TAKAの端末保存が一時的に利用できません。",
  });
  sqlite.exec("DROP TRIGGER test_push_outage");
  assert.deepEqual(await configurePush(db, owner, secret, input), { enabled: true });
});

test("自分担当の定期タスクが1時間未完了なら所有者向け通知を送り、完了後は送らない", async (t) => {
  const { db, sqlite, owner, secret, input, endpoint } = fixture(t);
  await manageSchedule(db, owner, { ...daily, assignee: "owner" }, new Date(slot - 12 * 3_600_000));
  const id = sqlite.prepare("SELECT id FROM task WHERE scheduled_at=?").get(slot)!.id as string;
  await configurePush(db, owner, secret, input);
  sqlite.prepare("UPDATE push_subscription SET registered_at=?").run(slot);
  const calls: Request[] = [];
  const flush = (time: number, status = 201) =>
    deliverPush(db, secret, "https://example.org", async (url, init) => {
      calls.push(new Request(url, init));
      return new Response(null, { status });
    }, time);

  assert.equal((await flush(due - 1)).sent, 0);
  assert.equal((await flush(due)).sent, 1);
  assert.equal(calls[0].body, null);
  const notice = await takeScheduleNotice(db, owner, { endpoint }, due);
  assert.deepEqual(notice, { taskId: id, assignedToOwner: true });

  // Retry is skipped once owner completes the task.
  const second = fixture(t);
  await manageSchedule(second.db, second.owner, { ...daily, assignee: "owner" }, new Date(slot - 12 * 3_600_000));
  const ownId = second.sqlite.prepare("SELECT id FROM task WHERE scheduled_at=?").get(slot)!.id as string;
  await configurePush(second.db, second.owner, second.secret, second.input);
  second.sqlite.prepare("UPDATE push_subscription SET registered_at=?").run(slot);
  let retryCalls = 0;
  const run = (time: number, status = 201) =>
    deliverPush(second.db, second.secret, "https://example.org", async () => {
      retryCalls++;
      return new Response(null, { status });
    }, time);
  assert.equal((await run(due, 503)).retry, 1);
  await completeOwnTask(second.db, second.owner, ownId, { assignmentVersion: 0 }, new Date(due + 1000));
  await run(due + 60_000);
  assert.equal(retryCalls, 1);

  // Serial owner schedule: completing previous run unblocks the next run for overdue reminder.
  const serial = fixture(t);
  const hourly = {
    title: "順次確認",
    brief: { goal: "確認", work: "手作業確認", done: "記録" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly" as const, minute: 0 },
    assignee: "owner",
    workflow: { overlap: "serial" as const, steps: [], depends_on: [] },
  };
  await manageSchedule(serial.db, serial.owner, hourly, new Date(slot - 2 * 3_600_000));
  await configurePush(serial.db, serial.owner, serial.secret, serial.input);
  serial.sqlite.prepare("UPDATE push_subscription SET registered_at=?").run(slot - 2 * 3_600_000);
  const [firstRun, secondRun] = serial.sqlite
    .prepare("SELECT id, scheduled_at FROM task ORDER BY scheduled_at ASC")
    .all() as { id: string; scheduled_at: number }[];
  await completeOwnTask(serial.db, serial.owner, firstRun.id, { assignmentVersion: 0 }, new Date(firstRun.scheduled_at + 1000));
  const pendingAfter = await pendingSchedulePush(serial.db, secondRun.scheduled_at + 3_600_000);
  assert.deepEqual(pendingAfter.map((item) => item.job.taskId), [secondRun.id]);
});

test("1 回の push 配信で同一オリジンの VAPID JWT を再利用し、別オリジンには別 aud を署名する", async (t) => {
  const { db, owner, secret, ask } = fixture(t);
  const fcm1 = "https://fcm.googleapis.com/fcm/send/device-one";
  const fcm2 = "https://fcm.googleapis.com/fcm/send/device-two";
  const apple = "https://web.push.apple.com/device-three";
  for (const endpoint of [fcm1, fcm2, apple]) {
    await configurePush(db, owner, secret, { endpoint, enabled: true });
  }
  await ask();
  const sent: { url: string; auth: string }[] = [];
  const counts = await deliverPush(
    db,
    secret,
    "https://example.org",
    async (url, init) => {
      const req = new Request(url, init);
      sent.push({ url: req.url, auth: req.headers.get("authorization") ?? "" });
      return new Response(null, { status: 201 });
    },
    Date.now() + 1_000,
  );
  assert.equal(counts.sent, 3);
  const authByUrl = new Map(sent.map((item) => [item.url, item.auth]));
  assert.equal(authByUrl.get(fcm1), authByUrl.get(fcm2));
  assert.notEqual(authByUrl.get(fcm1), authByUrl.get(apple));
  const extractToken = (header: string) => /^vapid t=([^,]+), k=/.exec(header)?.[1] ?? "";
  assert.equal(decodeJwt(extractToken(authByUrl.get(fcm1)!)).aud, "https://fcm.googleapis.com");
  assert.equal(decodeJwt(extractToken(authByUrl.get(apple)!)).aud, "https://web.push.apple.com");
});
