import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { deliverPending, type Mail } from "../../src/server/notifications/delivery.ts";
import { takeMentionPushNotice } from "../../src/server/notifications/mention-push.ts";
import {
  channelPreferences,
  setChannelPreference,
} from "../../src/server/notifications/preferences.ts";
import { configurePush, deliverPush } from "../../src/server/notifications/push.ts";
import {
  createTaskMemo,
  listTaskMemos,
  markTaskMemosRead,
  resolveMemoMentions,
} from "../../src/server/tasks/memos.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  detail,
  listTasks,
  ownerTaskDetail,
  recordEvent,
  saveRequest,
} from "../../src/server/tasks/service.ts";
import {
  acceptInviteToken,
  createInviteLink,
  removeMember,
  updateProjectPreferences,
} from "../../src/server/tasks/sharing.ts";

const ownerA = { boardId: "b1", userId: "u1" };
const userEditor = { boardId: "b2", userId: "u2" };
const userAdmin = { boardId: "b3", userId: "u3" };
const userViewer = { boardId: "b4", userId: "u4" };
const userOutsider = { boardId: "b5", userId: "u5" };
const aiA1 = { boardId: "b1", agentId: "a1" };
const ORIGIN = "https://taka.example.test";
const pushSecret = JSON.stringify(
  generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }),
);

