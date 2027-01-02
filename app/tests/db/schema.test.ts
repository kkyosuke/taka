import {
  getInstructions,
  listInstructionHistory,
  listInstructionSummary,
  resolveHookInstructions,
  updateInstructions,
  updateInstructionsBatch,
} from "../../src/server/tasks/instructions.ts";
import { boardPlanOverview, updateBoardPlan } from "../../src/server/plans/service.ts";
import { deliverIntroNotices } from "../../src/server/billing/intro-notice.ts";
import { getBoardBillingSummary, processStripeWebhook } from "../../src/server/billing/service.ts";
import {
  accept,
  accepted,
  consentHistory,
  consentStatus,
  document as legalDocument,
} from "../../src/server/legal.ts";
import { activeAgentAccess, manage, resolveSessionAccess } from "../../src/server/tasks/identity.ts";
import { resolveHayateContexts } from "../../src/server/tasks/hayate-contexts.ts";
import { listIntake } from "../../src/server/tasks/intake.ts";
import { listAttachments } from "../../src/server/attachments/service.ts";
import { dashboard } from "../../src/server/admin/read.ts";
import { health } from "../../src/server/health.ts";
import { agentInbox, getPendingActions } from "../../src/server/tasks/inbox.ts";
import { claimSchedulePush, pendingSchedulePush, takeScheduleNotice } from "../../src/server/notifications/schedule-push.ts";
import { deleteProjectTag, saveProjectTag, updateTaskTags } from "../../src/server/tasks/tags.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";
import {
  saveSchedule,
  listScheduleStepCandidates,
  generateDay,
} from "../../src/server/schedules/service.ts";
import {
  boardSnapshot,
  cancelScheduledRun,
  deleteRequest,
  snoozeQuestion,
  controlTask,
  recordEvent,
  writeTask,
  saveRequest,
  detail,
  ownerTaskDetail,
  taskLatestKind,
} from "../../src/server/tasks/service.ts";
import {
  unansweredQuestions,
  claimableTasks,
} from "../../src/server/db/queries.ts";
import type { taskEvent } from "../../src/server/db/schema/task.ts";
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { configurePush } from "../../src/server/notifications/push.ts";
import { deliverPending } from "../../src/server/notifications/delivery.ts";
import { claimEventPush, pendingEventPush, takeEventNotice } from "../../src/server/notifications/event-push.ts";
import { channelPreferences, setChannelPreference } from "../../src/server/notifications/preferences.ts";
import { after, before, test } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { betterAuth } from "better-auth";
import { emailOTP } from "better-auth/plugins";
import { passkey } from "@better-auth/passkey";
import { createAppDatabase } from "../../src/server/db/index.ts";
import { createAuthAdapter } from "../../src/server/db/auth-adapter.ts";

const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: "export default {}",
    r2Buckets: ["ATTACHMENTS"],
    d1Databases: ["DB", "PLAN_UPGRADE", "BILLING_UPGRADE", "INSTRUCTION_UPGRADE", "INSTRUCTION_HOOK_UPGRADE", "LEGAL_UPGRADE", "UPGRADE", "NUMBER_UPGRADE", "NOTICE_UPGRADE", "FILE_UPGRADE", "SCHEDULE_SWEEP", "PUSH_UPGRADE", "INBOX_UPGRADE", "CHANNEL_UPGRADE", "STEP_PERMISSION_UPGRADE", "LIVE_QUOTA_UPGRADE", "STEP_START_UPGRADE", "PREF_UPDATED_UPGRADE", "TASK_WORKFLOW_UPGRADE", "TAG_UPGRADE"],
    compatibilityDate: "2026-01-01",
  }),
);
const db = await mf.getD1Database("DB");
const appDb = createAppDatabase(db);
const query = (sql: string, ...args: (string | number | null)[]) =>
  db.prepare(sql).bind(...args);
const run = (sql: string, ...args: (string | number | null)[]) =>
  query(sql, ...args).run();

after(async () => {
  await mf.dispose();
});
type TestDB = typeof db;
async function migrate(db: TestDB, from: number, to: number) {
  const dir = new URL("../../drizzle/", import.meta.url);
  for (const name of (await readdir(dir))
    .filter(
      (n) =>
        n.endsWith(".sql") &&
        Number(n.slice(0, 4)) >= from &&
        Number(n.slice(0, 4)) <= to,
    )
    .sort()) {
    const statements = (await readFile(new URL(name, dir), "utf8"))
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    await db.batch(statements.map((s) => db.prepare(s)));
  }
}
before(async () => {
  await migrate(db, 0, Infinity);
  await run(
    "INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('u','A','a@example.test',0,0),('v','B','b@example.test',0,0)",
  );
  await run(
    "INSERT INTO board(id,owner_id,created_at) VALUES ('one','u',0),('two','v',0)",
  );
  await run(
    "INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','one','AI',0),('b','one','AI',0),('c','two','AI',0)",
  );
});

test("D1 の依頼削除は元の登録キーだけを残し、削除後の再送を拒否する", async () => {
  const owner = { boardId: "one", userId: "u" };
  const input = { title: "送信済み", requestId: crypto.randomUUID() };
  const request = await saveRequest(appDb, owner, input);
  const versions = {
    requestVersion: request.requestUpdatedAt!.getTime(), assignmentVersion: request.assignmentVersion, tagRevision: null,
  };
  await assert.rejects(deleteRequest(appDb, owner, request.id, { ...versions, requestVersion: 0 }), { status: 409 });
  assert.equal((await saveRequest(appDb, owner, input)).id, request.id);
  assert.deepEqual(await deleteRequest(appDb, owner, request.id, versions), { id: request.id });
  await assert.rejects(saveRequest(appDb, owner, input), { status: 409 });
  assert.equal(await query("SELECT id FROM task WHERE request_id=?", input.requestId).first(), null);
});

test("D1 の初期担当は作成時刻を使い、過去の割り振り時刻が不明なものだけ移行から1時間待つ", async () => {
  const binding = await mf.getD1Database("INBOX_UPGRADE");
  await migrate(binding, 0, 41);
  const exec = (statement: string) => binding.prepare(statement).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('u','A','inbox@example.test',0,0)");
  await exec("INSERT INTO board VALUES ('b','u',0)");
  await exec("INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','AI',0),('b','b','別担当',0)");
  await exec(`INSERT INTO task(id,board_id,title,description,created_at,created_by,assigned_agent_id,assignment_version,cancelled_at)
    VALUES ('initial','b','初期','',1,'a','a',0,NULL), ('changed','b','変更','',1,'a','a',1,NULL),
           ('stopped','b','中止','',1,'a','a',1,2)`);
  const before = Date.now();
  await migrate(binding, 42, Infinity);
  const stamp = await binding.prepare("SELECT assigned_at FROM task WHERE id='changed'").first<number>("assigned_at");
  assert.ok(stamp && stamp >= before && stamp <= Date.now());
  const store = createAppDatabase(binding);
  const ai = { boardId: "b", agentId: "a" };
  const page = await getPendingActions(store, ai, { limit: 20, offset: 0 }, new Date(stamp + 3_599_999));
  assert.deepEqual(page.actions.map(a => [a.id, a.reason, a.since.getTime()]), [
    ["initial", "assigned_overdue", 1], ["changed", "assigned_ready", stamp],
  ]);
  assert.equal(page.agent_inbox.assigned_overdue, 1);
  assert.equal((await agentInbox(store, ai, new Date(stamp + 3_600_000))).assigned_overdue, 2);
  await exec("UPDATE task SET assigned_agent_id='b' WHERE id='initial'");
  const peer = await getPendingActions(store, { ...ai, agentId: "b" }, { limit: 1, offset: 0 });
  assert.equal(peer.actions[0].reason, "assigned_ready");
  assert.ok(peer.actions[0].since.getTime() >= stamp);
  assert.equal((await agentInbox(store, ai)).assigned_ready, 1);
});

test("D1 の通知設定の移行で既存メール・登録端末を引き継ぎ、新しい配信経路は自動で有効にしない", async () => {
  const binding = await mf.getD1Database("CHANNEL_UPGRADE");
  await migrate(binding, 0, 44);
  const exec = (sql: string) => binding.prepare(sql).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('u','A','old@example.test',0,0)");
  await exec("INSERT INTO board VALUES ('b','u',0)");
  await exec("INSERT INTO notification_preference VALUES ('u','completion',0), ('u','schedule_start',1)");
  await exec("INSERT INTO push_subscription(endpoint,user_id,registered_at) VALUES ('device','u',123)");
  await migrate(binding, 45, Infinity);
  const store = createAppDatabase(binding);
  const actor = { boardId: "b", userId: "u" };
  const initial = await channelPreferences(store, actor);
  assert.deepEqual(initial, {
    emailEnabled: true,
    email: { question: true, completion: false, schedule_start: true, schedule_overdue: false, announcement: true, mention: true },
    push: { question: true, completion: false, schedule_start: false, schedule_overdue: true, announcement: false, mention: true },
  });
  assert.equal(await binding.prepare("SELECT registered_at FROM push_subscription WHERE endpoint='device'").first("registered_at"), 123);
  await setChannelPreference(store, actor, { channel: "push", topic: "completion", enabled: true });
  await setChannelPreference(store, actor, { channel: "email", topic: "schedule_overdue", enabled: true });
  assert.deepEqual(await channelPreferences(store, actor), {
    emailEnabled: true,
    push: { ...initial.push, completion: true }, email: { ...initial.email, schedule_overdue: true },
  });
  await assert.rejects(exec("INSERT INTO notification_channel_preference VALUES ('u','email','question',1,0)"), /channel_topic/);
  await exec("INSERT INTO legal_acceptance SELECT 'u',kind,max(version),123 FROM legal_document GROUP BY kind");
  await exec("INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','AI',0)");
  const ai = { boardId: "b", agentId: "a" };
  const task = await writeTask(store, ai, { title: "プッシュのみ" });
  await recordEvent(store, ai, task.id, "claim", { assignedOnly: false });
  await recordEvent(store, ai, task.id, "complete", { version: 1, message: "完了" });
  assert.equal(await binding.prepare("SELECT count(*) AS n FROM notification_delivery").first("n"), 0);
  const now = Date.now();
  const [job] = await pendingEventPush(store, now);
  assert.ok(await claimEventPush(store, job, now));
  const take = () => takeEventNotice(store, actor, { endpoint: "device" }, now);
  assert.deepEqual(await take(), { topic: "completion", taskId: task.id });
  assert.equal(await take(), null);
  await setChannelPreference(store, actor, { channel: "email", enabled: false }, now);
  await setChannelPreference(store, actor, { channel: "push", topic: "announcement", enabled: true }, now);
  assert.equal((await channelPreferences(store, actor)).emailEnabled, false);
  await binding.prepare(`INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,published_at)
    VALUES ('news','u','news','お知らせ','内容',0,0,?)`).bind(now).run();
  assert.equal(await binding.prepare("SELECT count(*) AS n FROM notification_delivery").first("n"), 0);
  const [publication] = await pendingEventPush(store, now);
  assert.ok(await claimEventPush(store, publication, now));
  assert.deepEqual(await take(), { topic: "announcement", taskId: null });
});

test("D1 の既存端末を維持し、1時間未着手の定期タスクをプッシュ・メールで各1回配信できる", async () => {
  const binding = await mf.getD1Database("PUSH_UPGRADE");
  await migrate(binding, 0, 40);
  const exec = (sql: string) => binding.prepare(sql).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('u','A','old@example.test',0,0)");
  await exec("INSERT INTO board VALUES ('b','u',0)");
  await exec("INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','AI',0)");
  await exec("INSERT INTO push_subscription(endpoint,user_id) VALUES ('device','u')");
  await migrate(binding, 41, Infinity);
  await exec("INSERT INTO legal_acceptance SELECT 'u',kind,max(version),123 FROM legal_document GROUP BY kind");
  const store = createAppDatabase(binding);
  const slot = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
  const due = slot + 3_600_000;
  const planAt = (time: number) => saveSchedule(store, { boardId: "b", agentId: "a" }, {
    title: "朝の点検", brief: { goal: "目的", work: "作業", done: "報告" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: new Date(time + 9 * 3_600_000).getUTCHours(), minute: 0 },
  }, new Date(time));
  await planAt(slot - 3 * 3_600_000); // Already overdue before the upgrade.
  await planAt(slot);
  assert.deepEqual(await pendingSchedulePush(store, due - 1), []);
  const [job] = await pendingSchedulePush(store, due);
  assert.equal(job.job.endpoint, "device");
  assert.equal(job.job.dueAt, due);
  assert.ok(await claimSchedulePush(store, job, due));
  assert.equal(await claimSchedulePush(store, job, due), undefined);
  assert.deepEqual(await pendingSchedulePush(store, due + 60_000), []);
  const notice = await takeScheduleNotice(store, { boardId: "b", userId: "u" }, { endpoint: "device" }, due);
  assert.equal(notice.taskId, job.job.taskId);
  await exec("DELETE FROM push_subscription");
  assert.equal(await binding.prepare("SELECT COUNT(*) AS n FROM schedule_push").first("n"), 0);
  await exec("UPDATE user SET email_verified=1 WHERE id='u'");
  await setChannelPreference(store, { boardId: "b", userId: "u" }, {
    channel: "email", topic: "schedule_overdue", enabled: true,
  }, slot);
  const mails: string[] = [];
  const dispatch = () => deliverPending(store, {
    origin: "https://taka.example", authSchema: "d1", now: () => due,
    send: async mail => { mails.push(mail.to); },
  });
  await dispatch();
  await dispatch();
  assert.deepEqual(mails, ["old@example.test"]);
});