async function setupFixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT, emailVerified INTEGER DEFAULT 1, email_verified INTEGER DEFAULT 1);
    INSERT INTO user(id, name, email, emailVerified) VALUES
      ('u1', 'Owner Alice', 'owner@example.test', 1),
      ('u2', '田中', 'editor@example.test', 1),
      ('u3', '田中太郎', 'admin@example.test', 1),
      ('u4', 'Viewer Dave', 'viewer@example.test', 1),
      ('u5', 'Outsider Eve', 'outsider@example.test', 1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board(id, owner_id, created_at) VALUES
      ('b1', 'u1', 1000),
      ('b2', 'u2', 1000),
      ('b3', 'u3', 1000),
      ('b4', 'u4', 1000),
      ('b5', 'u5', 1000);
    INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, updated_at) VALUES
      ('b1', 'pro', 'pro', 'pro', 1000);
    INSERT INTO agent(id, board_id, name, created_at) VALUES
      ('a1', 'b1', 'Alpha AI', 1000);
    INSERT INTO legal_acceptance(user_id, kind, version, accepted_at)
      SELECT u.id, l.kind, max(l.version), 1000
      FROM user u CROSS JOIN legal_document l
      GROUP BY u.id, l.kind;
  `);
  const db = localDatabase(sqlite);
  const sharedProj = await saveProject(db, ownerA, { name: "Shared Alpha", color: "#205bda" });
  const privateProj = await saveProject(db, ownerA, { name: "Owner Secret", color: "#09977d" });

  const join = async (actor: typeof userEditor, role: "editor" | "admin" | "viewer", email: string) => {
    const link = await createInviteLink(
      db,
      ownerA,
      sharedProj.id,
      { role, expiresInDays: 7 },
      { origin: ORIGIN },
    );
    const token = link.url.split("/invite/")[1]!;
    await acceptInviteToken(db, actor, { token }, { email, emailVerified: true });
  };
  await join(userEditor, "editor", "editor@example.test");
  await join(userAdmin, "admin", "admin@example.test");
  await join(userViewer, "viewer", "viewer@example.test");
  sqlite.prepare("UPDATE project_member SET joined_at = ?").run(10_000);

  return { sqlite, db, sharedProj, privateProj };
}

test("resolveMemoMentions は最長一致・@全員・メール非誤爆・自分自身除外を正しく判定する", () => {
  const members = [
    { userId: "u1", name: "Owner Alice" },
    { userId: "u2", name: "田中" },
    { userId: "u3", name: "田中太郎" },
    { userId: "u4", name: "Viewer Dave" },
  ];

  // Longest-name match (@田中太郎 must NOT also match @田中) and email local-part protection
  const r1 = resolveMemoMentions(
    "contact@田中.example.test は無視して @田中太郎 と @Owner Alice に確認",
    members,
    "u4",
  );
  assert.equal(r1.mentionAll, false);
  assert.deepEqual(r1.mentionUserIds, ["u1", "u3"]);
  assert.deepEqual(r1.notifyUserIds, ["u1", "u3"]);

  // Self-mention is strictly excluded from mentionUserIds and notifyUserIds
  const r2 = resolveMemoMentions("@Owner Alice 自分の備忘録", members, "u1", ["u1", "unknown-id"]);
  assert.deepEqual(r2.mentionUserIds, []);
  assert.deepEqual(r2.notifyUserIds, []);

  // @全員 notifies every active project member except the author
  const r3 = resolveMemoMentions("@全員 今週の進め方を揃えたいです", members, "u2");
  assert.equal(r3.mentionAll, true);
  assert.deepEqual(r3.notifyUserIds, ["u1", "u3", "u4"]);
});

test("共有プロジェクトでは viewer を含む全メンバーがチームメモを閲覧・投稿でき、AI/MCP・非メンバー・未共有タスクから完全隔離される", async (t) => {
  const { db, sqlite, sharedProj, privateProj } = await setupFixture(t);
  const sharedTask = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "共有タスク",
    description: "仕様レビューをお願いします",
    projectId: sharedProj.id,
  });
  const privateTask = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "個人タスク",
    description: "非公開メモ",
    projectId: privateProj.id,
  });

  // Personal (unshared) task: list returns isShared=false, create is 403
  const privList = await listTaskMemos(db, ownerA, privateTask.id);
  assert.equal(privList.isShared, false);
  assert.equal(privList.canPost, false);
  assert.deepEqual(privList.memos, []);
  await assert.rejects(
    () => createTaskMemo(db, ownerA, privateTask.id, { body: "個人タスクへのメモ" }),
    { status: 403, message: /共有プロジェクトのタスクでのみ/ },
  );

  // Outsider gets 404 on list/create/read
  await assert.rejects(() => listTaskMemos(db, userOutsider, sharedTask.id), { status: 404 });
  await assert.rejects(
    () => createTaskMemo(db, userOutsider, sharedTask.id, { body: "侵入メモ" }),
    { status: 404 },
  );
  await assert.rejects(() => markTaskMemosRead(db, userOutsider, sharedTask.id), { status: 404 });

  // AI agent is strictly forbidden (403)
  await assert.rejects(() => listTaskMemos(db, aiA1, sharedTask.id), { status: 403 });
  await assert.rejects(
    () => createTaskMemo(db, aiA1, sharedTask.id, { body: "AIからの投稿" }),
    { status: 403 },
  );
  await assert.rejects(() => markTaskMemosRead(db, aiA1, sharedTask.id), { status: 403 });

  // Viewer CAN read and post a team memo with @mention
  const secretMemoText = "SECRET_HUMAN_ONLY_MEMO @Owner Alice これだけは AI に見せず人で方針決めしましょう";
  const viewerBefore = await listTaskMemos(db, userViewer, sharedTask.id);
  assert.equal(viewerBefore.isShared, true);
  assert.equal(viewerBefore.canPost, true);
  assert.equal(viewerBefore.members.length, 4);

  const posted = await createTaskMemo(
    db,
    userViewer,
    sharedTask.id,
    { body: secretMemoText },
    50_000,
  );
  assert.equal(posted.memo.authorUserId, userViewer.userId);
  assert.equal(posted.memo.authorRole, "viewer");
  assert.deepEqual(posted.memo.mentionUserIds, [ownerA.userId]);
  assert.equal(posted.memo.isMine, true);

  // Author's own post is already read; Owner sees 1 unread + 1 unreadMention
  const viewerAfter = await listTaskMemos(db, userViewer, sharedTask.id);
  assert.equal(viewerAfter.unreadCount, 0);
  assert.equal(viewerAfter.unreadMentionCount, 0);

  const ownerView = await listTaskMemos(db, ownerA, sharedTask.id);
  assert.equal(ownerView.unreadCount, 1);
  assert.equal(ownerView.unreadMentionCount, 1);
  assert.equal(ownerView.memos[0]!.mentionsMe, true);

  // Mark read clears unread counters
  await markTaskMemosRead(db, ownerA, sharedTask.id, 55_000);
  const ownerAfterRead = await listTaskMemos(db, ownerA, sharedTask.id);
  assert.equal(ownerAfterRead.unreadCount, 0);
  assert.equal(ownerAfterRead.unreadMentionCount, 0);

  // Strict AI/MCP isolation: detail(), listTasks(), and ownerTaskDetail() never expose team memos
  await recordEvent(db, aiA1, sharedTask.id, "claim", { assignedOnly: false });
  const aiDetail = await detail(db, aiA1, sharedTask.id);
  const aiList = await listTasks(db, aiA1, new URLSearchParams());
  const humanDetail = await ownerTaskDetail(db, ownerA, sharedTask.id);
  for (const payload of [aiDetail, aiList, humanDetail]) {
    const serialized = JSON.stringify(payload);
    assert.doesNotMatch(serialized, /SECRET_HUMAN_ONLY_MEMO/);
    assert.doesNotMatch(serialized, /"memos"/);
  }

  // Archived shared project: owner can still read existing memos (canPost=false), posting is 403, member gets 404
  sqlite.prepare("UPDATE project SET archived_at = ? WHERE id = ?").run(58_000, sharedProj.id);
  const ownerArchived = await listTaskMemos(db, ownerA, sharedTask.id);
  assert.equal(ownerArchived.canPost, false);
  assert.equal(ownerArchived.archived, true);
  assert.equal(ownerArchived.memos.length, 1);
  await assert.rejects(
    () => createTaskMemo(db, ownerA, sharedTask.id, { body: "アーカイブ後メモ" }, 60_000),
    { status: 403 },
  );
  await assert.rejects(() => listTaskMemos(db, userViewer, sharedTask.id), { status: 404 });

  // DB CHECK constraints reject blank body, NUL byte, non-array JSON, and invalid preference channel
  assert.throws(
    () =>
      sqlite
        .prepare(
          "INSERT INTO task_memo(id,board_id,task_id,project_id,author_user_id,body,mention_user_ids,mention_all,created_at) VALUES ('m1','b1',?,?,?, '   ', '[]', 0, 100)",
        )
        .run(sharedTask.id, sharedProj.id, ownerA.userId),
    /CHECK constraint/,
  );
  assert.throws(
    () =>
      sqlite
        .prepare(
          "INSERT INTO task_memo(id,board_id,task_id,project_id,author_user_id,body,mention_user_ids,mention_all,created_at) VALUES ('m2','b1',?,?,?, 'ok', '{}', 0, 100)",
        )
        .run(sharedTask.id, sharedProj.id, ownerA.userId),
    /CHECK constraint/,
  );
  assert.throws(
    () =>
      sqlite
        .prepare("INSERT INTO mention_notification_preference VALUES ('u1', 'sms', 1, 0)")
        .run(),
    /CHECK constraint/,
  );
});

test("@メンションはプライバシー保護された固定文面でメール・Push配信され、通知設定・プロジェクトミュート・脱退を即時反映する", async (t) => {
  const { db, sqlite, sharedProj } = await setupFixture(t);
  const task = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "極秘プロジェクト計画",
    description: "詳細",
    projectId: sharedProj.id,
  });

  // Register push devices for ownerA, userEditor, userViewer at an early timestamp
  const epOwner = "https://fcm.googleapis.com/fcm/send/owner-device-1";
  const epEditor = "https://fcm.googleapis.com/fcm/send/editor-device-1";
  const epViewer = "https://fcm.googleapis.com/fcm/send/viewer-device-1";
  await configurePush(db, ownerA, pushSecret, { endpoint: epOwner, enabled: true });
  await configurePush(db, userEditor, pushSecret, { endpoint: epEditor, enabled: true });
  await configurePush(db, userViewer, pushSecret, { endpoint: epViewer, enabled: true });
  sqlite.prepare("UPDATE push_subscription SET registered_at = ?").run(10_000);

  // Default mention channel preferences are ON for both email & push
  const prefs = await channelPreferences(db, ownerA);
  assert.equal(prefs.email.mention, true);
  assert.equal(prefs.push.mention, true);

  // Viewer posts @Owner Alice -> enqueues email & push for Owner Alice ONLY (not viewer, not editor)
  const t1 = 100_000;
  await createTaskMemo(
    db,
    userViewer,
    task.id,
    { body: "@Owner Alice TOP_SECRET_BODY 確認お願いします" },
    t1,
  );

  const sentMails: Mail[] = [];
  const mailResult = await deliverPending(db, {
    origin: ORIGIN,
    authSchema: "local",
    now: () => t1 + 1000,
    send: async (mail) => {
      sentMails.push(mail);
    },
  });
  assert.equal(mailResult.sent, 1);
  assert.equal(sentMails.length, 1);
  assert.equal(sentMails[0]!.to, "owner@example.test");
  assert.equal(sentMails[0]!.subject, "鷹 | 共有プロジェクトのチームメモでメンションされました");
  assert.match(sentMails[0]!.text, new RegExp(`${ORIGIN}/app#tasks/${task.id}`));
  // Strict privacy: zero memo body, zero author name, zero task title in email
  assert.doesNotMatch(sentMails[0]!.text, /TOP_SECRET_BODY|Viewer Dave|極秘プロジェクト計画/);

  // Web Push delivery & notice consumption
  const pushedEndpoints: string[] = [];
  const pushResult = await deliverPush(
    db,
    pushSecret,
    ORIGIN,
    async (url) => {
      pushedEndpoints.push(String(url));
      return new Response(null, { status: 201 });
    },
    t1 + 1000,
  );
  assert.equal(pushResult.sent, 1);
  assert.deepEqual(pushedEndpoints, [epOwner]);

  const notice1 = await takeMentionPushNotice(db, ownerA, { endpoint: epOwner }, t1 + 2000);
  assert.deepEqual(notice1, { topic: "mention", taskId: task.id });
  // Second consume returns null
  assert.equal(await takeMentionPushNotice(db, ownerA, { endpoint: epOwner }, t1 + 2000), null);
  // Viewer did not get a self-mention push
  assert.equal(await takeMentionPushNotice(db, userViewer, { endpoint: epViewer }, t1 + 2000), null);

  // Opt-out controls:
  // 1. ownerA disables mention email, userEditor mutes project push, userViewer removed before delivery
  const t2 = 200_000;
  await setChannelPreference(db, ownerA, { channel: "email", topic: "mention", enabled: false }, t2);
  await updateProjectPreferences(db, userEditor, sharedProj.id, { pushEnabled: false }, new Date(t2));

  // Admin Carol posts @全員 -> ownerA gets push (email muted), userEditor gets email (push muted), userViewer gets both initially
  const t3 = 210_000;
  await createTaskMemo(db, userAdmin, task.id, { body: "@全員 進捗共有です" }, t3);

  // Remove viewer BEFORE cron runs -> live re-check skips viewer's email & push!
  await removeMember(db, ownerA, sharedProj.id, userViewer.userId);

  sentMails.length = 0;
  const mailResult2 = await deliverPending(db, {
    origin: ORIGIN,
    authSchema: "local",
    now: () => t3 + 1000,
    send: async (mail) => {
      sentMails.push(mail);
    },
  });
  assert.deepEqual(
    sentMails.map((m) => m.to),
    ["editor@example.test"],
  );
  assert.equal(mailResult2.sent, 1);
  assert.equal(mailResult2.skipped, 1); // removed viewer skipped

  pushedEndpoints.length = 0;
  const pushResult2 = await deliverPush(
    db,
    pushSecret,
    ORIGIN,
    async (url) => {
      pushedEndpoints.push(String(url));
      return new Response(null, { status: 201 });
    },
    t3 + 1000,
  );
  assert.deepEqual(pushedEndpoints, [epOwner]);
  assert.equal(pushResult2.sent, 1);
  assert.equal(pushResult2.skipped, 1); // removed viewer skipped

  // Re-enabling mention email for ownerA later must NOT replay earlier mentions
  await setChannelPreference(db, ownerA, { channel: "email", topic: "mention", enabled: true }, t3 + 5000);
  sentMails.length = 0;
  const replay = await deliverPending(db, {
    origin: ORIGIN,
    authSchema: "local",
    now: () => t3 + 6000,
    send: async (mail) => {
      sentMails.push(mail);
    },
  });
  assert.equal(replay.sent, 0);
  assert.equal(sentMails.length, 0);

  // Idempotent opt-in re-save must NOT advance updatedAt and suppress already-queued mention notifications
  const t4 = 300_000;
  await setChannelPreference(db, ownerA, { channel: "email", topic: "mention", enabled: false }, t4 - 10_000);
  await setChannelPreference(db, ownerA, { channel: "email", topic: "mention", enabled: true }, t4 - 5_000);
  await createTaskMemo(db, userEditor, task.id, { body: "@Owner Alice 冪等保存テスト" }, t4);
  // Idempotent re-save at t4 + 500 must NOT suppress the memo queued at t4
  await setChannelPreference(db, ownerA, { channel: "email", topic: "mention", enabled: true }, t4 + 500);
  sentMails.length = 0;
  const idemMail = await deliverPending(db, {
    origin: ORIGIN,
    authSchema: "local",
    now: () => t4 + 1000,
    send: async (mail) => {
      sentMails.push(mail);
    },
  });
  assert.equal(idemMail.sent, 1);
  assert.equal(sentMails.length, 1);
  // Drain push from t4
  await deliverPush(db, pushSecret, ORIGIN, async () => new Response(null, { status: 201 }), t4 + 1000);

  // Live opt-out AFTER enqueueing and BEFORE delivery skips both email & push
  const t5 = 400_000;
  await createTaskMemo(db, userEditor, task.id, { body: "@Owner Alice 配信前ミュート確認" }, t5);
  await setChannelPreference(db, ownerA, { channel: "email", topic: "mention", enabled: false }, t5 + 500);
  await setChannelPreference(db, ownerA, { channel: "push", topic: "mention", enabled: false }, t5 + 500);
  sentMails.length = 0;
  const liveEmailSkip = await deliverPending(db, {
    origin: ORIGIN,
    authSchema: "local",
    now: () => t5 + 1000,
    send: async (mail) => {
      sentMails.push(mail);
    },
  });
  assert.equal(liveEmailSkip.sent, 0);
  assert.equal(liveEmailSkip.skipped, 1);
  pushedEndpoints.length = 0;
  const livePushSkip = await deliverPush(
    db,
    pushSecret,
    ORIGIN,
    async (url) => {
      pushedEndpoints.push(String(url));
      return new Response(null, { status: 201 });
    },
    t5 + 1000,
  );
  assert.equal(livePushSkip.sent, 0);
  assert.equal(livePushSkip.skipped, 1);
  assert.deepEqual(pushedEndpoints, []);
});