test("D1 の第2版公開で既存ユーザーと接続済みAIを停止し、本人の再同意後に復帰する", async () => {
  const previous = await mf.getD1Database("LEGAL_UPGRADE");
  await migrate(previous, 0, 39);
  await previous.prepare(
    "INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('owner','A','owner@example.test',0,0)",
  ).run();
  await previous.prepare(
    "INSERT INTO board(id,owner_id,created_at) VALUES ('legacy','owner',0)",
  ).run();
  const legal = createAppDatabase(previous);
  const first = { subject: "owner", terms: 1, privacy: 1, confirmed: ["terms", "privacy"] };
  await accept(legal, "owner", first);
  const history = await consentHistory(legal, "owner");
  const before = await Promise.all([
    legalDocument(legal, "terms"),
    legalDocument(legal, "privacy"),
  ]);
  assert.equal(await accepted(legal, { boardId: "legacy" }), true);

  await migrate(previous, 40, 40);
  assert.equal(await accepted(legal, { userId: "owner" }), false);
  assert.equal(await accepted(legal, { boardId: "legacy" }), false);
  const pending = await consentStatus(legal, "owner");
  assert.deepEqual(
    pending.map((d) => [d.kind, d.version, d.previouslyAccepted, d.acceptedAt]),
    [["terms", 2, true, null], ["privacy", 2, true, null]],
  );
  for (const original of before) {
    assert.deepEqual(await legalDocument(legal, original.kind, 1), original);
    const revised = await legalDocument(legal, original.kind);
    assert.match(revised.body, /「ハヤテに聞く」/);
    assert.match(revised.summary, /Gemini|Google/);
  }
  const revised = { ...first, terms: 2, privacy: 2 };
  await assert.rejects(accept(legal, "owner", first), { status: 409 });
  await assert.rejects(accept(legal, "owner", { ...revised, confirmed: ["terms"] }), { status: 400 });
  assert.deepEqual(await consentHistory(legal, "owner"), history);
  await accept(legal, "owner", revised);
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  assert.equal(await accepted(legal, { boardId: "legacy" }), true);
  const after = await consentHistory(legal, "owner");
  assert.equal(after.length, 4);
  assert.deepEqual(after.filter((record) => record.version === 1), history);

  const oldPrivacy = await legalDocument(legal, "privacy", 2);
  await migrate(previous, 41, 47);
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  await migrate(previous, 48, 48);
  assert.equal(await accepted(legal, { userId: "owner" }), false);
  assert.equal(await accepted(legal, { boardId: "legacy" }), false);
  assert.deepEqual((await consentStatus(legal, "owner")).map(d => [d.kind, d.version, !!d.acceptedAt]),
    [["terms", 2, true], ["privacy", 3, false]]);
  assert.deepEqual(await legalDocument(legal, "privacy", 2), oldPrivacy);
  const next = await legalDocument(legal, "privacy");
  assert.match(next.body, /質問に添付した画像/);
  assert.doesNotMatch(next.body, /添付ファイル自体は送りません/);
  await assert.rejects(accept(legal, "owner", revised), { status: 409 });
  await accept(legal, "owner", { ...revised, privacy: 3, confirmed: ["privacy"] });
  assert.equal(await accepted(legal, { boardId: "legacy" }), true);
  assert.equal((await consentHistory(legal, "owner")).length, 5);

  const oldPrivacy3 = await legalDocument(legal, "privacy", 3);
  await migrate(previous, 49, 52);
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  await migrate(previous, 53, 53);
  assert.equal(await accepted(legal, { userId: "owner" }), false);
  assert.equal(await accepted(legal, { boardId: "legacy" }), false);
  assert.deepEqual((await consentStatus(legal, "owner")).map(d => [d.kind, d.version, !!d.acceptedAt]),
    [["terms", 2, true], ["privacy", 4, false]]);
  assert.deepEqual(await legalDocument(legal, "privacy", 3), oldPrivacy3);
  const v4 = await legalDocument(legal, "privacy");
  assert.equal(v4.version, 4);
  assert.match(v4.body, /AIへの指示と変更履歴/);
  assert.match(v4.body, /外部サービス連携（GitHub）/);
  assert.match(v4.body, /Apple、Google、Mozilla/);
  assert.match(v4.body, /14日経過後に自動削除/);
  assert.match(v4.body, /OAuth許可は最長30日/);
  assert.match(v4.body, /APIキーは発行から90日間有効/);
  assert.match(v4.body, /アプリ内のお問い合わせ/);
  await assert.rejects(accept(legal, "owner", { ...revised, privacy: 3, confirmed: ["privacy"] }), { status: 409 });
  await accept(legal, "owner", { ...revised, privacy: 4, confirmed: ["privacy"] });
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  assert.equal(await accepted(legal, { boardId: "legacy" }), true);
  assert.equal((await consentHistory(legal, "owner")).length, 6);

  const oldPrivacy4 = await legalDocument(legal, "privacy", 4);
  await migrate(previous, 54, 61);
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  await migrate(previous, 62, 62);
  assert.equal(await accepted(legal, { userId: "owner" }), false);
  assert.equal(await accepted(legal, { boardId: "legacy" }), false);
  assert.deepEqual((await consentStatus(legal, "owner")).map(d => [d.kind, d.version, !!d.acceptedAt]),
    [["terms", 2, true], ["privacy", 5, false]]);
  assert.deepEqual(await legalDocument(legal, "privacy", 4), oldPrivacy4);
  const v5 = await legalDocument(legal, "privacy");
  assert.equal(v5.version, 5);
  assert.match(v5.body, /修正依頼からの「AIへの指示」の学習/);
  assert.match(v5.body, /修正依頼の返信本文/);
  await assert.rejects(accept(legal, "owner", { ...revised, privacy: 4, confirmed: ["privacy"] }), { status: 409 });
  await accept(legal, "owner", { ...revised, privacy: 5, confirmed: ["privacy"] });
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  assert.equal(await accepted(legal, { boardId: "legacy" }), true);
  assert.equal((await consentHistory(legal, "owner")).length, 7);

  const oldTerms2 = await legalDocument(legal, "terms", 2);
  const oldPrivacy5 = await legalDocument(legal, "privacy", 5);
  await migrate(previous, 63, 63);
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  await migrate(previous, 64, 64);
  assert.equal(await accepted(legal, { userId: "owner" }), false);
  assert.equal(await accepted(legal, { boardId: "legacy" }), false);
  assert.deepEqual(
    (await consentStatus(legal, "owner")).map((d) => [d.kind, d.version, !!d.acceptedAt, d.previouslyAccepted]),
    [
      ["terms", 3, false, true],
      ["privacy", 6, false, true],
    ],
  );
  assert.deepEqual(await legalDocument(legal, "terms", 2), oldTerms2);
  assert.deepEqual(await legalDocument(legal, "privacy", 5), oldPrivacy5);
  const t3 = await legalDocument(legal, "terms");
  assert.equal(t3.version, 3);
  assert.match(t3.body, /第3条の3　有料プランと利用料金/);
  assert.match(t3.body, /月額300円（税込）/);
  assert.match(t3.body, /月額500円（税込）/);
  assert.match(t3.body, /Stripe Checkout/);
  assert.match(t3.body, /Stripe Customer Portal/);
  assert.match(t3.body, /退会処理にあわせて定期課金を終了/);
  const p6 = await legalDocument(legal, "privacy");
  assert.equal(p6.version, 6);
  assert.match(p6.body, /4の6　修正依頼からの「AIへの指示」の学習/);
  assert.match(p6.body, /4の7　決済サービス連携（Stripe）/);
  assert.match(p6.body, /TAKAのサーバーには保存しません/);
  assert.match(p6.body, /サブスクリプションID/);
  assert.match(p6.body, /受信済みWebhookイベントID/);
  assert.match(p6.body, /修正依頼からの「AIへの指示」の学習設定/);
  await assert.rejects(
    accept(legal, "owner", { ...revised, privacy: 5, confirmed: ["privacy"] }),
    { status: 409 },
  );
  await assert.rejects(
    accept(legal, "owner", { subject: "owner", terms: 3, privacy: 6, confirmed: ["terms"] }),
    { status: 400 },
  );
  await accept(legal, "owner", {
    subject: "owner",
    terms: 3,
    privacy: 6,
    confirmed: ["terms", "privacy"],
  });
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  assert.equal(await accepted(legal, { boardId: "legacy" }), true);
  assert.equal((await consentHistory(legal, "owner")).length, 9);

  const oldTerms3 = await legalDocument(legal, "terms", 3);
  const oldPrivacy6 = await legalDocument(legal, "privacy", 6);
  await migrate(previous, 65, 66);
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  await migrate(previous, 67, 67);
  assert.equal(await accepted(legal, { userId: "owner" }), false);
  assert.equal(await accepted(legal, { boardId: "legacy" }), false);
  assert.deepEqual(
    (await consentStatus(legal, "owner")).map((d) => [d.kind, d.version, !!d.acceptedAt, d.previouslyAccepted]),
    [
      ["terms", 4, false, true],
      ["privacy", 7, false, true],
    ],
  );
  assert.deepEqual(await legalDocument(legal, "terms", 3), oldTerms3);
  assert.deepEqual(await legalDocument(legal, "privacy", 6), oldPrivacy6);
  const t4 = await legalDocument(legal, "terms");
  assert.equal(t4.version, 4);
  assert.match(t4.body, /通常価格 Pro：月額600円（税込）、Premium：月額1,000円（税込）/);
  assert.match(t4.body, /リリース記念特典/);
  assert.match(t4.body, /ログイン後の「プラン・お支払い」画面から手続きできます/);
  assert.match(t4.body, /返金には原則として応じられません/);
  assert.match(t4.body, /契約期間途中の解約・未利用期間・更新後の解約手続き・プランの誤選択・退会に伴う返金/);
  const p7 = await legalDocument(legal, "privacy");
  assert.equal(p7.version, 7);
  assert.match(p7.body, /4の6　修正依頼からの「AIへの指示」の学習/);
  assert.match(p7.body, /Stripe Checkout、Stripe APIおよびStripe Customer Portal/);
  assert.match(p7.body, /ログイン後の「プラン・お支払い」画面から、お支払い方法の更新は同画面の「カードを変更」/);
  await assert.rejects(
    accept(legal, "owner", { subject: "owner", terms: 3, privacy: 6, confirmed: ["terms", "privacy"] }),
    { status: 409 },
  );
  await assert.rejects(
    accept(legal, "owner", { subject: "owner", terms: 4, privacy: 7, confirmed: ["terms"] }),
    { status: 400 },
  );
  await accept(legal, "owner", {
    subject: "owner",
    terms: 4,
    privacy: 7,
    confirmed: ["terms", "privacy"],
  });
  assert.equal(await accepted(legal, { userId: "owner" }), true);
  assert.equal(await accepted(legal, { boardId: "legacy" }), true);
  assert.equal((await consentHistory(legal, "owner")).length, 11);

  await migrate(previous, 68, 75);
  await accept(legal, "owner", {
    subject: "owner", terms: 5, privacy: 8, confirmed: ["terms", "privacy"],
  });
  const oldTerms5 = await legalDocument(legal, "terms");
  const oldPrivacy8 = await legalDocument(legal, "privacy");
  const priorConsents = await consentHistory(legal, "owner");
  await migrate(previous, 76, 76);
  assert.deepEqual(await legalDocument(legal, "terms", 5), oldTerms5);
  assert.deepEqual(await legalDocument(legal, "privacy"), oldPrivacy8);
  assert.deepEqual(await consentHistory(legal, "owner"), priorConsents);
  assert.equal(await accepted(legal, { boardId: "legacy" }), false);
  assert.match((await legalDocument(legal, "terms")).body, /30%OFF.*Apex：月額4,200円/);
  await accept(legal, "owner", { subject: "owner", terms: 6, privacy: 8, confirmed: ["terms"] });
  assert.equal(await accepted(legal, { boardId: "legacy" }), true);
  assert.equal((await consentHistory(legal, "owner")).length, 14);
  const oldTerms6 = await legalDocument(legal, "terms");
  await migrate(previous, 77, 78);
  assert.deepEqual(await legalDocument(legal, "terms", 6), oldTerms6);
  assert.deepEqual(await legalDocument(legal, "privacy"), oldPrivacy8);
  assert.equal(await accepted(legal, { boardId: "legacy" }), false);
  assert.match((await legalDocument(legal, "terms")).body, /6か月間.*7か月目から通常料金/);
  await accept(legal, "owner", { subject: "owner", terms: 7, privacy: 8, confirmed: ["terms"] });
  assert.equal(await accepted(legal, { boardId: "legacy" }), true);
  assert.equal((await consentHistory(legal, "owner")).length, 15);
});

test("D1でもChrome形式のプッシュ購読を保存し、上限時は同じ端末の再試行だけ通す", async () => {
  const owner = { boardId: "one", userId: "u" };
  const secret = JSON.stringify(
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }),
  );
  const endpoint = "https://fcm.googleapis.com/wp/synthetic-d1-push";
  const save = (i: number) => configurePush(appDb, owner, secret, { endpoint: endpoint + i, enabled: true });
  try {
    for (let i = 0; i < 5; i++) assert.deepEqual(await save(i), { enabled: true });
    assert.deepEqual(await save(0), { enabled: true });
    assert.deepEqual(await configurePush(appDb, owner, secret, { endpoint: endpoint + 0, check: true }), { enabled: true });
    await assert.rejects(save(5), { status: 409, code: "PUSH_DEVICE_LIMIT" });
  } finally {
    await run("DELETE FROM push_subscription WHERE user_id = ? AND endpoint LIKE ?", owner.userId, endpoint + "%");
  }
});

test("D1 上で Better Auth が確認コードを照合しセッションを発行する", async () => {
  let otp = "";
  const auth = betterAuth({
    secret: crypto.randomUUID() + crypto.randomUUID(),
    baseURL: "https://taka.example",
    database: createAuthAdapter(appDb),
    rateLimit: { enabled: true, storage: "database" },
    plugins: [
      emailOTP({
        storeOTP: "hashed",
        async sendVerificationOTP(message) {
          otp = message.otp;
        },
      }),
      passkey(),
    ],
  });
  const email = "otp@example.test";
  await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
  assert.match(otp, /^\d{6}$/);
  const result = await auth.api.signInEmailOTP({ body: { email, otp } });
  assert.equal(result.user.emailVerified, true);
  const session = await appDb.query.session.findFirst();
  assert.equal(session?.userId, result.user.id);
  assert.ok(session?.expiresAt instanceof Date);
});

function single(id: string, agent = "a", project: string | null = null) {
  return run(
    "INSERT INTO task(id,board_id,created_by,project_id,title,description,created_at) VALUES (?,'one',?,?,'レビュー','対象を確認',0)",
    id,
    agent,
    project,
  );
}
type EventKind = (typeof taskEvent.$inferInsert)["kind"];
function append(
  task: string,
  sequence: number,
  kind: EventKind,
  actor: string,
  {
    id = crypto.randomUUID() as string,
    time = sequence,
    body = kind === "claim" ? null : "報告",
    question = null as string | null,
  } = {},
) {
  return run(
    `INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id,user_id,question_id,body)
    VALUES (?,?,?,?,?,?,?,?,?)`,
    id,
    task,
    sequence,
    kind,
    time,
    kind === "reply" ? null : actor,
    kind === "reply" ? actor : null,
    question,
    body,
  );
}
async function state(id: string) {
  return query(
    "SELECT status,assignee_id,version,latest_kind FROM task_state WHERE task_id=?",
    id,
  ).first();
}
const invalid = /invalid task transition/;
test("所有者・タグ・登録者・担当の境界を守る", async () => {
  await assert.rejects(run("INSERT INTO board VALUES ('dup','u',0)"), /UNIQUE/);
  await run(
    "INSERT INTO project(id,board_id,name,color,created_at) VALUES ('x','two','taka','#1455AA',0)",
  );
  await assert.rejects(single("bad", "a", "x"), /FOREIGN KEY/);
  await assert.rejects(single("bad", "c"), /FOREIGN KEY/);
  await single("private");
  await assert.rejects(
    run("UPDATE agent SET board_id='two' WHERE id='a'"),
    /cannot move/,
  );
  assert.deepEqual(await claimableTasks(appDb, "c", new Date(1)), []);
  assert.equal(
    (await claimableTasks(appDb, "a", new Date(1)))[0]?.taskId,
    "private",
  );
  await assert.rejects(append("private", 1, "claim", "c"), invalid);
  await run(
    "INSERT INTO user_restriction(user_id,kind,since) VALUES ('u','suspended',1)",
  );
  assert.deepEqual(await claimableTasks(appDb, "a", new Date(1)), []);
  await assert.rejects(append("private", 1, "claim", "a"), invalid);
  await run("DELETE FROM user_restriction WHERE user_id='u'");
  await run("UPDATE agent SET disabled_at=1 WHERE id='b'");
  assert.deepEqual(await claimableTasks(appDb, "b", new Date(1)), []);
  await assert.rejects(append("private", 1, "claim", "b"), invalid);
  await run("UPDATE agent SET disabled_at=NULL WHERE id='b'");
  assert.equal((await state("private"))?.status, "pending");
});

test("同名の2エージェントが競合しても担当は1つに決まる", async () => {
  await single("race");
  const results = await Promise.allSettled(
    ["a", "b"].map((a) => append("race", 1, "claim", a)),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const winner = results[0].status === "fulfilled" ? "a" : "b";
  assert.equal((await state("race"))?.assignee_id, winner);
  await assert.rejects(
    append("race", 2, "complete", winner === "a" ? "b" : "a"),
    invalid,
  );
  await append("race", 2, "progress", winner);
  await append("race", 3, "progress", winner);
  assert.equal((await state("race"))?.version, 3);
});

test("連番の飛びと時刻の逆転を拒否し、同時刻の再試行を正しい順序で記録する", async () => {
  await single("order");
  await append("order", 1, "claim", "a", { time: 100 });
  await assert.rejects(
    append("order", 3, "progress", "a", { time: 101 }),
    invalid,
  );
  await assert.rejects(
    append("order", 2, "progress", "a", { time: 99 }),
    invalid,
  );
  assert.equal((await state("order"))?.version, 1);
  await append("order", 2, "progress", "a", { time: 100 });
  assert.equal((await state("order"))?.version, 2);
});

test("質問・返信・再開は別の出来事。古い質問、二重送信、横取りで履歴が変わらない", async () => {
  await single("chat");
  await append("chat", 1, "claim", "b");
  await append("chat", 2, "question", "b", { id: "q1" });
  const todo = async () =>
    (await unansweredQuestions(appDb, "u"))[0]?.questionId;
  assert.deepEqual(await unansweredQuestions(appDb, "v"), []);
  assert.equal(await todo(), "q1");
  await assert.rejects(append("chat", 3, "resume", "b"), invalid);
  await assert.rejects(
    append("chat", 3, "reply", "v", { question: "q1" }),
    invalid,
  );
  await assert.rejects(
    append("chat", 3, "reply", "u", { question: "q1", body: " \t　\n" }),
    /CHECK/,
  );
  await append("chat", 3, "reply", "u", { question: "q1", body: "除外して" });
  assert.equal(await todo(), undefined);
  assert.equal((await state("chat"))?.status, "waiting_for_input");
  assert.deepEqual(
    await query(
      "SELECT user_id, occurred_at, body FROM task_event WHERE question_id=?",
      "q1",
    ).first(),
    { user_id: "u", occurred_at: 3, body: "除外して" },
  );
  await assert.rejects(
    append("chat", 4, "reply", "u", { question: "q1" }),
    invalid,
  );
  await assert.rejects(append("chat", 4, "complete", "b"), invalid);
  await append("chat", 4, "resume", "b");
  await append("chat", 5, "question", "b", { id: "q2" });
  await assert.rejects(
    append("chat", 6, "reply", "u", { question: "q1" }),
    invalid,
  );
  await append("chat", 6, "reply", "u", { question: "q2" });
  await append("chat", 7, "resume", "b");
  await append("chat", 8, "complete", "b");
  assert.equal((await state("chat"))?.status, "completed");
  await assert.rejects(append("chat", 9, "progress", "b"), invalid);
  await assert.rejects(
    run("UPDATE task_event SET body='改変' WHERE id='q1'"),
    /append only/,
  );
  await assert.rejects(
    run("DELETE FROM task_event WHERE id='q1'"),
    /append only/,
  );
  assert.equal((await state("chat"))?.version, 8);
});

test("日次生成の再試行・予定時刻・停止と再開・同じ回の再利用", async () => {
  const hour = 3_600_000;
  await run(
    "INSERT INTO schedule(id,board_id,created_by,created_at) VALUES ('s','one','a',0)",
  );
  const revision = (at: number, enabled: number, frequency = "hourly") =>
    run(
      `
    INSERT INTO schedule_revision(schedule_id,effective_at,board_id,changed_by,enabled,title,description,time_zone,frequency,minute)
    VALUES('s',?,'one','a',?,'毎時レビュー','','Asia/Tokyo',?,0)`,
      at,
      enabled,
      frequency,
    );
  await assert.rejects(revision(0, 1, "half_hourly"), /CHECK/);
  await assert.rejects(revision(0, 1, "daily"), /CHECK/);
  await revision(0, 1);
  const day = () =>
    db.batch(
      Array.from({ length: 24 }, (_, i) =>
        query(
          `
    INSERT INTO task(id,board_id,title,description,created_at,schedule_id,revision_at,scheduled_at)
    VALUES(?,'one','レビュー','',0,'s',0,?)
    ON CONFLICT(schedule_id,scheduled_at) DO NOTHING`,
          crypto.randomUUID(),
          i * hour,
        ),
      ),
    );
  await day();
  await day();
  assert.equal(
    await query("SELECT count(*) FROM task WHERE schedule_id='s'").first(
      "count(*)",
    ),
    24,
  );
  const slot = async (h: number) =>
    String(
      await query(
        "SELECT id FROM task WHERE schedule_id='s' AND scheduled_at=?",
        h * hour,
      ).first("id"),
    );
  const ten = await slot(10),
    eleven = await slot(11),
    twelve = await slot(12);
  const available = async (time: number) =>
    (await claimableTasks(appDb, "a", new Date(time))).some(
      (t) => t.taskId === ten,
    );
  assert.equal(await available(10 * hour - 1), false);
  assert.equal(await available(10 * hour), true);
  await assert.rejects(
    append(ten, 1, "claim", "a", { time: 10 * hour - 1 }),
    invalid,
  );
  await append(ten, 1, "claim", "a", { time: 10 * hour });
  await revision(10.5 * hour, 0);
  await assert.rejects(
    append(await slot(9), 1, "claim", "a", { time: 11 * hour }),
    invalid,
  );
  await append(ten, 2, "complete", "a", { time: 11 * hour });
  await revision(11.5 * hour, 1);
  await assert.rejects(
    append(eleven, 1, "claim", "a", { time: 12 * hour }),
    invalid,
  );
  await assert.rejects(
    append(twelve, 1, "claim", "a", { time: 12 * hour }),
    invalid,
  );
  await run("UPDATE task SET revision_at=? WHERE id=?", 11.5 * hour, twelve);
  await append(twelve, 1, "claim", "a", { time: 12 * hour });
  assert.equal((await state(ten))?.status, "completed");
  await assert.rejects(
    run("UPDATE task SET scheduled_at=? WHERE id=?", 25 * hour, ten),
    /immutable/,
  );
  await assert.rejects(
    run("UPDATE schedule_revision SET enabled=1 WHERE enabled=0"),
    /append only/,
  );
  assert.deepEqual((await query("PRAGMA foreign_key_check").all()).results, []);
});

test("D1 のボードは最新の進捗、詳細はすべての報告を返す", async () => {
  const actor = { boardId: "two", agentId: "c" };
  const { id } = await writeTask(appDb, actor, { title: "レビュー" });
  await recordEvent(appDb, actor, id, "claim", { assignedOnly: false });
  await writeTask(appDb, actor, { description: "対象の変更" }, id);
  await recordEvent(appDb, actor, id, "progress", {
    version: 1,
    message: "4 件",
  });
  await recordEvent(appDb, actor, id, "progress", {
    version: 2,
    message: "8 件",
  });
  const human = { boardId: "two", userId: "v" };
  const snapshot = await boardSnapshot(appDb, human);
  assert.equal(snapshot.tasks.find((t) => t.id === id)?.message, "8 件");
  const item = await detail(appDb, human, id);
  assert.equal(item.description, "対象の変更");
  assert.deepEqual(
    item.events.map((e) => e.body),
    [null, "4 件", "8 件"],
  );
});

test("D1 の認証済みボードは同じデータを1往復で取得する", async () => {
  const owner = { boardId: "one", userId: "u" };
  const worker = { boardId: "one", agentId: "perf-reader" };
  const now = Date.now();
  const oauthUntil = now + 120_000, keyUntil = now + 240_000;
  const oauthSeen = now - 5_000, keySeen = now - 9_000;
  await run("INSERT INTO agent(id,board_id,name,created_at) VALUES (?,?,?,?)",
    worker.agentId, owner.boardId, "架空の性能測定AI", now);
  await run("INSERT INTO agent_credential(id,agent_id,token_hash,created_at,expires_at,last_used_at) VALUES (?,?,?,?,?,?)",
    worker.agentId, worker.agentId, "c".repeat(64), now, keyUntil, keySeen);
  await run("INSERT INTO mcp_grant(id,agent_id,client_hash,client_name,access_hash,access_until,refresh_hash,expires_at,last_used_at) VALUES (?,?,?,?,?,?,?,?,?)",
    "perf-grant", worker.agentId, "fixture-client", "架空の接続先", "fixture-access",
    oauthUntil, "fixture-refresh", oauthUntil, oauthSeen);
  await run("INSERT INTO project(id,board_id,name,color,created_at) VALUES (?,?,?,?,?)",
    "perf-project", owner.boardId, "架空の性能測定プロジェクト", "#214678", now);
  const answered = await writeTask(appDb, worker, { title: "許可の履歴", projectId: "perf-project" });
  await recordEvent(appDb, worker, answered.id, "claim", { assignedOnly: false });
  const question = await recordEvent(appDb, worker, answered.id, "questions", {
    version: 1, message: "この架空の作業を進めますか？", questionType: "permission",
  });
  await recordEvent(appDb, owner, answered.id, "replies", {
    questionId: question.latestEventId, version: 2, permissionDecision: "allow", message: "架空の回答",
  });
  const waiting = await writeTask(appDb, worker, { title: "あとで確認する架空の作業" });
  await recordEvent(appDb, worker, waiting.id, "claim", { assignedOnly: false });
  await recordEvent(appDb, worker, waiting.id, "progress", { version: 1, message: "架空の中間報告" });
  const deferred = await recordEvent(appDb, worker, waiting.id, "questions", {
    version: 2, message: "ここまでで問題ないですか？",
  });
  const until = now + 120_000;
  await snoozeQuestion(appDb, owner, { questionId: deferred.latestEventId, until });

  // Observe calls to the real Miniflare D1 binding, not ORM method calls
  // (each local SQL statement in a batch still counts as a statement).
  let calls = 0, statements = 0, failNextBatch = false;
  const batches: number[] = [];
  const proxyStatements = new WeakMap<object, ReturnType<TestDB["prepare"]>>();
  const delay = process.env.TAKA_BOARD_PERF === "1" ? 8 : 0;
  const wait = () => delay && new Promise(resolve => setTimeout(resolve, delay));
  const wrap = (stmt: ReturnType<TestDB["prepare"]>) => {
    const proxy: typeof stmt = new Proxy(stmt, {
      get(target, name) {
        if (name === "bind") return (...parameters: unknown[]) => wrap(target.bind(...parameters));
        if (name === "run" || name === "all" || name === "first" || name === "raw")
          return async (...parameters: unknown[]) => {
            calls++;
            statements++;
            await wait();
            return Reflect.apply(target[name], target, parameters);
          };
        return Reflect.get(target, name, target);
      },
    });
    proxyStatements.set(proxy, stmt);
    return proxy;
  };
  const binding = new Proxy(db, {
    get(target, name) {
      if (name === "prepare") return (statement: string) => wrap(target.prepare(statement));
      if (name === "batch") return async (prepared: ReturnType<TestDB["prepare"]>[]) => {
        calls++;
        statements += prepared.length;
        batches.push(prepared.length);
        await wait();
        if (failNextBatch) {
          failNextBatch = false;
          throw new Error("架空のD1読み取り失敗");
        }
        return target.batch(prepared.map(statement => proxyStatements.get(statement) ?? statement));
      };
      return Reflect.get(target, name, target);
    },
  });
  const measured = createAppDatabase(binding);
  const started = performance.now();
  const snap = await boardSnapshot(measured, owner);
  if (delay) console.log(JSON.stringify({ calls, statements, batches, delayPerCallMs: delay,
    elapsedMs: Math.round(performance.now() - started) }));

  assert.equal(snap.tasks.find(t => t.id === answered.id)?.projectName, "架空の性能測定プロジェクト");
  assert.equal(snap.projects.find(p => p.id === "perf-project")?.name, "架空の性能測定プロジェクト");
  const reply = snap.replies.find(r => r.taskId === answered.id);
  assert.equal(reply?.question, "この架空の作業を進めますか？");
  assert.equal(reply?.body, "架空の回答");
  assert.equal(reply?.permissionDecision, "allow");
  assert.ok(reply?.askedAt instanceof Date);
  assert.equal(snap.reports.find(r => r.taskId === waiting.id)?.body, "架空の中間報告");
  assert.equal(snap.snoozed.find(s => s.questionId === deferred.latestEventId)?.until.getTime(), until);
  const agent = snap.agents.find(a => a.id === worker.agentId);
  assert.equal(agent?.oauthExpiresAt?.getTime(), oauthUntil);
  assert.equal(agent?.expiresAt?.getTime(), keyUntil);
  assert.equal(agent?.oauthUsedAt?.getTime(), oauthSeen);
  assert.equal(agent?.lastUsedAt?.getTime(), keySeen);
  assert.equal(agent?.lastSeenAt?.getTime(), oauthSeen);
  assert.equal(agent?.recentlyActive, true);
  assert.ok(Array.isArray(snap.schedules));
  assert.ok(Array.isArray(snap.todoNotices));
  assert.deepEqual(snap.liveVoicePolicy, { maxDurationSec: 180, monthlyLimitSec: 180, usedSec: 0, remainingSec: 180 });
  assert.deepEqual({ calls, statements, batches }, { calls: 1, statements: 12, batches: [12] });

  const other = await boardSnapshot(measured, { boardId: "two", userId: "v" });
  assert.ok(!other.tasks.some(t => [answered.id, waiting.id].includes(t.id)));
  assert.ok(!other.projects.some(p => p.id === "perf-project"));
  assert.ok(!other.agents.some(a => a.id === worker.agentId));
  assert.ok(!other.replies.some(r => r.taskId === answered.id));
  const callsBeforeRejection = calls;
  await assert.rejects(boardSnapshot(measured, worker), { status: 403 });
  assert.equal(calls, callsBeforeRejection);
  failNextBatch = true;
  await assert.rejects(boardSnapshot(measured, owner), /架空のD1読み取り失敗/);
  const retry = await boardSnapshot(measured, owner);
  assert.equal(retry.replies.find(r => r.taskId === answered.id)?.body, "架空の回答");
});

test("D1 で毎日の同じ回を再生成しても1件。変更後もIDを保持する", async () => {
  const actor = { boardId: "two", agentId: "c" };
  const now = new Date("2025-01-01T00:00:00+09:00");
  const daily = await saveSchedule(
    appDb,
    actor,
    {
      title: "朝のレビュー",
      brief: { goal: "運用を確認", work: "前回からの変更を確認する", done: "結果を報告する" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
    },
    now,
  );
  const runs = async () =>
    (
      await query(
        "SELECT id,title FROM task WHERE schedule_id=? ORDER BY scheduled_at",
        daily.id,
      ).all()
    ).results;
  const first = await runs();
  assert.equal(first.length, 1);
  await saveSchedule(
    appDb,
    actor,
    { schedule_id: daily.id, version: daily.version, title: "改訂" },
    new Date(now.getTime() + 1),
  );
  assert.deepEqual(await runs(), [{ id: first[0].id, title: "改訂" }]);
  await generateDay(appDb, "2025-01-02");
  const retry = await generateDay(appDb, "2025-01-02");
  assert.equal(retry.written, 0);
  const both = await runs();
  assert.equal(both.length, 2);
  assert.notEqual(both[0].id, both[1].id);
  for (const run of both) {
    const pending = await detail(appDb, actor, String(run.id));
    assert.equal(pending.assignedAgentId, actor.agentId);
    assert.equal(pending.isAssignedToMe, true);
  }
  const started = await recordEvent(appDb, actor, String(both[0].id), "claim", { assignedOnly: true });
  assert.equal(started.isAssignee, true);
  const firstNumber = await query("SELECT number FROM task_number WHERE task_id=?", String(both[0].id)).first<number>("number");
  const nextNumber = await query("SELECT number FROM task_number WHERE task_id=?", String(both[1].id)).first<number>("number");
  assert.ok(firstNumber && nextNumber && nextNumber > firstNumber);
});

test("D1 schedule sweep isolates failed batches across boards and resumes bounded pages", async () => {
  const binding = await mf.getD1Database("SCHEDULE_SWEEP");
  await migrate(binding, 0, Infinity);
  const sweep = createAppDatabase(binding);
  const exec = (statement: string, ...args: (string | number | null)[]) =>
    binding.prepare(statement).bind(...args).run();
  const date = "2025-02-05";
  const start = Date.parse(date + "T00:00:00+09:00");
  for (const suffix of ["one", "two", "restricted"]) {
    await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES (?,?,?,0,0)", suffix, suffix, suffix + "@sweep.example");
    await exec("INSERT INTO board(id,owner_id,created_at) VALUES (?,?,0)", suffix, suffix);
    await exec("INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES (?,'pro','premium',0)", suffix);
    await exec("INSERT INTO agent(id,board_id,name,created_at) VALUES (?,?,?,0)", suffix, suffix, suffix);
  }
  await exec("INSERT INTO user_restriction(user_id,kind,since) VALUES ('restricted','suspended',1)");
  const ids = Array.from({ length: 18 }, (_, i) => "schedule-" + String(i).padStart(2, "0"));
  for (const [index, id] of [...ids, "stopped", "unavailable"].entries()) {
    const owner = index === 0 ? "one" : id === "unavailable" ? "restricted" : "two";
    await exec("INSERT INTO schedule(id,board_id,created_by,created_at) VALUES (?,?,?,0)", id, owner, owner);
    await exec(`INSERT INTO schedule_revision(schedule_id,effective_at,board_id,changed_by,enabled,title,description,time_zone,frequency,minute,hour,iso_weekday)
      VALUES (?,0,?,?,?,?,'synthetic body','Asia/Tokyo',?,0,?,NULL)`,
      id, owner, owner, id === "stopped" ? 0 : 1, id,
      index === 0 ? "hourly" : "daily", index === 0 ? null : 0);
  }
  await exec(`CREATE TRIGGER simulate_schedule_write_failure BEFORE INSERT ON task
    WHEN NEW.schedule_id='schedule-00' AND NEW.scheduled_at > ${start}
    BEGIN SELECT RAISE(ABORT, 'private simulated database incident'); END`);
  const first = await generateDay(sweep, date, new Date(start));
  assert.deepEqual(first, { date, written: 15, failed: 1, nextCursor: ids[15] });
  const read = async () => (await binding.prepare(
    "SELECT id,board_id,schedule_id,scheduled_at FROM task ORDER BY schedule_id,scheduled_at",
  ).all()).results;
  const one = await read();
  assert.equal(one.length, 15);
  assert.ok(one.every((row) => row.board_id === "two" && row.scheduled_at === start));
  assert.deepEqual(await generateDay(sweep, date, new Date(start), first.nextCursor!), {
    date, written: 2, failed: 0, nextCursor: null,
  });
  const good = await read();
  assert.deepEqual(good.map((row) => row.schedule_id), ids.slice(1));
  await exec("DROP TRIGGER simulate_schedule_write_failure");
  const retry = await generateDay(sweep, date, new Date(start));
  assert.deepEqual(retry, { date, written: 24, failed: 0, nextCursor: ids[15] });
  assert.deepEqual(await generateDay(sweep, date, new Date(start), retry.nextCursor!), {
    date, written: 0, failed: 0, nextCursor: null,
  });
  const all = await read();
  assert.deepEqual(all.slice(24), good);
  assert.equal(all[0].scheduled_at, start);
  assert.equal(all[23].scheduled_at, start + 23 * 3600000);

  // Suspend after the first schedule's history has been read but before its
  // atomic slot writes. That board must not acquire tasks for the second day.
  let suspended = false;
  const beforeBatch: typeof sweep.batch = async (batch) => {
    if (!suspended) {
      suspended = true;
      await exec("INSERT INTO user_restriction(user_id,kind,since) VALUES ('one','suspended',?)", start);
    }
    return sweep.batch(batch);
  };
  const duringSuspension = await generateDay({
    select: sweep.select.bind(sweep),
    insert: sweep.insert.bind(sweep),
    batch: beforeBatch,
  } as typeof sweep, "2025-02-06", new Date(start + 86400000));
  assert.deepEqual(duringSuspension, { date: "2025-02-06", written: 15, failed: 1, nextCursor: ids[15] });
  const secondDay = (await read()).filter((row) => Number(row.scheduled_at) >= start + 86400000);
  assert.equal(secondDay.length, 15);
  assert.ok(secondDay.every((row) => row.board_id === "two"));
});

test("D1 の確認済みユーザーの通知を配信し、同じイベントの重複登録を拒否する", async () => {
  const actor = { boardId: "two", agentId: "c" };
  const task = await writeTask(appDb, actor, { title: "メール確認" });
  await recordEvent(appDb, actor, task.id, "claim", { assignedOnly: false });
  const q = await recordEvent(appDb, actor, task.id, "questions", {
    version: 1,
    message: "対象は？",
    replyOptions: ["全件", "先月分"],
  });
  assert.deepEqual(q.replyOptions, ["全件", "先月分"]);
  await assert.rejects(
    run(
      "INSERT INTO notification_delivery(id,user_id,topic,event_id,next_attempt_at) VALUES('dup','v','question',?,0)",
      q.latestEventId!,
    ),
    /UNIQUE/,
  );
  await assert.rejects(
    run(
      "INSERT INTO notification_delivery(id,user_id,topic,next_attempt_at) VALUES('bad','v','question',0)",
    ),
    /CHECK/,
  );
  await run("UPDATE user SET email_verified=1 WHERE id='v'");
  const recipients: string[] = [];
  let now = Date.now() + 60_000;
  let rejected = false;
  const dispatch = (): Promise<unknown> =>
    deliverPending(appDb, {
      now: () => now,
      origin: "https://taka.example",
      authSchema: "d1",
      send: async (mail) => {
        if (!mail.text.includes(task.id)) return;
        if (!rejected) {
          rejected = true;
          throw Error("temporary failure");
        }
        recipients.push(mail.to);
        // Another Cron tick after the original claim has expired.
        if (recipients.length === 1) {
          now += 60_000;
          await dispatch();
        }
      },
    });
  for (let i = 0; i < 3; i++) {
    await dispatch();
    now += 60_000;
  }
  assert.ok(rejected);
  assert.deepEqual(recipients, ["b@example.test"]);
});

test("D1 で運営権限、監査と停止処理を一括確定し、古い版の操作を拒否する", async () => {
  const { identify, change } = await import(
    "../../src/server/admin/service.ts"
  );
  const { dashboard, readPage } = await import(
    "../../src/server/admin/read.ts"
  );
  await run("UPDATE user SET email_verified=1 WHERE id IN ('u','v')");
  const admin = (await identify(appDb, "v", "b@example.test"))!;
  assert.equal(admin.role, "admin");
  const user = await query(
    "SELECT id FROM user WHERE email='otp@example.test'",
  ).first<{ id: string }>();
  assert.ok(user);
  const sessions = () =>
    query("SELECT id FROM session WHERE user_id=?", user.id).first();
  assert.ok(await sessions());
  const suspend = { action: "suspend", id: user.id, reason: "確認中" };
  await change(appDb, admin, suspend);
  assert.equal(await sessions(), null);
  await assert.rejects(change(appDb, admin, suspend), { status: 409 });
  const logs = await readPage(
    appDb,
    new URLSearchParams("section=logs&filter=audit"),
  );
  assert.ok(Array.isArray(logs));
  assert.equal(logs.length, 2);
  assert.equal((await dashboard(appDb)).series[0].at(-1), 3);
  await change(appDb, admin, {
    action: "add",
    email: "a@example.test",
    role: "editor",
  });
  const editor = (await identify(appDb, "u"))!;
  await run("UPDATE operator SET role='viewer' WHERE user_id='u'");
  await assert.rejects(
    change(appDb, editor, {
      action: "notice",
      title: "告知",
      body: "本文",
      category: "news",
      status: "draft",
    }),
    { status: 409 },
  );
  assert.equal(
    await query("SELECT id FROM announcement WHERE author_id='u'").first(),
    null,
  );
});

test("既存の D1 を最新版に移行して履歴・通知・制約を保ち、Web 依頼を引き受ける", async () => {
  const upgrade = await mf.getD1Database("UPGRADE");
  await migrate(upgrade, 0, 3);
  await upgrade.batch(
    [
      "INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('owner','User','example@example.test',0,0)",
      "INSERT INTO board VALUES ('board','owner',0)",
      "INSERT INTO agent(id,board_id,name,created_at) VALUES ('agent','board','AI',0)",
      "INSERT INTO task(id,board_id,title,description,created_at,created_by) VALUES ('old','board','既存','変更しない',0,'agent')",
      "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES ('first','old',1,'claim',1,'agent')",
      "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id,body) VALUES ('second','old',2,'question',2,'agent','対象は？')",
    ].map((s) => upgrade.prepare(s)),
  );
  await migrate(upgrade, 4, Infinity);
  const database = createAppDatabase(upgrade);
  const human = { userId: "owner", boardId: "board" };
  const ai = { agentId: "agent", boardId: "board" };
  const existing = await detail(database, human, "old");
  assert.equal(existing.title, "既存");
  assert.equal(existing.priority, "normal");
  assert.deepEqual(existing.dependencyIds, []);
  assert.equal(existing.requestUpdatedAt, null);
  assert.equal(existing.events.length, 2);
  assert.equal(existing.replyOptions, null);
  assert.equal(
    await upgrade
      .prepare("SELECT event_id FROM notification_delivery")
      .first("event_id"),
    "second",
  );
  assert.equal(await upgrade.prepare("PRAGMA foreign_key_check").first(), null);
  await assert.rejects(
    upgrade.prepare("UPDATE task SET created_at=99").run(),
    /immutable task origin/,
  );
  await recordEvent(database, human, "old", "replies", {
    version: 2,
    questionId: "second",
    message: "すべて",
  });
  const input = { title: "新しい依頼", requestId: crypto.randomUUID() };
  const request = await saveRequest(database, human, input);
  assert.equal((await saveRequest(database, human, input)).id, request.id);
  const edit = {
    title: "変更後",
    requestVersion: request.requestUpdatedAt!.getTime(),
  };
  const edited = await saveRequest(database, human, edit, request.id);
  await assert.rejects(saveRequest(database, human, edit, request.id), {
    status: 409,
  });
  const claimed = await recordEvent(database, ai, edited.id, "claim", { assignedOnly: false });
  assert.equal(claimed.title, edit.title);
  assert.equal(claimed.agentId, "agent");
  await assert.rejects(
    saveRequest(
      database,
      human,
      { ...edit, requestVersion: edited.requestUpdatedAt!.getTime() },
      request.id,
    ),
    { status: 409 },
  );
});

test("D1 で先行タスクと階層を一括検証し、中止・再実行後も履歴を保持", async () => {
  const actor = { boardId: "one", agentId: "a" };
  const owner = { boardId: "one", userId: "u" };
  const parent = await writeTask(appDb, actor, { title: "親" });
  const before = await writeTask(appDb, actor, { title: "先行" });
  const child = await writeTask(appDb, actor, {
    title: "子",
    parentId: parent.id,
    dependencyIds: [before.id],
  });
  assert.deepEqual(child.blockedBy, [before.id]);
  await assert.rejects(
    writeTask(appDb, actor, { dependencyIds: [parent.id] }, before.id),
    (e) => taskErrorStatus(e) === 400,
  );
  await assert.rejects(
    append(child.id, 1, "claim", "a", { time: Date.now() }),
    /invalid task transition/,
  );
  const stopped = await controlTask(appDb, owner, child.id, "cancel", {
    version: 0,
  });
  assert.equal(stopped.status, "cancelled");
  const retry = await controlTask(appDb, owner, child.id, "retry", {
    version: 0,
  });
  assert.deepEqual(retry.blockedBy, [before.id]);
  assert.equal((await detail(appDb, actor, child.id)).retryId, retry.id);
});

test("D1 0075 は受付の振り分け権限を引き継がず、子タスクの担当変更を個別に許可・取消できる", async () => {
  const binding = await mf.getD1Database("STEP_PERMISSION_UPGRADE");
  await migrate(binding, 0, 74);
  const exec = (sql: string) => binding.prepare(sql).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('u','A','steps@example.test',0,0)");
  await exec("INSERT INTO board(id,owner_id,created_at) VALUES ('b','u',0)");
  await exec("INSERT INTO agent(id,board_id,name,created_at,route_intake) VALUES ('a','b','集計',0,1),('c','b','検算',0,0)");
  await migrate(binding, 75, Infinity);
  assert.equal(await binding.prepare("SELECT sum(assign_schedule_steps) AS n FROM agent").first("n"), 0);
  await assert.rejects(exec("UPDATE agent SET assign_schedule_steps = 2 WHERE id = 'a'"), /CHECK constraint failed/);

  const store = createAppDatabase(binding);
  const owner = { boardId: "b", userId: "u" };
  const actor = { boardId: "b", agentId: "a" };
  const permit = (assignScheduleSteps: boolean) =>
    manage(store, owner, ["agents", actor.agentId], "PATCH", { assignScheduleSteps });
  const input = {
    title: "朝の集計", brief: { goal: "売上の確認", work: "集計する", done: "結果を共有" },
    time_zone: "Asia/Tokyo", rule: { frequency: "daily" as const, hour: 9, minute: 0 },
    workflow: { overlap: "serial" as const, depends_on: [], steps: ["検算"], step_agent_ids: ["c"] },
  };
  const now = new Date("2025-01-01T00:00:00+09:00");
  await assert.rejects(saveSchedule(store, actor, input, now), { status: 403 });
  await permit(true);
  assert.deepEqual(await listScheduleStepCandidates(store, actor), [{ id: "c", name: "検算" }]);
  const plan = await saveSchedule(store, actor, input, now);
  assert.deepEqual(plan.workflow, input.workflow);
  await permit(false);
  assert.equal(await listScheduleStepCandidates(store, actor), undefined);
  await assert.rejects(saveSchedule(store, actor, {
    schedule_id: plan.id, version: plan.version, workflow: { ...input.workflow, step_agent_ids: [null] },
  }, new Date(+now + 1)), { status: 403 });
  assert.equal(await binding.prepare("SELECT route_intake FROM agent WHERE id='a'").first("route_intake"), 1);

  // Cancelling an existing run must also close its delegated step, without
  // granting permission to change the step assignment on future runs.
  const runId = await binding.prepare("SELECT id FROM task WHERE schedule_id = ?").bind(plan.id).first<string>("id");
  assert.ok(runId);
  const due = new Date(+now + 9 * 3_600_000);
  await recordEvent(store, actor, runId, "claim", {}, undefined, due);
  const parent = await detail(store, actor, runId);
  const [step] = parent.childIds;
  assert.equal((await detail(store, actor, step)).assignedAgentId, "c");
  const result = await cancelScheduledRun(store, actor, runId, parent.version, parent.assignmentVersion, due);
  assert.equal(result.cancelledSubtaskCount, 1);
  assert.equal((await detail(store, actor, step)).status, "cancelled");
  assert.equal((await detail(store, actor, runId)).status, "cancelled");
  assert.equal(await listScheduleStepCandidates(store, actor), undefined);
});

test("D1 0080 は既存タスクの step_start_at を NULL に保ち、工程の相対開始時刻を適用する", async () => {
  const binding = await mf.getD1Database("STEP_START_UPGRADE");
  await migrate(binding, 0, 79);
  const exec = (sql: string) => binding.prepare(sql).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('u','A','step-start@example.test',0,0)");
  await exec("INSERT INTO board(id,owner_id,created_at) VALUES ('b','u',0)");
  await exec("INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','実行AI',0)");
  await exec("INSERT INTO task(id,board_id,title,description,created_at,created_by,assigned_agent_id) VALUES ('existing','b','既存','',1,'a','a')");
  await migrate(binding, 80, Infinity);
  assert.equal(await binding.prepare("SELECT step_start_at FROM task WHERE id='existing'").first("step_start_at"), null);

  const store = createAppDatabase(binding);
  const ai = { boardId: "b", agentId: "a" };
  const baseDay = Date.parse("2025-05-01T00:00:00+09:00");
  const atHour = (h: number) => new Date(baseDay + h * 3_600_000);
  const plan = await saveSchedule(store, ai, {
    title: "夜間処理",
    brief: { goal: "翌朝まで段階処理する", work: "2工程を実行", done: "報告する" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 19, minute: 0 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["準備", "翌朝報告"],
      step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
    },
  }, atHour(10));
  const runId = (await binding.prepare("SELECT id FROM task WHERE schedule_id = ?").bind(plan.id).first<{ id: string }>())!.id;
  await recordEvent(store, ai, runId, "claim", {}, undefined, atHour(19));
  const step1 = (await binding.prepare("SELECT id, step_start_at FROM task WHERE parent_id = ? AND flow_step = 0").bind(runId).first<{ id: string; step_start_at: number | null }>())!;
  assert.equal(step1.step_start_at, null);
  await recordEvent(store, ai, step1.id, "claim", {}, undefined, atHour(19.1));
  await recordEvent(store, ai, step1.id, "complete", { version: 1, message: "準備済み" }, undefined, atHour(19.2));
  const step2 = (await binding.prepare("SELECT id, step_start_at FROM task WHERE parent_id = ? AND flow_step = 1").bind(runId).first<{ id: string; step_start_at: number | null }>())!;
  const expectedStart = Date.parse("2025-05-02T09:00:00+09:00");
  assert.equal(step2.step_start_at, expectedStart);
  await assert.rejects(recordEvent(store, ai, step2.id, "claim", {}, undefined, new Date(expectedStart - 1)), { status: 409 });
  const claimed = await recordEvent(store, ai, step2.id, "claim", {}, undefined, new Date(expectedStart));
  assert.equal(claimed.status, "in_progress");
});

test("D1 0084 は既存タスクを保持し、プロジェクトをまたぐタグと重複を拒否する", async () => {
  const binding = await mf.getD1Database("TAG_UPGRADE");
  await migrate(binding, 0, 83);
  const exec = (sql: string) => binding.prepare(sql).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('u','A','tags@example.test',0,0)");
  await exec("INSERT INTO board(id,owner_id,created_at) VALUES ('b','u',0)");
  await exec("INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','AI',0)");
  await exec("INSERT INTO project(id,board_id,name,color,created_at) VALUES ('p','b','企画','#205bda',1),('q','b','開発','#205bda',2)");
  await exec("INSERT INTO task(id,board_id,title,description,created_at,created_by,project_id) VALUES ('existing','b','既存','',1,'a','p')");
  await migrate(binding, 84, Infinity);
  const store = createAppDatabase(binding);
  const owner = { boardId: "b", userId: "u" };
  const initial = await detail(store, owner, "existing");
  assert.equal(initial.tagRevision, null);
  assert.deepEqual(initial.tags, []);
  const tag = await saveProjectTag(store, owner, "p", { name: "要確認", color: "#205bda" });
  await updateTaskTags(store, owner, "existing", { tagIds: [tag.id], tagRevision: null });
  assert.deepEqual((await boardSnapshot(store, owner)).tasks[0].tags, [tag]);
  await assert.rejects(exec("INSERT INTO project_tag VALUES ('bad','p','要確認','#123456')"), /UNIQUE/);
  await exec("INSERT INTO project_tag VALUES ('other','q','要確認','#123456')");
  await assert.rejects(exec("INSERT INTO task_tag VALUES ('existing','p','other')"), /FOREIGN KEY/);
  const ai = { boardId: "b", agentId: "a" };
  await writeTask(store, ai, { projectId: "p" }, "existing");
  assert.deepEqual((await detail(store, owner, "existing")).tags, [tag]);
  await writeTask(store, ai, { projectId: "q" }, "existing");
  assert.deepEqual((await detail(store, owner, "existing")).tags, []);
  await updateTaskTags(store, owner, "existing", { tagIds: ["other"] });
  await writeTask(store, ai, { projectId: "p" }, "existing");
  assert.deepEqual((await detail(store, owner, "existing")).tags, []);
  await updateTaskTags(store, owner, "existing", { tagIds: [tag.id] });
  await deleteProjectTag(store, owner, "p", tag.id);
  assert.deepEqual((await detail(store, owner, "existing")).tags, []);
});

test("D1 0083 は既存タスクの workflow を NULL に保ち、JSON CHECK 制約と単発ワークフロー工程の一括生成を適用する", async () => {
  const binding = await mf.getD1Database("TASK_WORKFLOW_UPGRADE");
  await migrate(binding, 0, 82);
  const exec = (sql: string) => binding.prepare(sql).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('u','A','task-wf@example.test',0,0)");
  await exec("INSERT INTO board(id,owner_id,created_at) VALUES ('b','u',0)");
  await exec("INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','実行AI',0)");
  await exec("INSERT INTO agent(id,board_id,name,created_at) VALUES ('b2','b','レビューAI',0)");
  await exec("INSERT INTO task(id,board_id,title,description,created_at,created_by,assigned_agent_id) VALUES ('existing','b','既存','',1,'a','a')");
  await migrate(binding, 83, Infinity);
  assert.equal(await binding.prepare("SELECT workflow FROM task WHERE id='existing'").first("workflow"), null);

  // Additive CHECK constraint rejects non-JSON workflow values at D1 level
  await assert.rejects(
    exec(`INSERT INTO task(id,board_id,title,description,created_at,created_by,workflow)
      VALUES ('bad-json','b','不正JSON','',2,'a','{not-json')`),
    /CHECK constraint failed/,
  );

  // Valid one-off workflow parent spawns step 0 atomically on claim and step 1 atomically on step 0 complete
  const store = createAppDatabase(binding);
  const aiA = { boardId: "b", agentId: "a" };
  const aiB = { boardId: "b", agentId: "b2" };
  const owner = { boardId: "b", userId: "u" };
  const created = await saveRequest(store, owner, {
    requestId: "11111111-1111-4111-8111-111111111111",
    title: "単発フロー親",
    description: "共通手順",
    assignedAgentId: "a",
    workflow: {
      steps: ["準備", "翌朝レビュー"],
      step_agent_ids: [null, "b2"],
      step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
    },
  });

  const claimedAt = new Date("2027-05-01T19:00:00+09:00");
  await recordEvent(store, aiA, created.id, "claim", {}, undefined, claimedAt);

  // Post-claim workflow mutation is rejected (409)
  await assert.rejects(
    saveRequest(store, owner, { requestVersion: created.requestUpdatedAt!.getTime(), workflow: null }, created.id),
    { status: 409 },
  );

  const step0 = (await binding
    .prepare("SELECT id, title, flow_step, assigned_agent_id, step_start_at FROM task WHERE parent_id = ? AND flow_step = 0")
    .bind(created.id)
    .first<{ id: string; title: string; flow_step: number; assigned_agent_id: string | null; step_start_at: number | null }>())!;
  assert.equal(step0.title, "準備");
  assert.equal(step0.assigned_agent_id, "a");
  assert.equal(step0.step_start_at, null);

  await recordEvent(store, aiA, step0.id, "claim", {}, undefined, new Date("2027-05-01T19:10:00+09:00"));
  await recordEvent(store, aiA, step0.id, "complete", { version: 1, message: "準備完了" }, undefined, new Date("2027-05-01T19:20:00+09:00"));

  const step1 = (await binding
    .prepare("SELECT id, title, flow_step, assigned_agent_id, step_start_at FROM task WHERE parent_id = ? AND flow_step = 1")
    .bind(created.id)
    .first<{ id: string; title: string; flow_step: number; assigned_agent_id: string | null; step_start_at: number | null }>())!;
  assert.equal(step1.title, "翌朝レビュー");
  assert.equal(step1.assigned_agent_id, "b2");
  assert.equal(step1.step_start_at, Date.parse("2027-05-02T09:00:00+09:00"));

  await assert.rejects(
    recordEvent(store, aiB, step1.id, "claim", {}, undefined, new Date("2027-05-02T08:59:59+09:00")),
    { status: 409 },
  );
  const step1Claimed = await recordEvent(store, aiB, step1.id, "claim", {}, undefined, new Date("2027-05-02T09:00:00+09:00"));
  assert.equal(step1Claimed.status, "in_progress");
});

test("D1 の既存エージェントには権限を付与せず、同じボードの許可後だけ保存する", async () => {
  const owner = { boardId: "one", userId: "u" };
  const actor = { boardId: "one", agentId: "a" };
  const draft = { name: "追加のタグ", color: "#b1c2d3" };
  await assert.rejects(saveProject(appDb, actor, draft), { status: 403 });
  await manage(appDb, owner, ["agents", actor.agentId], "PATCH", { manageProjects: true });
  const tag = await saveProject(appDb, actor, draft);
  assert.equal(tag.boardId, owner.boardId);
  assert.equal((await saveProject(appDb, actor, { name: "変更後" }, tag.id)).color, draft.color);
  await manage(appDb, owner, ["agents", actor.agentId], "PATCH", { manageProjects: false });
  await assert.rejects(saveProject(appDb, actor, { name: "再変更" }, tag.id), { status: 403 });
});
test("D1 で認証方式を選択して一般ユーザーを発行する", async () => {
  const { identify, change } = await import("../../src/server/admin/service.ts");
  const admin = (await identify(appDb, "v"))!;
  const mail = {action: "createEmailUser", email: "mail-d1@example.test"};
  const password = {action: "createPasswordUser", loginId: "review-d1@example.test", password: crypto.randomUUID()};
  const a = await change(appDb, admin, mail, "d1");
  const b = await change(appDb, admin, password, "d1");
  assert.equal((await query("SELECT email FROM user WHERE id=?", a.id).first<{email:string}>())?.email, mail.email);
  assert.equal((await query("SELECT email FROM user WHERE id=?", b.id).first<{email:string}>())?.email, password.loginId + ".id.taka.invalid");
  assert.equal(await query("SELECT id FROM account WHERE user_id=?", a.id).first(), null);
  assert.ok(await query("SELECT id FROM account WHERE user_id=?", b.id).first());
  await assert.rejects(change(appDb, admin, { ...mail, email: password.loginId }, "d1"), {status: 409});
  await assert.rejects(change(appDb, admin, { ...password, loginId: mail.email }, "d1"), {status: 409});
});

test("D1 follow-up decisions are immutable and atomically create only an owner-approved task", async () => {
  const { proposeFollowup, decideFollowup, followupDetail } = await import("../../src/server/tasks/followups.ts");
  const owner = { boardId: "one", userId: "u" };
  const actor = { boardId: "one", agentId: "a" };
  const draft = { title: "後続案件", description: "内容\nそのまま", reason: "切り分けるため" };
  const source = await writeTask(appDb, actor, { title: "提案元" });
  await recordEvent(appDb, actor, source.id, "claim", { assignedOnly: false });
  await assert.rejects(proposeFollowup(appDb, owner, source.id, draft), { status: 403 });
  await assert.rejects(proposeFollowup(appDb, { ...actor, agentId: "b" }, source.id, draft), { status: 403 });
  const entry = await proposeFollowup(appDb, actor, source.id, draft);
  await assert.rejects(proposeFollowup(appDb, actor, source.id, draft), (error) => taskErrorStatus(error) === 409);
  await assert.rejects(run("UPDATE followup_proposal SET title='tampered' WHERE id=?", entry.id), /invalid followup proposal/);
  await assert.rejects(run("UPDATE followup_proposal SET decision='approve',decided_by='v',decided_at=?,created_task_id='forged' WHERE id=?", Date.now(), entry.id), /invalid followup proposal/);
  await assert.rejects(decideFollowup(appDb, actor, source.id, entry.id, { decision: "approve" }), { status: 403 });
  await assert.rejects(decideFollowup(appDb, { boardId: "two", userId: "v" }, source.id, entry.id, { decision: "approve" }), { status: 404 });
  assert.equal((await query("SELECT count(*) AS total FROM task WHERE request_id=?", "followup:" + entry.id).first())?.total, 0);

  // Simulate a failure at the task insert: a colliding task ID rolls back approval.
  await assert.rejects(run("UPDATE followup_proposal SET decision='approve',decided_by='u',decided_at=?,created_task_id=? WHERE id=?", Date.now(), source.id, entry.id), /UNIQUE/);
  assert.equal((await query("SELECT decision FROM followup_proposal WHERE id=?", entry.id).first())?.decision, null);

  await recordEvent(appDb, actor, source.id, "complete", { version: 1, message: "元の作業は完了" });
  await assert.rejects(run("DELETE FROM followup_proposal WHERE id=?", entry.id), /invalid followup proposal/);
  const approvals = await Promise.all([
    decideFollowup(appDb, owner, source.id, entry.id, { decision: "approve" }),
    decideFollowup(appDb, owner, source.id, entry.id, { decision: "approve" }),
  ]);
  assert.deepEqual(approvals[0], approvals[1]);
  const id = approvals[0].createdTaskId!;
  assert.deepEqual(await query("SELECT board_id,title,description,parent_id,assigned_agent_id,dependency_ids FROM task WHERE id=?", id).first(), {
    board_id: "one", title: draft.title, description: draft.description, parent_id: null, assigned_agent_id: null, dependency_ids: "[]",
  });
  assert.equal((await query("SELECT count(*) AS total FROM task WHERE request_id=?", "followup:" + entry.id).first())?.total, 1);
  assert.equal((await detail(appDb, owner, id)).status, "pending");
  const sourceNumber = await query("SELECT number FROM task_number WHERE task_id=?", source.id).first<number>("number");
  const approvedNumber = await query("SELECT number FROM task_number WHERE task_id=?", id).first<number>("number");
  assert.ok(sourceNumber && approvedNumber);
  assert.equal(approvedNumber, sourceNumber + 1);

  assert.equal((await detail(appDb, owner, source.id)).status, "completed");
  assert.deepEqual((await followupDetail(appDb, owner, id, "pending")).followupSource, { id: source.id, title: "提案元" });
  await assert.rejects(decideFollowup(appDb, owner, source.id, entry.id, { decision: "reject" }), { status: 409 });

  const stopped = await writeTask(appDb, actor, { title: "中止する元タスク" });
  await recordEvent(appDb, actor, stopped.id, "claim", { assignedOnly: false });
  const second = await proposeFollowup(appDb, actor, stopped.id, draft);
  await controlTask(appDb, owner, stopped.id, "cancel", { version: 1 });
  await assert.rejects(proposeFollowup(appDb, actor, stopped.id, draft), { status: 409 });
  await assert.rejects(decideFollowup(appDb, owner, stopped.id, second.id, { decision: "approve" }), (error) => taskErrorStatus(error) === 409);
  await assert.rejects(decideFollowup(appDb, owner, source.id, second.id, { decision: "reject" }), { status: 404 });
  assert.equal((await decideFollowup(appDb, owner, stopped.id, second.id, { decision: "reject" })).createdTaskId, null);
  assert.equal((await query("SELECT count(*) AS total FROM task WHERE request_id=?", "followup:" + second.id).first())?.total, 0);
});

test("D1 board-local task numbers backfill consistently and survive concurrency and deletion", async () => {
  const previous = await mf.getD1Database("NUMBER_UPGRADE");
  const dir = new URL("../../drizzle/", import.meta.url);
  const migration = (await readdir(dir)).find((name) => name.endsWith("_task_numbers.sql"))!;
  const index = Number(migration.slice(0, 4));
  await migrate(previous, 0, index - 1);
  const owner = "numbers-owner";
  const other = "numbers-other";
  const firstBoard = "numbers-board";
  const otherBoard = "numbers-board-two";
  const firstAgent = "numbers-ai";
  const otherAgent = "numbers-ai-two";
  const exec = (statement: string, ...args: (string | number)[]) => previous.prepare(statement).bind(...args).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES (?,?,'numbers@tests.example',0,0),(?,?,'numbers-other@tests.example',0,0)", owner, owner, other, other);
  await exec("INSERT INTO board VALUES (?,?,0),(?,?,0)", firstBoard, owner, otherBoard, other);
  await exec("INSERT INTO agent (id,board_id,name,created_at) VALUES (?,?,'AI',0),(?,?,'AI',0)", firstAgent, firstBoard, otherAgent, otherBoard);
  const insert = (id: string, boardId: string, agentId: string, at: number) => exec(
    "INSERT INTO task(id,board_id,created_by,title,description,created_at) VALUES (?,?,?,'Task','',?)", id, boardId, agentId, at,
  );
  for (const [id, stamp] of [["num-tie-b", 200], ["num-tie-a", 200], ["num-first", 100]] as const)
    await insert(id, firstBoard, firstAgent, stamp);
  await insert("num-other", otherBoard, otherAgent, 300);
  await migrate(previous, index, index);
  const rows = () => previous.prepare("SELECT task_id, number FROM task_number WHERE board_id=? ORDER BY number").bind(firstBoard).all();
  assert.deepEqual((await rows()).results, [
    { task_id: "num-first", number: 1 }, { task_id: "num-tie-a", number: 2 }, { task_id: "num-tie-b", number: 3 },
  ]);
  // Verify the historical backfill above, then exercise current services on the latest schema.
  await migrate(previous, index + 1, Infinity);
  const numbered = createAppDatabase(previous);
  const human = { userId: owner, boardId: firstBoard };
  const ai = { agentId: firstAgent, boardId: firstBoard };
  const webInput = { title: "Web", requestId: "293f94a0-4f70-4400-97bf-444dd83d2fc9" };
  const [first, again, agentTask] = await Promise.all([
    saveRequest(numbered, human, webInput),
    saveRequest(numbered, human, webInput),
    writeTask(numbered, ai, { title: "MCP" }),
  ]);
  assert.equal(first.id, again.id);
  assert.equal(Object.hasOwn(agentTask, "number"), false);
  assert.deepEqual((await rows()).results.map(({ number }) => number), [1, 2, 3, 4, 5]);
  await exec("DELETE FROM task WHERE id='num-tie-b'");
  const last = await previous.prepare("SELECT task_id FROM task_number WHERE board_id=? AND number=5").bind(firstBoard).first<string>("task_id");
  await exec("DELETE FROM task WHERE id=?", last!);
  await insert("num-next", firstBoard, firstAgent, 10);
  assert.deepEqual((await rows()).results.at(-1), { task_id: "num-next", number: 6 });
  assert.equal(await previous.prepare("SELECT number FROM task_number WHERE task_id='num-other'").first("number"), 1);
  assert.ok((await boardSnapshot(numbered, human)).tasks.some((task) => task.id === "num-next" && task.number === 6));
  await assert.rejects(exec("UPDATE task_number SET number=8 WHERE task_id='num-next'"), /immutable task number/);
});

test("D1 Todo notices fire once on real last completion and active-work episodes, not edits or replies", async () => {
  const { listTodoNotices, markTodoNoticeRead } = await import("../../src/server/tasks/todo-notices.ts");
  const owner = { boardId: "one", userId: "u" };
  const foreign = { boardId: "two", userId: "v" };
  const worker = { boardId: "one", agentId: "a" };
  const base = Date.now() - 20_000;
  const hour = 3_600_000;
  const first = "notice-first";
  const second = "notice-second";
  const next = "notice-next";
  const intake = "notice-intake";
  const slot = "notice-scheduled";
  const seed = (id: string, deps: string[] = [], routed = false) => run(
    "INSERT INTO task(id,board_id,created_by,title,description,created_at,dependency_ids,intake) VALUES (?,'one','a',?,'',?,?,?)", id, id, base, JSON.stringify(deps), Number(routed),
  );
  const event = (id: string, taskId: string, sequence: number, kind: string, at: number) => run(
    "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id,body) VALUES (?,?,?,?,?,'a',?)",
    id, taskId, sequence, kind, at, kind === "claim" ? null : "報告",
  );
  const notices = (at = base + 1000) => listTodoNotices(appDb, owner, new Date(at));
  const linkage = async (id: string, at?: number) => (await notices(at)).filter((n) => n.taskId === id);
  const expectEligibility = async (id: string, mode: string, at?: number) => {
    const matches = await linkage(id, at);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].kind, "dependency");
    assert.equal(matches[0].kind === "dependency" && matches[0].eligibility, mode);
    return matches[0];
  };
  await seed(first);
  await seed(second);
  await seed(next, [first, second]);
  await seed(intake, [second], true);
  await run("INSERT INTO schedule(id,board_id,created_by,created_at) VALUES('notice-s','one','a',?)", base);
  await run("INSERT INTO schedule_revision(schedule_id,effective_at,board_id,changed_by,enabled,title,description,time_zone,frequency,minute) VALUES('notice-s',?,'one','a',1,'予定','','Asia/Tokyo','hourly',0)", base);
  await run("INSERT INTO task(id,board_id,title,description,created_at,schedule_id,revision_at,scheduled_at,dependency_ids) VALUES (?,'one','予定','',?,'notice-s',?,?,?)", slot, base, base, base + hour, JSON.stringify([second]));
  await event("notice-a-claim", first, 1, "claim", base + 1);
  await event("notice-b-claim", second, 1, "claim", base + 2);
  await event("notice-a-done", first, 2, "complete", base + 3);
  assert.deepEqual(await linkage(next), []);
  await event("notice-b-done", second, 2, "complete", base + 4);
  assert.deepEqual((await linkage(next)).map((n) => n.eventId), ["notice-b-done"]);
  const released = await expectEligibility(next, "available");
  await expectEligibility(intake, "intake");
  await expectEligibility(slot, "scheduled");
  await expectEligibility(slot, "available", base + hour);
  const { assignTask } = await import("../../src/server/tasks/service.ts");
  await assignTask(appDb, owner, intake, { agentId: "b", assignmentVersion: 0 });
  await expectEligibility(intake, "reserved");
  await run("UPDATE agent SET disabled_at=? WHERE id='b'", base + 6);
  await expectEligibility(intake, "unavailable");
  await run("UPDATE agent SET disabled_at=NULL WHERE id='b'");
  const key = { kind: released.kind, taskId: released.taskId, eventId: released.eventId };
  await assert.rejects(markTodoNoticeRead(appDb, worker, key, new Date(base + 1000)), { status: 403 });
  await markTodoNoticeRead(appDb, foreign, key, new Date(base + 1000));
  assert.equal((await linkage(next)).length, 1);
  await Promise.all([markTodoNoticeRead(appDb, owner, key, new Date(base + 1000)), markTodoNoticeRead(appDb, owner, key, new Date(base + 1000))]);
  assert.deepEqual(await linkage(next), []);
  assert.deepEqual(await linkage(slot, base + 8 * 24 * hour), []);
  const undo = {...key,read:false};
  const stamp = new Date(base+1000);
  await assert.rejects(markTodoNoticeRead(appDb,worker,undo,stamp),{status:403});
  await assert.rejects(markTodoNoticeRead(appDb,owner,{...key,read:"false"},stamp),{status:400});
  await markTodoNoticeRead(appDb,foreign,undo,stamp);
  await markTodoNoticeRead(appDb,owner,{...undo,eventId:"notice-a-done"},stamp);
  await markTodoNoticeRead(appDb,owner,{...undo,kind:"stalled"},stamp);
  assert.deepEqual(await linkage(next),[]);
  await markTodoNoticeRead(appDb,owner,undo,stamp);
  await markTodoNoticeRead(appDb,owner,undo,stamp);
  assert.equal((await linkage(next)).length,1);
  await markTodoNoticeRead(appDb,owner,key,stamp);

  // Cancellation is not completion. Repointing the link to already-completed work is not a notice.
  await seed("notice-cancel");
  await seed("notice-blocked", ["notice-cancel"]);
  await controlTask(appDb, owner, "notice-cancel", "cancel", { version: 0 });
  assert.deepEqual(await linkage("notice-blocked", Date.now()), []);
  assert.deepEqual((await detail(appDb, owner, "notice-blocked")).blockedBy, ["notice-cancel"]);
  await run("UPDATE task SET dependency_ids=? WHERE id='notice-blocked'", JSON.stringify([second]));
  assert.deepEqual(await linkage("notice-blocked"), []);
  // A truly new dependency episode can fire again, even after the old one was seen.
  await seed("notice-new-blocker");
  await run("UPDATE task SET dependency_ids=? WHERE id=?", JSON.stringify(["notice-new-blocker"]), next);
  await event("notice-new-claim", "notice-new-blocker", 1, "claim", base + 7);
  await event("notice-new-done", "notice-new-blocker", 2, "complete", base + 8);
  assert.deepEqual((await linkage(next)).map((n) => n.eventId), ["notice-new-done"]);
  await run("UPDATE task SET dependency_ids='[]' WHERE id=?", next);
  assert.deepEqual(await linkage(next), []);

  const stalled = "notice-stalled";
  await seed(stalled);
  await event("notice-stall-claim", stalled, 1, "claim", base + 9);
  assert.deepEqual(await linkage(stalled, base + 9 + hour - 1), []);
  const [warning] = await linkage(stalled, base + 9 + hour);
  assert.equal(warning.kind, "stalled");
  await markTodoNoticeRead(appDb, owner, { kind: warning.kind, taskId: warning.taskId, eventId: warning.eventId }, new Date(base + 9 + hour));
  assert.deepEqual(await linkage(stalled, base + 9 + hour), []);
  await event("notice-stall-progress", stalled, 2, "progress", base + 10);
  assert.equal((await linkage(stalled, base + 10 + hour))[0].eventId, "notice-stall-progress");
  await event("notice-stall-question", stalled, 3, "question", base + 11);
  assert.deepEqual(await linkage(stalled, base + 11 + hour), []);
  await run("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,user_id,question_id,body) VALUES('notice-stall-reply',?,4,'reply',?,'u','notice-stall-question','返信')", stalled, base + 12);
  assert.deepEqual(await linkage(stalled, base + 12 + hour), []);
  await event("notice-stall-resume", stalled, 5, "resume", base + 13);
  assert.equal((await linkage(stalled, base + 13 + hour))[0].eventId, "notice-stall-resume");
  assert.deepEqual(await linkage(stalled, base + 13 + 8 * 24 * hour), []);
});

test("todo notice migration does not replay already-cleared dependencies", async () => {
  const db = await mf.getD1Database("NOTICE_UPGRADE");
  const dir = new URL("../../drizzle/", import.meta.url);
  const file = (await readdir(dir)).find((name) => name.endsWith("_todo_notices.sql"))!;
  const index = Number(file.slice(0, 4));
  await migrate(db, 0, index - 1);
  const seed = (sql: string) => db.prepare(sql).run();
  await seed("INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('u','A','upgrade-notice@example.test',0,0)");
  await seed("INSERT INTO board VALUES ('b','u',0)");
  await seed("INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','AI',0)");
  await seed("INSERT INTO task(id,board_id,created_by,title,description,created_at) VALUES ('history','b','a','既存','',0)");
  await seed(`INSERT INTO task(id,board_id,created_by,title,description,created_at,dependency_ids) VALUES ('future','b','a','後続','',0,'["history"]')`);
  await seed("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES ('claim','history',1,'claim',10,'a')");
  await seed("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id,body) VALUES ('done','history',2,'complete',11,'a','完了')");
  await migrate(db, index, index);
  assert.equal(await db.prepare("SELECT count(*) AS count FROM todo_dependency_notice").first("count"), 0);
});

test("D1 の同じ定期予定を別エージェントが同時登録しても実行回を重複させない", async () => {
  await run("INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES('one','pro','premium',0) ON CONFLICT(board_id) DO UPDATE SET plan_id='pro', tier='premium'");
  const now = new Date("2025-01-01T00:00:00+09:00");
  const input = {
    title: "D1 並行登録の再送",
    brief: { goal: "運用を確認", work: "前回からの変更を確認する", done: "結果を報告する" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
  } as const;
  const outcomes = await Promise.all([
    saveSchedule(appDb, { boardId: "one", agentId: "a" }, input, now),
    saveSchedule(appDb, { boardId: "one", agentId: "b" }, input, now),
  ]);
  assert.equal(outcomes[0].id, outcomes[1].id);
  assert.equal(outcomes.filter((x) => "duplicate" in x && x.duplicate).length, 1);
  assert.equal(await query("SELECT count(*) AS n FROM schedule_revision WHERE title=?", input.title).first<number>("n"), 1);
  assert.equal(await query("SELECT count(*) AS n FROM task WHERE schedule_id=?", outcomes[0].id).first<number>("n"), 1);
});

test("D1 では分解の承認を一括確定し、一時停止・引き継ぎ後の旧版や旧担当を拒否する", async () => {
  const { changeWork, proposeWork, decideWork, templates } =
    await import("../../src/server/tasks/collaboration.ts");
  const { submitArtifact, listAttachments, shareAttachment, readAttachment, deleteAttachment } =
    await import("../../src/server/attachments/service.ts");
  const { listTodoNotices } = await import("../../src/server/tasks/todo-notices.ts");
  const owner = { boardId: "one", userId: "u" };
  const other = { boardId: "two", userId: "v" };
  const a = { boardId: "one", agentId: "a" };
  const b = { boardId: "one", agentId: "b" };
  const { id } = await writeTask(appDb, a, { title: "引き継ぎ確認" });
  await recordEvent(appDb, a, id, "claim", { assignedOnly: false });
  const refused = (e: unknown) => [403, 404, 409].includes(taskErrorStatus(e));
  const draft = {
    version: 1,
    reason: "役割を分ける",
    steps: ["企画", "制作"].map((title) => ({ title, description: title + "の説明" })),
  };
  await assert.rejects(proposeWork(appDb, b, id, draft), refused);
  await assert.rejects(
    proposeWork(appDb, a, id, { version: 1, reason: "別ボード", targetId: "c" }),
    refused,
  );
  const proposal = await proposeWork(appDb, a, id, draft);
  const decision = { version: 1, decision: "approve" };
  await assert.rejects(decideWork(appDb, a, id, proposal.id, decision), refused);
  await assert.rejects(decideWork(appDb, other, id, proposal.id, decision), refused);
  assert.deepEqual((await detail(appDb, a, id)).childIds, []);
  await Promise.all([1, 2].map(() => decideWork(appDb, owner, id, proposal.id, decision)));
  assert.equal((await detail(appDb, a, id)).childIds.length, 2);
  await assert.rejects(
    decideWork(appDb, owner, id, proposal.id, { ...decision, decision: "reject" }),
    refused,
  );
  const bucket = await mf.getR2Bucket("ATTACHMENTS");
  const file = await submitArtifact(
    appDb,
    a,
    id,
    1,
    "見本.html",
    Buffer.from("<b>確認</b>").toString("base64"),
    bucket,
  );
  assert.equal((await listAttachments(appDb, a, id, null)).attachments[0].submittedBy, "a");
  await assert.rejects(readAttachment(appDb, b, id, file.id, bucket), refused);
  await assert.rejects(deleteAttachment(appDb, a, id, file.id, bucket), refused);
  await shareAttachment(appDb, owner, id, file.id, false);
  await assert.rejects(readAttachment(appDb, a, id, file.id, bucket), refused);
  await shareAttachment(appDb, owner, id, file.id, true);
  const progress = await recordEvent(appDb, a, id, "progress", {
    version: 1,
    message: "更新",
    nextUpdateMinutes: 5,
  });
  const pending = async (delay: number) =>
    (await listTodoNotices(appDb, owner, new Date(+progress.updatedAt + delay))).find(
      (n) => n.taskId === id,
    );
  assert.equal(await pending(299999), undefined);
  assert.equal((await pending(300000))?.kind, "stalled");
  await changeWork(appDb, owner, id, { version: 2, kind: "pause" });
  assert.equal(await pending(3600001), undefined);
  await assert.rejects(
    recordEvent(appDb, a, id, "progress", { version: 3, message: "停止中" }),
    refused,
  );
  await assert.rejects(writeTask(appDb, a, { title: "編集中" }, id), refused);
  await assert.rejects(submitArtifact(appDb, a, id, 3, "停止.html", "YQ==", bucket), refused);
  await changeWork(appDb, owner, id, { version: 3, kind: "restart" });
  await assert.rejects(recordEvent(appDb, a, id, "progress", { version: 2, message: "旧版" }), refused);
  const handoff = { kind: "handoff", version: 4, note: "実装をお願いします", targetId: "b" };
  await assert.rejects(changeWork(appDb, owner, id, { ...handoff, targetId: "c" }), refused);
  await assert.rejects(changeWork(appDb, owner, id, { ...handoff, targetId: "a" }), refused);
  await changeWork(appDb, owner, id, handoff);
  await assert.rejects(readAttachment(appDb, a, id, file.id, bucket), refused);
  assert.equal((await readAttachment(appDb, b, id, file.id, bucket)).media, "text/html");
  await assert.rejects(
    recordEvent(appDb, a, id, "progress", { version: 5, message: "旧担当" }),
    refused,
  );
  const current = await recordEvent(appDb, b, id, "progress", { version: 5, message: "引き継ぎました" });
  assert.equal(current.version, 6);
  assert.equal(current.controls.at(-1)?.fromId, "a");
  assert.equal(current.events[0].agentId, "a");
  const question = await recordEvent(appDb, b, id, "questions", {
    version: 6,
    message: "どうしますか？",
  });
  await assert.rejects(changeWork(appDb, owner, id, { ...handoff, version: 7, targetId: "a" }), refused);
  await recordEvent(appDb, owner, id, "replies", {
    version: 7,
    questionId: question.latestEventId,
    message: "進めて",
  });
  await changeWork(appDb, owner, id, { ...handoff, version: 8, targetId: "a" });
  await assert.rejects(recordEvent(appDb, b, id, "resume", { version: 9, message: "旧担当" }), refused);
  assert.equal(
    (await recordEvent(appDb, a, id, "resume", { version: 9, message: "確認済み" })).version,
    10,
  );
  const saved = await templates(appDb, owner, {
    name: "週報",
    quick: true,
    description: "週報を書く",
    priority: "normal",
  });
  assert.deepEqual((await templates(appDb, other)).templates, []);
  await assert.rejects(templates(appDb, a), refused);
  await assert.rejects(templates(appDb, other, undefined, saved.templates[0].id), refused);
  assert.deepEqual((await templates(appDb, owner, undefined, saved.templates[0].id)).templates, []);
});

test("D1 では提案判断を待った時間を停滞に含めず、回答後の長い再開待ちを区別する", async () => {
  const { proposeWork, decideWork } = await import("../../src/server/tasks/collaboration.ts");
  const owner = { boardId: "one", userId: "u" };
  const worker = { boardId: "one", agentId: "a" };
  const id = "decision-clock";
  const hour = 3600000;
  const at = Date.now() - 2 * hour;
  await run(
    "INSERT INTO task(id,board_id,created_by,title,description,created_at) VALUES (?,'one','a',?,'',?)",
    id,
    id,
    at,
  );
  await run(
    "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES ('delayed-claim',?,1,'claim',?,'a')",
    id,
    at,
  );
  const get = () => detail(appDb, owner, id);
  assert.equal((await get()).stalled, true);
  const proposal = await proposeWork(appDb, worker, id, {
    version: 1,
    reason: "作業の相談",
    targetId: "b",
  });
  assert.equal((await get()).stalled, false);
  await decideWork(appDb, owner, id, proposal.id, { version: 1, decision: "reject" });
  const after = await get();
  assert.equal(after.stalled, false);
  assert.equal(Number(after.stallAt), Number(after.proposals[0].decidedAt) + hour);

  const replied = "resume-clock";
  await run(
    "INSERT INTO task(id,board_id,created_by,title,description,created_at) VALUES (?,'one','a',?,'',?)",
    replied,
    replied,
    at,
  );
  await run(
    "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES ('late-claim',?,1,'claim',?,'a')",
    replied,
    at,
  );
  await run(
    "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id,body) VALUES ('late-question',?,2,'question',?,'a','確認')",
    replied,
    at,
  );
  assert.equal((await detail(appDb, owner, replied)).resumeOverdue, false);
  await run(
    "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,user_id,question_id,body) VALUES ('late-reply',?,3,'reply',?,'u','late-question','返信')",
    replied,
    at,
  );
  const waiting = await detail(appDb, owner, replied);
  assert.equal(waiting.stalled, false);
  assert.equal(waiting.resumeOverdue, true);
  assert.equal(
    (await recordEvent(appDb, worker, replied, "resume", { version: 3, message: "再開" })).resumeOverdue,
    false,
  );
});

test("D1 0021 の既存添付を R2 で照合してから移行し、競合・読み戻し失敗・削除を再試行する", async () => {
  const { maintainAttachments, stageObject } = await import("../../src/server/attachments/storage.ts");
  const { readAttachment, deleteAttachment, shareAttachment } =
    await import("../../src/server/attachments/service.ts");
  const binding = await mf.getD1Database("FILE_UPGRADE");
  const db = createAppDatabase(binding);
  const bucket = await mf.getR2Bucket("ATTACHMENTS");
  const owner = { boardId: "board", userId: "owner" };
  const agent = { boardId: "board", agentId: "agent" };
  const run = (sql: string, ...values: (string | number)[]) =>
    binding
      .prepare(sql)
      .bind(...values)
      .run();
  const id = crypto.randomUUID();
  const other = crypto.randomUUID();
  const body = Buffer.from("<h1>集計</h1>");
  const row = () =>
    binding
      .prepare("SELECT * FROM task_attachment WHERE id=?")
      .bind(id)
      .first<{
        object_key: string | null;
        preview: string | null;
        sha256: string | null;
        shared: number;
        submitted_by: string;
        submitted_at: number;
      }>();
  await migrate(binding, 0, 21);
  await run(
    "INSERT INTO user(id,name,email,created_at,updated_at) VALUES('owner','A','owner@example.test',0,0)",
  );
  await run("INSERT INTO board(id,owner_id,created_at) VALUES('board','owner',0)");
  await run("INSERT INTO agent(id,board_id,name,created_at) VALUES('agent','board','A',0)");
  await run(
    "INSERT INTO task(id,board_id,title,description,created_by,created_at) VALUES('t','board','資料','','agent',0)",
  );
  await run(
    "INSERT INTO task_event(id,task_id,sequence,kind,agent_id,occurred_at) VALUES('e','t',1,'claim','agent',0)",
  );
  await run(
    "INSERT INTO task_attachment(id,board_id,task_id,name,media,size,preview,shared,submitted_by,submitted_at) VALUES(?,'board','t','集計.html','text/html',?,?,1,'agent',23)",
    id,
    body.length,
    body.toString("base64"),
  );
  await run(
    "INSERT INTO task_attachment(id,board_id,task_id,name,media,size,preview) VALUES(?,'board','t','個人.html','text/html',?,?)",
    other,
    body.length,
    body.toString("base64"),
  );
  await migrate(binding, 22, 28);
  assert.equal((await row())?.preview, body.toString("base64"));
  const read = async () => Buffer.from((await readAttachment(db, agent, "t", id, bucket)).bytes);
  assert.deepEqual(await read(), body);
  await assert.rejects(readAttachment(db, agent, "t", other, bucket), { status: 404 });
  const now = Date.now();
  const corrupt = {
    put: async (key: string, bytes: Uint8Array) => bucket.put(key, new Uint8Array(bytes.length)),
    get: bucket.get.bind(bucket),
    delete: bucket.delete.bind(bucket),
  };
  assert.deepEqual(await maintainAttachments(db, corrupt, now), {
    migrated: 0,
    remaining: 2,
    removed: 0,
    failed: 2,
  });
  assert.equal((await row())?.object_key, null);
  assert.deepEqual(await read(), body);
  assert.equal((await maintainAttachments(db, bucket, now + 1)).migrated, 0);
  const again = now + 15 * 60_000;
  const concurrent = await Promise.all([
    maintainAttachments(db, bucket, again),
    maintainAttachments(db, bucket, again),
  ]);
  assert.equal(concurrent[0].migrated + concurrent[1].migrated, 2);
  const result = (await row())!;
  assert.equal(result.preview, null);
  assert.equal(result.shared, 1);
  assert.equal(result.submitted_by, "agent");
  assert.equal(result.submitted_at, 23);
  assert.equal(result.sha256?.length, 64);
  assert.deepEqual(await read(), body);
  await assert.rejects(readAttachment(db, agent, "t", other, bucket), { status: 404 });
  const key = result.object_key!;
  assert.deepEqual(Buffer.from(await (await bucket.get(key))!.arrayBuffer()), body);
  // Exercise the upgrade with already published shared and private files.
  await migrate(binding, 29, 50);
  await migrate(binding, 51, Infinity);
  for (const [fileId, shared] of [[id, 1], [other, 0]] as const) {
    const flags = await binding.prepare("SELECT shared,delete_only FROM task_attachment WHERE id=?")
      .bind(fileId).first();
    assert.deepEqual(flags, { shared, delete_only:0 });
  }
  // Revoking access during an in-flight R2 read takes effect before returning bytes.
  await assert.rejects(
    readAttachment(db, agent, "t", id, {
      ...corrupt,
      get: async (key) => {
        const found = await bucket.get(key);
        await shareAttachment(db, owner, "t", id, false);
        return found;
      },
    }),
    { status: 404 },
  );
  await bucket.put(key, new Uint8Array(body.length));
  await assert.rejects(readAttachment(db, owner, "t", id, bucket), { status: 503 });
  await bucket.put(key, body);
  const failingDelete = {
    ...corrupt,
    delete: async () => {
      throw Error("R2 unavailable");
    },
  };
  await deleteAttachment(db, owner, "t", id, failingDelete);
  await assert.rejects(readAttachment(db, owner, "t", id, bucket), { status: 404 });
  assert.ok(await bucket.head(key));
  assert.equal((await maintainAttachments(db, failingDelete, again)).failed, 1);
  assert.equal((await maintainAttachments(db, bucket, again + 1)).removed, 0);
  assert.equal((await maintainAttachments(db, bucket, again + 15 * 60_000)).removed, 1);
  assert.equal(await bucket.head(key), null);
  // Simulate a process stopping between PUT and publishing metadata.
  const abandoned = await stageObject(db, bucket, body);
  assert.equal((await maintainAttachments(db, bucket, again + 16 * 60_000)).removed, 0);
  const tomorrow = Date.now() + 25 * 3600000;
  assert.deepEqual(await maintainAttachments(db, bucket, tomorrow), {
    migrated: 0,
    remaining: 0,
    removed: 3,
    failed: 0,
  });
  assert.equal(await bucket.head(abandoned.key), null);
  assert.deepEqual(Buffer.from((await readAttachment(db, owner, "t", other, bucket)).bytes), body);
  await assert.rejects(
    run(
      "INSERT INTO task_attachment(id,board_id,task_id,name,media,size,object_key,sha256) VALUES(?,'board','t','late.html','text/html',?,?,?)",
      id,
      body.length,
      abandoned.key,
      abandoned.sha256,
    ),
    /missing attachment reservation/,
  );
  assert.equal((await maintainAttachments(db, bucket, tomorrow)).removed, 0);
});

test("D1 と R2 では修正の丸印を返信と一括で保存し、引き継ぎと停止で対象を切り替える", async () => {
  const { PNG } = await import("pngjs");
  const { changeWork } = await import("../../src/server/tasks/collaboration.ts");
  const { submitArtifact, shareAttachment } = await import("../../src/server/attachments/service.ts");
  const bucket = await mf.getR2Bucket("ATTACHMENTS");
  const owner = { boardId: "one", userId: "u" };
  const a = { boardId: "one", agentId: "a" };
  const b = { boardId: "one", agentId: "b" };
  const { id } = await writeTask(appDb, a, { title: "画像の引き継ぎ" });
  await recordEvent(appDb, a, id, "claim", { assignedOnly: false });
  const png = new PNG({ width: 8, height: 6 });
  png.data.fill(255);
  const file = await submitArtifact(appDb, a, id, 1, "案.png", PNG.sync.write(png).toString("base64"), bucket);
  const q = await recordEvent(appDb, a, id, "questions", { version: 1, questionType: "review", message: "初稿です" });
  const marks = { width: 8, height: 6, circles: [{ x: 3, y: 2, radius: 1 }], strokes: [[[1, 5], [7, 3]]] };
  const input = { version: 2, questionId: q.latestEventId, reviewDecision: "request_changes",
    message: "丸印を直してください", revisionImage: { attachmentId: file.id, marks } };
  await assert.rejects(recordEvent(appDb, owner, id, "replies", input, {
    put: bucket.put.bind(bucket), delete: bucket.delete.bind(bucket),
    async get(key) {
      await shareAttachment(appDb, owner, id, file.id, false);
      return bucket.get(key);
    },
  }), e => taskErrorStatus(e) === 409);
  assert.equal((await detail(appDb, owner, id)).version, 2);
  await shareAttachment(appDb, owner, id, file.id, true);
  await recordEvent(appDb, owner, id, "replies", input, bucket);
  const read = async (actor: typeof a) => (await detail(appDb, actor, id)).events.find(e => e.kind === "reply")?.revisionImage;
  assert.deepEqual((await read(a))?.marks, marks);
  assert.equal(await read(b), undefined);
  await changeWork(appDb, owner, id, { kind: "handoff", version: 3, note: "画像を調整", targetId: "b" });
  assert.equal(await read(a), undefined);
  assert.equal((await read(b))?.attachmentId, file.id);
  await recordEvent(appDb, b, id, "resume", { version: 4, message: "画像を確認しました" });
  await changeWork(appDb, owner, id, { kind: "pause", version: 5 });
  assert.equal(await read(b), undefined);
});

test("D1 でエージェントの削除を一括反映し、削除後の再割り当てを拒否する", async () => {
  const owner = { boardId: "one", userId: "u" };
  await updateBoardPlan(appDb, owner, { planId: "pro" });
  const ai = await manage(appDb, owner, ["agents"], "POST", { name: "引退予定" });
  assert.ok("id" in ai);
  const path = ["agents", ai.id];
  const issue = () => manage(appDb, owner, [...path, "key"], "POST", {});
  await issue();
  await issue();
  const defaults = { agentId: ai.id, instructions: "続ける", icon: null };
  const project = await saveProject(appDb, owner, { name: "継続", color: "#225599", defaults });
  const task = await saveRequest(appDb, owner, { requestId: crypto.randomUUID(), title: "予約", assignedAgentId: ai.id });
  const worker = { boardId: "one", agentId: ai.id };
  const active = await writeTask(appDb, worker, { title: "進行中" });
  await recordEvent(appDb, worker, active.id, "claim", { assignedOnly: false });
  const remove = () => manage(appDb, owner, path, "DELETE", {});
  await assert.rejects(remove(), { status: 409 });
  assert.equal((await detail(appDb, owner, task.id)).assignedAgentId, ai.id);
  await recordEvent(appDb, worker, active.id, "complete", { version: 1, message: "完了" });
  assert.deepEqual(await remove(), { deleted: true });
  await assert.rejects(issue(), { status: 404 });
  assert.ok(await query("SELECT revoked_at FROM agent_credential WHERE agent_id=?", ai.id).first("revoked_at"));
  assert.equal((await detail(appDb, owner, task.id)).assignedAgentId, null);
  const saved = await query("SELECT defaults FROM project WHERE id=?", project.id).first<string>("defaults");
  assert.deepEqual(JSON.parse(saved!), { ...defaults, agentId: null });
  await assert.rejects(saveRequest(appDb, owner, { requestId: crypto.randomUUID(), title: "予約", assignedAgentId: ai.id }), { status: 400 });
  await assert.rejects(saveProject(appDb, owner, { name: "新規", color: "#225599", defaults }), { status: 400 });
  await assert.rejects(saveProject(appDb, owner, { defaults }, project.id), { status: 400 });
});

test("D1 0052 は既存のプロジェクト指示を引き継ぎ、重複なく版を記録する", async () => {
  const binding = await mf.getD1Database("INSTRUCTION_UPGRADE");
  await migrate(binding, 0, 51);
  const exec = (statement: string) => binding.prepare(statement).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES('u','A','rules@example.test',0,0)");
  await exec("INSERT INTO board VALUES ('b','u',0)");
  await exec("INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','作業AI',0)");
  await exec(`INSERT INTO project(id,board_id,name,color,created_at,defaults)
    VALUES ('p','b','制作','#112233',10,'{"instructions":"初期","agentId":"a","icon":null}'),
           ('q','b','メモ','#334455',20,NULL)`);
  await migrate(binding,52,Infinity);
  const store = createAppDatabase(binding);
  const owner = {boardId:"b",userId:"u"};
  const actor = {boardId:"b",agentId:"a"};
  const target = {project_id:"p"};
  assert.deepEqual(await getInstructions(store,actor,target),
    {...target,hook:"on_claim",version:0,instructions:"初期",board_instructions:"",can_update:false});
  assert.deepEqual((await listInstructionHistory(store,actor,target)).history,[]);
  const existing = {defaults:{instructions:"初期",agentId:"a"},instructionsVersion:0};
  await saveProject(store,owner,existing,"p");
  await assert.rejects(updateInstructions(store,actor,{...target,version:0,instructions:"拒否"}),{status:403});
  assert.equal((await getInstructions(store,actor,target)).version,0);
  await manage(store,owner,["agents","a"],"PATCH",{manageInstructions:true});
  const write = () => updateInstructions(store,actor,{...target,version:0,instructions:"改訂"});
  const pair = await Promise.allSettled([write(),write()]);
  assert.equal(pair.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(pair.find(r=>r.status==="rejected")?.reason.status,409);
  const saved = (await boardSnapshot(store,owner)).projects[0];
  assert.equal(saved.instructionsVersion,1);
  assert.equal(saved.defaults?.agentId,"a");
  assert.equal(saved.defaults?.instructions,"改訂");
  await assert.rejects(saveProject(store,owner,existing,"p"),{status:409});
  assert.equal((await getInstructions(store,actor,target)).instructions,"改訂");
  await saveProject(store,owner,{defaults:{instructions:"再編集"},instructionsVersion:1},"p");
  assert.equal((await agentInbox(store,actor)).instructions_version,2);
  const page = await listInstructionHistory(store,actor,target);
  assert.deepEqual(page.history.map(r=>[r.version,r.updated_by,r.instructions]),[
    [2,null,"再編集"],[1,"作業AI","改訂"],
  ]);
  assert.equal((await getInstructions(store,owner,{project_id:"q"})).instructions,"");
});

test("D1 0058 は既存の指示を on_claim に引き継ぎ、Hook の制約・サマリー・自動同封を検証する", async () => {
  const binding = await mf.getD1Database("INSTRUCTION_HOOK_UPGRADE");
  await migrate(binding, 0, 57);
  const exec = (statement: string) => binding.prepare(statement).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES('u','A','hook@example.test',0,0)");
  await exec("INSERT INTO board VALUES ('b','u',0)");
  await exec("INSERT INTO agent(id,board_id,name,created_at,manage_instructions) VALUES ('a','b','作業AI',0,1)");
  await exec(`INSERT INTO project(id,board_id,name,color,created_at,defaults)
    VALUES ('p','b','制作','#112233',10,'{"instructions":"既存プロジェクト着手ルール","agentId":"a","icon":null}')`);
  await exec("INSERT INTO instruction_revision(board_id,version,project_id,agent_id,instructions,created_at) VALUES ('b',1,NULL,NULL,'既存ボード全体ルール',100),('b',2,'p',NULL,'既存プロジェクト着手ルール',200)");
  await migrate(binding, 58, Infinity);
  const store = createAppDatabase(binding);
  const owner = { boardId: "b", userId: "u" };
  const actor = { boardId: "b", agentId: "a" };
  const claim = await resolveHookInstructions(store, actor, "on_claim", { projectId: "p" });
  assert.equal(claim?.board, "既存ボード全体ルール");
  assert.equal(claim?.project, "既存プロジェクト着手ルール");
  await updateInstructions(store, actor, { hook: "on_pick", version: 2, instructions: "優先度順に着手する" });
  const summary = await listInstructionSummary(store, owner, { project_id: "p" });
  assert.equal(summary.version, 3);
  assert.equal(summary.hooks.find(h => h.hook === "on_claim")?.project_configured, true);
  assert.equal(summary.hooks.find(h => h.hook === "on_pick")?.board_configured, true);
  const batch = {project_id:"p",version:3,changes:[{hook:"on_complete",instructions:"確認"},{hook:"on_claim",instructions:"着手"}]};
  assert.equal((await updateInstructionsBatch(store,actor,batch)).version,4);
  assert.equal((await getInstructions(store,actor,{project_id:"p"})).instructions,"着手");
  const after = await listInstructionHistory(store,actor,{project_id:"p",hook:"on_complete"});
  assert.deepEqual(after.history.map(h=>[h.version,h.instructions]),[[4,"確認"]]);
  await assert.rejects(
    exec("INSERT INTO instruction_revision(board_id,version,project_id,agent_id,instructions,created_at,hook) VALUES ('b',99,'p',NULL,'不正',300,'on_pick')"),
  );
  await assert.rejects(
    exec("INSERT INTO instruction_revision(board_id,version,project_id,agent_id,instructions,created_at,hook) VALUES ('b',100,NULL,NULL,'不正',300,'bad_hook')"),
  );
});

test("D1 0054・0055・0073・0086 は既存ボードと 0054 の Pro 行を引き継ぎ、制約と4プラン変更を検証する", async () => {
  const binding = await mf.getD1Database("PLAN_UPGRADE");
  await migrate(binding, 0, 54);
  const exec = (statement: string) => binding.prepare(statement).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES('u','A','plan-upgrade@example.test',0,0),('v','B','plan-pro@example.test',0,0)");
  await exec("INSERT INTO board VALUES ('b','u',0),('legacy-pro','v',0)");
  await exec("INSERT INTO board_plan(board_id,plan_id,updated_at) VALUES('legacy-pro','pro',100)");
  for (let i = 1; i <= 4; i++) {
    await exec(`INSERT INTO agent(id,board_id,name,created_at) VALUES ('a${i}','b','既存AI${i}',${i})`);
  }
  await migrate(binding, 55, Infinity);
  const store = createAppDatabase(binding);
  const owner = { boardId: "b", userId: "u" };
  // 0054 の旧 plan_id='pro'（plan_code NULL）は 0086 以降 Standard へ引き継がれる
  const legacyPro = await boardPlanOverview(store, "legacy-pro");
  assert.equal(legacyPro.plan.id, "standard");
  const beforeUpgrade = await boardPlanOverview(store, "b");
  assert.equal(beforeUpgrade.plan.id, "free");
  assert.equal(beforeUpgrade.usage.activeAgents, 4);
  await assert.rejects(manage(store, owner, ["agents"], "POST", { name: "5体目" }), { status: 429 });
  await assert.rejects(exec("INSERT INTO board_plan(board_id,plan_id,updated_at) VALUES('b','invalid',1)"));
  await assert.rejects(exec("INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES('b','pro','invalid',1)"));
  await assert.rejects(exec("INSERT INTO board_ai_usage(board_id,month,used_count,updated_at) VALUES('b','2026-13',1,1)"));
  await assert.rejects(exec("INSERT INTO board_ai_usage(board_id,month,used_count,updated_at) VALUES('b','2026-04',-1,1)"));

  const upgraded = await updateBoardPlan(store, owner, { planId: "standard" });
  assert.equal(upgraded.plan.id, "standard");
  const storedStandard = await binding
    .prepare("SELECT plan_id, tier, plan_tier, plan_code FROM board_plan WHERE board_id='b'")
    .first<{ plan_id: string; tier: string; plan_tier: string; plan_code: string }>();
  assert.deepEqual(storedStandard, { plan_id: "pro", tier: "pro", plan_tier: "pro", plan_code: "standard" });
  const fifth = await manage(store, owner, ["agents"], "POST", { name: "5体目" });
  assert.ok("id" in fifth);
  const sixth = await manage(store, owner, ["agents"], "POST", { name: "6体目" });
  assert.ok("id" in sixth);

  const pro = await updateBoardPlan(store, owner, { planId: "pro" });
  assert.equal(pro.plan.id, "pro");
  const stored = await binding
    .prepare("SELECT plan_id, tier, plan_tier, plan_code FROM board_plan WHERE board_id='b'")
    .first<{ plan_id: string; tier: string; plan_tier: string; plan_code: string }>();
  assert.deepEqual(stored, { plan_id: "pro", tier: "premium", plan_tier: "premium", plan_code: "pro" });

  // 0073 plan_tier & 0086 plan_code CHECK constraints reject invalid values while preserving legacy columns.
  await assert.rejects(
    exec("UPDATE board_plan SET plan_tier='enterprise' WHERE board_id='b'"),
  );
  await assert.rejects(
    exec("UPDATE board_plan SET plan_code='premium' WHERE board_id='b'"),
  );
  const apex = await updateBoardPlan(store, owner, { planId: "apex" });
  assert.equal(apex.plan.id, "apex");
  const storedApex = await binding
    .prepare("SELECT plan_id, tier, plan_tier, plan_code FROM board_plan WHERE board_id='b'")
    .first<{ plan_id: string; tier: string; plan_tier: string; plan_code: string }>();
  assert.deepEqual(storedApex, { plan_id: "pro", tier: "premium", plan_tier: "apex", plan_code: "apex" });

  const downgraded = await updateBoardPlan(store, owner, { planId: "free" });
  assert.equal(downgraded.plan.id, "free");
  const storedFree = await binding
    .prepare("SELECT plan_id, tier, plan_tier, plan_code FROM board_plan WHERE board_id='b'")
    .first<{ plan_id: string; tier: string; plan_tier: string; plan_code: string }>();
  assert.deepEqual(storedFree, { plan_id: "free", tier: "free", plan_tier: "free", plan_code: "free" });
});

test("D1 0063 は board_billing と stripe_webhook_event の制約・部分一意インデックス・Webhook 同期を検証する", async () => {
  const binding = await mf.getD1Database("BILLING_UPGRADE");
  await migrate(binding, 0, 62);
  const exec = (statement: string) => binding.prepare(statement).run();
  await exec(
    "INSERT INTO user(id,name,email,created_at,updated_at) VALUES('u','A','billing-u@example.test',0,0),('v','B','billing-v@example.test',0,0)",
  );
  await exec("INSERT INTO board VALUES ('b1','u',0),('b2','v',0)");
  await migrate(binding, 63, Infinity);

  // Multiple NULL stripe_customer_id / stripe_subscription_id rows are allowed by partial unique indexes.
  await exec(
    "INSERT INTO board_billing(board_id,stripe_customer_id,stripe_subscription_id,subscription_status,cancel_at_period_end,last_event_created,updated_at) VALUES('b1',NULL,NULL,NULL,0,0,100),('b2',NULL,NULL,NULL,0,0,100)",
  );
  // Duplicate non-null customer/subscription IDs are rejected.
  await exec("UPDATE board_billing SET stripe_customer_id='cus_dup', stripe_subscription_id='sub_dup' WHERE board_id='b1'");
  await assert.rejects(exec("UPDATE board_billing SET stripe_customer_id='cus_dup' WHERE board_id='b2'"));
  await assert.rejects(exec("UPDATE board_billing SET stripe_subscription_id='sub_dup' WHERE board_id='b2'"));
  // CHECK constraints reject invalid status, non-boolean cancel_at_period_end, and negative last_event_created.
  await assert.rejects(exec("UPDATE board_billing SET subscription_status='invalid' WHERE board_id='b2'"));
  await assert.rejects(exec("UPDATE board_billing SET paid_offer='invalid' WHERE board_id='b2'"));
  await assert.rejects(exec("UPDATE board_billing SET cancel_at_period_end=2 WHERE board_id='b2'"));
  await assert.rejects(exec("UPDATE board_billing SET last_event_created=-1 WHERE board_id='b2'"));

  // Real D1 batch webhook synchronization + out-of-order protection.
  const store = createAppDatabase(binding);
  const secretKey = ["sk", "test", "9".repeat(24)].join("_");
  const webhookSecret = ["whsec", "test", "8".repeat(24)].join("_");
  const env = {
    TAKA_STAGE: "prd",
    STRIPE_SECRET_KEY: secretKey,
    STRIPE_WEBHOOK_SECRET: webhookSecret,
    STRIPE_PRICE_STANDARD_MONTHLY: "price_d1_standard",
    STRIPE_PRICE_PRO_MONTHLY: "price_d1_pro",
    STRIPE_PRICE_APEX_MONTHLY: "price_d1_apex",
    STRIPE_INTRO_COUPON_ID: "coupon_d1_30",
  };
  const nowSec = 1_760_000_000;
  const now = new Date(nowSec * 1000);
  const sign = (body: string) =>
    `t=${nowSec},v1=${createHmac("sha256", webhookSecret).update(`${nowSec}.${body}`).digest("hex")}`;

  const subObj = {
    id: "sub_d1_2",
    customer: "cus_d1_2",
    status: "active",
    current_period_end: nowSec + 30 * 86400,
    cancel_at_period_end: false,
    metadata: { board_id: "b2", taka_offer: "intro" },
    discounts: [{ coupon: env.STRIPE_INTRO_COUPON_ID, end: nowSec + 30 * 86400 }],
    items: { data: [{ price: { id: "price_d1_apex" } }] },
  };
  const body1 = JSON.stringify({
    id: "evt_d1_1",
    type: "customer.subscription.created",
    created: nowSec + 20,
    data: { object: subObj },
  });
  const synced = await processStripeWebhook(
    store,
    body1,
    sign(body1),
    env,
    now,
    async () => Response.json(subObj),
  );
  assert.deepEqual(synced, { received: true, boardId: "b2", planId: "apex" });
  const overview = await boardPlanOverview(store, "b2");
  assert.equal(overview.plan.id, "apex");
  const summary = await getBoardBillingSummary(store, "b2", env, now);
  assert.equal(summary.offer, "intro");
  const mail: string[] = [];
  const notify = () => deliverIntroNotices(store, env, {
    now, authSchema: "d1", origin: "https://example.test",
    send: async ({ to, text }) => { mail.push(to + text); },
  });
  await exec("UPDATE user SET email_verified=1 WHERE id='u'");
  assert.equal((await notify()).sent, 0);
  await exec("UPDATE user SET email_verified=1 WHERE id='v'");
  assert.equal((await notify()).sent, 1);
  assert.equal((await notify()).sent, 0);
  assert.equal(mail.length, 1);
  assert.match(mail[0], /^billing-v@example\.testApex.*\n.*¥6,000／月/);
  assert.equal(summary.managedByStripe, true);
  assert.equal(summary.status, "active");

  // Duplicate event is deduplicated via stripe_webhook_event.
  assert.deepEqual(await processStripeWebhook(store, body1, sign(body1), env, now), {
    received: true,
    duplicate: true,
  });

  // Older out-of-order event does not regress board_plan or board_billing.
  const staleBody = JSON.stringify({
    id: "evt_d1_stale",
    type: "customer.subscription.deleted",
    created: nowSec + 10,
    data: {
      object: {
        id: "sub_d1_2",
        customer: "cus_d1_2",
        status: "canceled",
        items: { data: [{ price: { id: "price_d1_apex" } }] },
      },
    },
  });
  assert.deepEqual(await processStripeWebhook(store, staleBody, sign(staleBody), env, now), {
    received: true,
    ignored: true,
  });
  assert.equal((await boardPlanOverview(store, "b2")).plan.id, "apex");
});

test("D1 0060 の追加型インデックス 10 件がすべて適用され、主要クエリで利用できる", async () => {
  const { results } = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (?,?,?,?,?,?,?,?,?,?)")
    .bind(
      "schedule_revision_board_idx",
      "work_proposal_decided_idx",
      "event_complete_task_idx",
      "event_reply_task_idx",
      "task_board_assigned_agent_idx",
      "task_board_intake_idx",
      "log_time_idx",
      "task_attachment_board_size_idx",
      "task_attachment_artifacts_idx",
      "task_board_blockable_idx",
    )
    .all<{ name: string }>();
  assert.equal(results.length, 10);
});

test("D1 のバッチ化により主要読取・詳細・コンテキスト・管理画面が最小往復かつ正しくデコードされる", async () => {
  const owner = { boardId: "one", userId: "u" };
  const now = new Date();
  const triagerId = "perf-triager";
  await run(
    "INSERT OR IGNORE INTO agent(id,board_id,name,created_at,route_intake) VALUES (?,?,?,?,1)",
    triagerId,
    owner.boardId,
    "架空の振分AI",
    now.getTime(),
  );
  const worker = { boardId: "one", agentId: "perf-reader" };
  const triager = { boardId: "one", agentId: triagerId };
  const taskItem = await writeTask(appDb, worker, { title: "バッチ検証タスク", projectId: "perf-project" });
  await recordEvent(appDb, worker, taskItem.id, "claim", { assignedOnly: false });
  const q = await recordEvent(appDb, worker, taskItem.id, "questions", {
    version: 1,
    message: "確認してください",
  });
  await recordEvent(appDb, owner, taskItem.id, "replies", {
    version: 2,
    questionId: q.latestEventId,
    message: "問題ありません",
  });

  function createMetered() {
    let calls = 0, statements = 0;
    const batches: number[] = [];
    const proxyStatements = new WeakMap<object, ReturnType<TestDB["prepare"]>>();
    const wrap = (stmt: ReturnType<TestDB["prepare"]>) => {
      const proxy: typeof stmt = new Proxy(stmt, {
        get(target, name) {
          if (name === "bind") return (...parameters: unknown[]) => wrap(target.bind(...parameters));
          if (name === "run" || name === "all" || name === "first" || name === "raw")
            return async (...parameters: unknown[]) => {
              calls++;
              statements++;
              return Reflect.apply(target[name], target, parameters);
            };
          return Reflect.get(target, name, target);
        },
      });
      proxyStatements.set(proxy, stmt);
      return proxy;
    };
    const binding = new Proxy(db, {
      get(target, name) {
        if (name === "prepare") return (statement: string) => wrap(target.prepare(statement));
        if (name === "batch") return async (prepared: ReturnType<TestDB["prepare"]>[]) => {
          calls++;
          statements += prepared.length;
          batches.push(prepared.length);
          return target.batch(prepared.map(statement => proxyStatements.get(statement) ?? statement));
        };
        return Reflect.get(target, name, target);
      },
    });
    return {
      db: createAppDatabase(binding),
      reset: () => { calls = 0; statements = 0; batches.length = 0; },
      stats: () => ({ calls, statements, batches: [...batches] }),
    };
  }

  const meter = createMetered();

  // 1. resolveSessionAccess & activeAgentAccess: 1 RTT each
  meter.reset();
  const sess = await resolveSessionAccess(meter.db, "u");
  assert.deepEqual(meter.stats(), { calls: 1, statements: 3, batches: [3] });
  assert.equal(sess.accepted, false);

  meter.reset();
  const agentAccess = await activeAgentAccess(meter.db, worker.agentId);
  assert.deepEqual(meter.stats(), { calls: 1, statements: 2, batches: [2] });
  assert.equal(agentAccess.actor.boardId, "one");
  assert.equal(agentAccess.actor.agentId, worker.agentId);

  // 2. ownerTaskDetail & detail & taskLatestKind
  meter.reset();
  const full = await ownerTaskDetail(meter.db, owner, taskItem.id);
  assert.equal(meter.stats().calls, 2);
  assert.equal(full.id, taskItem.id);
  assert.equal(full.events.length, 3);
  assert.equal(full.duplicateGroup.representativeId, null);
  assert.deepEqual(full.followupProposals, []);
  assert.equal(full.followupSource, null);

  meter.reset();
  const agentDetail = await detail(meter.db, worker, taskItem.id);
  assert.equal(meter.stats().calls, 2);
  assert.equal(agentDetail.events.length, 3);

  meter.reset();
  const latest = await taskLatestKind(meter.db, worker, taskItem.id);
  assert.deepEqual(meter.stats(), { calls: 1, statements: 1, batches: [] });
  assert.equal(latest.latestKind, "reply");

  // 3. updateInstructionsBatch (3 hooks -> 1 read batch + 1 write = 2 calls)
  const initialSummary = await listInstructionSummary(appDb, owner, {});
  meter.reset();
  const updatedRules = await updateInstructionsBatch(meter.db, owner, {
    version: initialSummary.version,
    changes: [
      { hook: "on_claim", instructions: "着手時の架空ルール" },
      { hook: "on_resume", instructions: "再開時の架空ルール" },
      { hook: "on_complete", instructions: "完了時の架空ルール" },
    ],
  });
  assert.equal(updatedRules.changed, true);
  assert.equal(meter.stats().calls, 2);
  assert.deepEqual(meter.stats().batches, [3]);

  // 4. resolveHayateContexts (task + instruction_overview -> 2 calls, no full-board scan)
  meter.reset();
  const ctx = await resolveHayateContexts(meter.db, owner, [
    { kind: "task", taskId: taskItem.id },
    { kind: "instruction_overview", projectId: "perf-project" },
  ]);
  assert.equal(meter.stats().calls, 2);
  assert.equal(ctx.length, 2);
  assert.equal(ctx[0]?.kind, "task");
  if (ctx[0]?.kind === "task") {
    assert.equal(ctx[0].title, "バッチ検証タスク");
    assert.equal(ctx[0].project, "架空の性能測定プロジェクト");
    assert.equal(ctx[0].messages.length, 3);
  }
  assert.equal(ctx[1]?.kind, "instruction_overview");
  if (ctx[1]?.kind === "instruction_overview") {
    const claimHook = ctx[1].hooks.find((h) => h.hook === "on_claim");
    assert.equal(claimHook?.boardConfigured, true);
    assert.match(claimHook?.instructions ?? "", /着手時の架空ルール/);
  }

  // 5. listIntake (1 batch of 4) & listAttachments (1 batch of 2)
  meter.reset();
  const intake = await listIntake(meter.db, triager);
  assert.deepEqual(meter.stats(), { calls: 1, statements: 4, batches: [4] });
  assert.ok(Array.isArray(intake.requests));

  meter.reset();
  const files = await listAttachments(meter.db, owner, taskItem.id, null);
  assert.deepEqual(meter.stats(), { calls: 1, statements: 2, batches: [2] });
  assert.deepEqual(files.attachments, []);

  // 6. health (1 batch of 7) & admin dashboard (1 batch of 15)
  meter.reset();
  const healthSnapshot = await health(meter.db, now);
  assert.deepEqual(meter.stats(), { calls: 1, statements: 7, batches: [7] });
  assert.equal(typeof healthSnapshot.waiting, "number");

  meter.reset();
  const dash = await dashboard(meter.db, now, 30);
  assert.deepEqual(meter.stats(), { calls: 1, statements: 15, batches: [15] });
  assert.equal(dash.series.length, 3);
  assert.equal(dash.portions.length, 4);
  assert.equal(dash.health.jobs.length, 4);

  // 7. generateDay preloads schedule histories in 1 query instead of N queries
  const sweepAt = new Date("2025-02-01T00:00:00+09:00");
  for (let i = 0; i < 3; i++) {
    await saveSchedule(
      appDb,
      worker,
      {
        title: `バッチ予定${i}`,
        brief: { goal: "確認", work: "巡回", done: "報告" },
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9 + i, minute: 0 },
      },
      sweepAt,
    );
  }
  meter.reset();
  const generated = await generateDay(meter.db, "2025-02-01", sweepAt);
  assert.ok(generated.written >= 3);
  assert.ok(meter.stats().batches.length >= 3);
  // 1 enabled-IDs query + 1 preloaded histories query + 1 batch per due schedule (no per-schedule history read)
  assert.equal(meter.stats().calls, 2 + meter.stats().batches.length);

  // 8. Single-SELECT authenticateBearer & authenticateOAuth, batched checkAlerts & maintainAttachments on D1
  const { createHash } = await import("node:crypto");
  const { authenticateBearer } = await import("../../src/server/tasks/identity.ts");
  const { authenticateOAuth } = await import("../../src/server/oauth/grants.ts");
  const { checkAlerts } = await import("../../src/server/alerts.ts");
  const { maintainAttachments } = await import("../../src/server/attachments/storage.ts");

  await run(
    `INSERT OR IGNORE INTO legal_acceptance(user_id,kind,version,accepted_at)
     SELECT 'u', kind, max(version), 1000 FROM legal_document GROUP BY kind`,
  );
  const bearerTok = "taka_" + "C".repeat(43);
  const oauthTok = "taka_mcp_" + "D".repeat(43);
  const futureMs = now.getTime() + 3_600_000;
  await run(
    "INSERT OR REPLACE INTO agent_credential(id,agent_id,token_hash,expires_at,created_at) VALUES ('perf-cred',?,?,?,?)",
    worker.agentId,
    createHash("sha256").update(bearerTok).digest("hex"),
    futureMs,
    now.getTime() - 1000,
  );
  await run(
    "INSERT OR REPLACE INTO mcp_grant(id,agent_id,client_hash,client_name,access_hash,access_until,refresh_hash,expires_at) VALUES ('perf-grant',?,'c','cli',?,?,'rhash',?)",
    worker.agentId,
    createHash("sha256").update(oauthTok).digest("hex"),
    futureMs,
    futureMs,
  );

  meter.reset();
  const bearerRes = await authenticateBearer(meter.db, `Bearer ${bearerTok}`, now);
  assert.deepEqual(meter.stats(), { calls: 1, statements: 1, batches: [] });
  assert.equal(bearerRes.accepted, true);
  if (bearerRes.accepted) await bearerRes.touchLastUsed?.();

  meter.reset();
  const bearerWarm = await authenticateBearer(meter.db, `Bearer ${bearerTok}`, new Date(now.getTime() + 30_000));
  assert.deepEqual(meter.stats(), { calls: 1, statements: 1, batches: [] });
  assert.equal(bearerWarm.accepted, true);
  if (bearerWarm.accepted) assert.equal(bearerWarm.touchLastUsed, undefined);

  meter.reset();
  const oauthRes = await authenticateOAuth(meter.db, oauthTok, now);
  assert.deepEqual(meter.stats(), { calls: 1, statements: 1, batches: [] });
  assert.equal(oauthRes.accepted, true);
  if (oauthRes.accepted) await oauthRes.touchLastUsed?.();

  // checkAlerts(includeList=false) starts with 1 batch of 3 and skips the final list SELECT.
  await checkAlerts(appDb, now.getTime(), false);
  meter.reset();
  const alertRes = await checkAlerts(meter.db, now.getTime() + 10, false);
  assert.equal(alertRes.incidents.length, 0);
  assert.deepEqual(meter.stats().batches, [3]);
  const callsWithoutList = meter.stats().calls;
  meter.reset();
  await checkAlerts(meter.db, now.getTime() + 20, true);
  assert.equal(meter.stats().calls, callsWithoutList + 1);

  // maintainAttachments deletes multiple garbage keys in 1 batched D1 DELETE.
  for (const key of ["garbage-1", "garbage-2", "garbage-3"]) {
    await run("INSERT OR REPLACE INTO attachment_cleanup(object_key,due_at,staged) VALUES (?,0,0)", key);
  }
  const deletedKeys: string[] = [];
  const fakeBucket = {
    async put() {},
    async get() { return null; },
    async delete(key: string) { deletedKeys.push(key); },
  };
  meter.reset();
  const sweepCounts = await maintainAttachments(meter.db, fakeBucket, now.getTime());
  assert.equal(sweepCounts.removed, 3);
  assert.equal(sweepCounts.failed, 0);
  assert.equal(deletedKeys.length, 3);
  // 1 lease-update + 1 single inArray delete + 1 select migrate + 1 remaining count = 4 calls (not 3 separate deletes).
  assert.equal(meter.stats().calls, 4);
});

test("D1 0079 は既存の live_session 行を引き継ぎつつ board_live_usage と精算カラムの制約・インデックスを追加する", async () => {
  const binding = await mf.getD1Database("LIVE_QUOTA_UPGRADE");
  await migrate(binding, 0, 78);
  const exec = (sql: string) => binding.prepare(sql).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES('u','A','live-upgrade@example.test',0,0)");
  await exec("INSERT INTO board VALUES ('b','u',0)");
  await exec("INSERT INTO live_session(id,user_id,board_id,expires_at,created_at) VALUES('legacy-ls','u','b',2000,1000)");
  await migrate(binding, 79, Infinity);

  const legacy = await binding
    .prepare("SELECT id, usage_month, reserved_seconds, actual_seconds, settled_at FROM live_session WHERE id='legacy-ls'")
    .first<{ id: string; usage_month: string | null; reserved_seconds: number | null; actual_seconds: number | null; settled_at: number | null }>();
  assert.deepEqual(legacy, {
    id: "legacy-ls",
    usage_month: null,
    reserved_seconds: null,
    actual_seconds: null,
    settled_at: null,
  });

  // CHECK constraints reject invalid months, negative seconds, and non-positive reservations.
  await assert.rejects(exec("INSERT INTO board_live_usage(board_id,month,used_seconds,updated_at) VALUES('b','2026-13',10,1)"));
  await assert.rejects(exec("INSERT INTO board_live_usage(board_id,month,used_seconds,updated_at) VALUES('b','2026-06',-1,1)"));
  await assert.rejects(exec("INSERT INTO live_session(id,user_id,board_id,expires_at,created_at,usage_month) VALUES('bad-m','u','b',2000,1000,'2026-00')"));
  await assert.rejects(exec("INSERT INTO live_session(id,user_id,board_id,expires_at,created_at,reserved_seconds) VALUES('bad-r','u','b',2000,1000,-1)"));
  await assert.rejects(exec("INSERT INTO live_session(id,user_id,board_id,expires_at,created_at,actual_seconds) VALUES('bad-a','u','b',2000,1000,-1)"));
  await assert.rejects(exec("INSERT INTO live_session(id,user_id,board_id,expires_at,created_at,settled_at) VALUES('bad-s','u','b',2000,1000,-1)"));

  // Valid board_live_usage row succeeds and is returned by boardPlanOverview.
  await exec("INSERT INTO board_live_usage(board_id,month,used_seconds,updated_at) VALUES('b','2026-08',95,1000)");
  const store = createAppDatabase(binding);
  const overview = await boardPlanOverview(store, "b", new Date("2026-08-10T03:00:00Z"));
  assert.equal(overview.usage.monthlyLiveSeconds, 95);
  assert.equal(overview.usage.monthlyLiveSecondsMonth, "2026-08");
});

test("D1 0081 は既存の notification_preference 行を updated_at=0 で引き継ぎ、負値制約と再有効化時刻の保持を適用する", async () => {
  const binding = await mf.getD1Database("PREF_UPDATED_UPGRADE");
  await migrate(binding, 0, 80);
  const exec = (sql: string) => binding.prepare(sql).run();
  await exec("INSERT INTO user(id,name,email,created_at,updated_at) VALUES('u','A','pref-upgrade@example.test',0,0)");
  await exec("INSERT INTO board VALUES ('b','u',0)");
  await exec("INSERT INTO notification_preference(user_id,topic,enabled) VALUES('u','completion',0),('u','schedule_start',1)");
  await migrate(binding, 81, Infinity);

  const migrated = await binding
    .prepare("SELECT topic, enabled, updated_at FROM notification_preference WHERE user_id='u' ORDER BY topic")
    .all<{ topic: string; enabled: number; updated_at: number }>();
  assert.deepEqual(migrated.results, [
    { topic: "completion", enabled: 0, updated_at: 0 },
    { topic: "schedule_start", enabled: 1, updated_at: 0 },
  ]);

  // Negative updated_at is rejected by the CHECK constraint.
  await assert.rejects(
    exec("INSERT INTO notification_preference(user_id,topic,enabled,updated_at) VALUES('u','question',1,-1)"),
  );

  // Re-enabling updates updated_at once, and idempotent saves preserve updated_at.
  const store = createAppDatabase(binding);
  const actor = { boardId: "b", userId: "u" };
  await setChannelPreference(store, actor, { channel: "email", topic: "completion", enabled: true }, 50_000);
  await setChannelPreference(store, actor, { channel: "email", topic: "completion", enabled: true }, 90_000);
  const updated = await binding
    .prepare("SELECT enabled, updated_at FROM notification_preference WHERE user_id='u' AND topic='completion'")
    .first<{ enabled: number; updated_at: number }>();
  assert.deepEqual(updated, { enabled: 1, updated_at: 50_000 });
});

