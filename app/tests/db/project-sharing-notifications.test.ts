import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import type { GatewayRun } from "../../src/server/intake-runner/gemini-gateway.ts";
import { deliverPending, type Mail } from "../../src/server/notifications/delivery.ts";
import { pendingMemberPush, takeMemberPushNotice } from "../../src/server/notifications/member-push.ts";
import {
  setChannelPreference,
  setPreference,
} from "../../src/server/notifications/preferences.ts";
import { deliverPush } from "../../src/server/notifications/push.ts";
import { manageSchedule } from "../../src/server/schedules/service.ts";
import { askBoard } from "../../src/server/tasks/ask.ts";
import { resolveHayateContexts } from "../../src/server/tasks/hayate-contexts.ts";
import { selectHayateTools } from "../../src/server/tasks/hayate-tools.ts";
import { updateInstructions } from "../../src/server/tasks/instructions.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  boardSnapshot,
  pendingTodoBadgeCount,
  recordEvent,
  saveRequest,
  snoozeQuestion,
  writeTask,
} from "../../src/server/tasks/service.ts";
import {
  acceptInviteToken,
  createInviteLink,
  removeMember,
  updateMemberRole,
  updateProjectPreferences,
} from "../../src/server/tasks/sharing.ts";
import { listTodoNotices } from "../../src/server/tasks/todo-notices.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";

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
      ('u2', 'Editor Bob', 'editor@example.test', 1),
      ('u3', 'Admin Carol', 'admin@example.test', 1),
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
      ('a1', 'b1', 'Alpha AI', 1000),
      ('a2', 'b2', 'Bob AI', 1000);
    INSERT INTO legal_acceptance(user_id, kind, version, accepted_at)
      SELECT u.id, l.kind, max(l.version), 1000
      FROM user u CROSS JOIN legal_document l
      GROUP BY u.id, l.kind;
  `);
  const db = localDatabase(sqlite);

  const sharedProj = await saveProject(db, ownerA, { name: "Shared Alpha", color: "#205bda" });
  const privateProj = await saveProject(db, ownerA, { name: "Owner Secret", color: "#09977d" });

  // Join u2 (editor), u3 (admin), u4 (viewer) at an early timestamp so subsequent events are after joined_at.
  const join = async (actor: typeof userEditor, role: "editor" | "admin" | "viewer", email: string) => {
    const link = await createInviteLink(db, ownerA, sharedProj.id, { role, expiresInDays: 7 }, { origin: ORIGIN });
    const token = link.url.split("/invite/")[1]!;
    await acceptInviteToken(db, actor, { token }, { email, emailVerified: true });
  };
  await join(userEditor, "editor", "editor@example.test");
  await join(userAdmin, "admin", "admin@example.test");
  await join(userViewer, "viewer", "viewer@example.test");
  // Pin joined_at to an early deterministic timestamp for notification time-window tests.
  sqlite.prepare("UPDATE project_member SET joined_at = ?").run(10_000);

  return { sqlite, db, sharedProj, privateProj };
}

function mockGateway(parts: object[]) {
  const queries: Record<string, unknown>[] = [];
  const run: GatewayRun = async (request) => {
    queries.push(request.query as Record<string, unknown>);
    const next = parts.shift() ?? { text: "承知しました。" };
    return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [next] } }],
    });
  };
  return {
    queries,
    env: {
      TAKA_STAGE: "dev",
      INTAKE_GATEWAY: "taka-intake-dev",
      GEMINI_API_KEY: "test",
      AI_LIMIT: { limit: async () => ({ success: true }) },
      AI: { gateway: () => ({ run }) },
    },
  };
}

test("updateProjectPreferences: 所有者・メンバーの個別設定、閲覧者の showInTodo 403、Todo バッジ・お知らせ反映", async (t) => {
  const { db, sqlite, sharedProj, privateProj } = await setupFixture(t);

  // Validation errors
  await assert.rejects(
    () => updateProjectPreferences(db, aiA1, sharedProj.id, { emailEnabled: false }),
    (e: unknown) => e instanceof TaskError && e.status === 403,
  );
  await assert.rejects(
    () => updateProjectPreferences(db, ownerA, sharedProj.id, {}),
    (e: unknown) => e instanceof TaskError && e.status === 400,
  );
  await assert.rejects(
    () => updateProjectPreferences(db, ownerA, sharedProj.id, { showInTodo: "yes" }),
    (e: unknown) => e instanceof TaskError && e.status === 400,
  );
  await assert.rejects(
    () => updateProjectPreferences(db, userOutsider, sharedProj.id, { emailEnabled: false }),
    (e: unknown) => e instanceof TaskError && e.status === 404,
  );

  // Viewer cannot enable showInTodo, but can toggle email/push
  await assert.rejects(
    () => updateProjectPreferences(db, userViewer, sharedProj.id, { showInTodo: true }),
    (e: unknown) => e instanceof TaskError && e.status === 403,
  );
  const viewerSaved = await updateProjectPreferences(db, userViewer, sharedProj.id, {
    emailEnabled: false,
    pushEnabled: false,
  });
  assert.deepEqual(viewerSaved.preferences, {
    showInTodo: false,
    emailEnabled: false,
    pushEnabled: false,
  });

  // Create question + stalled notice in sharedProj and privateProj
  const sharedTask = await writeTask(db, aiA1, { title: "共有質問", projectId: sharedProj.id });
  const c1 = await recordEvent(db, aiA1, sharedTask.id, "claim", { version: 0, assignedOnly: false });
  await recordEvent(db, aiA1, sharedTask.id, "questions", { version: c1.version, message: "確認をお願いします" });

  const privateTask = await writeTask(db, aiA1, { title: "非公開質問", projectId: privateProj.id });
  const c2 = await recordEvent(db, aiA1, privateTask.id, "claim", { version: 0, assignedOnly: false });
  await recordEvent(db, aiA1, privateTask.id, "questions", { version: c2.version, message: "所有者のみ確認" });

  const ownerTodoTask = await saveRequest(db, ownerA, {
    title: "所有者担当の共有作業",
    projectId: sharedProj.id,
    assignedToOwner: true,
    requestId: randomUUID(),
  });
  assert.ok(ownerTodoTask.id);

  // Also add an owner-board stalled task in sharedProj to test todoNoticeQueries filtering
  const stalledTask = await writeTask(db, aiA1, { title: "共有停滞タスク", projectId: sharedProj.id });
  await recordEvent(db, aiA1, stalledTask.id, "claim", { version: 0, assignedOnly: false });
  // 2 hours after claim -> stalledTask crosses the 60-minute stall threshold naturally
  const now = new Date(Date.now() + 2 * 3600_000);

  // Initially owner sees: shared question + private question + ownerTodoTask = 3
  assert.equal(await pendingTodoBadgeCount(db, ownerA, now), 3);
  assert.equal((await listTodoNotices(db, ownerA, now)).some((n) => n.taskId === stalledTask.id), true);
  // Editor sees shared question = 1 and stalled notice
  assert.equal(await pendingTodoBadgeCount(db, userEditor, now), 1);
  assert.equal((await listTodoNotices(db, userEditor, now)).some((n) => n.taskId === stalledTask.id), true);

  // Owner hides sharedProj from Todo
  const ownerPref = await updateProjectPreferences(db, ownerA, sharedProj.id, { showInTodo: false });
  assert.deepEqual(ownerPref.preferences, {
    showInTodo: false,
    emailEnabled: true,
    pushEnabled: true,
  });
  // Owner badge drops to 1 (only privateProj question remains), stalled notice hidden
  assert.equal(await pendingTodoBadgeCount(db, ownerA, now), 1);
  assert.equal((await listTodoNotices(db, ownerA, now)).some((n) => n.taskId === stalledTask.id), false);
  // boardSnapshot exposes owner's per-project preferences too
  const ownerSnap = await boardSnapshot(db, ownerA);
  const ownerSharedRow = ownerSnap.projects.find((p) => p.id === sharedProj.id);
  assert.deepEqual(ownerSharedRow?.preferences, {
    showInTodo: false,
    emailEnabled: true,
    pushEnabled: true,
  });
  // Editor is unaffected by owner's showInTodo=false
  assert.equal(await pendingTodoBadgeCount(db, userEditor, now), 1);

  // Editor hides sharedProj from Todo (preserving emailEnabled/pushEnabled on partial patch)
  await updateProjectPreferences(db, userEditor, sharedProj.id, { emailEnabled: false });
  const editorPref = await updateProjectPreferences(db, userEditor, sharedProj.id, { showInTodo: false });
  assert.deepEqual(editorPref.preferences, {
    showInTodo: false,
    emailEnabled: false,
    pushEnabled: true,
  });
  assert.equal(await pendingTodoBadgeCount(db, userEditor, now), 0);
  assert.equal((await listTodoNotices(db, userEditor, now)).some((n) => n.taskId === stalledTask.id), false);

  // Re-enable for owner restores count & notices
  await updateProjectPreferences(db, ownerA, sharedProj.id, { showInTodo: true });
  assert.equal(await pendingTodoBadgeCount(db, ownerA, now), 3);

  // Downgrading editor to viewer forces show_in_todo=0 and blocks re-enabling
  await updateProjectPreferences(db, userEditor, sharedProj.id, { showInTodo: true });
  await updateMemberRole(db, ownerA, sharedProj.id, userEditor.userId, { role: "viewer" });
  assert.equal(await pendingTodoBadgeCount(db, userEditor, now), 0);
  await assert.rejects(
    () => updateProjectPreferences(db, userEditor, sharedProj.id, { showInTodo: true }),
    (e: unknown) => e instanceof TaskError && e.status === 403,
  );
  // Viewer toggling emailEnabled keeps showInTodo=false even if DB had stale 1
  sqlite
    .prepare("UPDATE project_member_preference SET show_in_todo = 1 WHERE project_id = ? AND user_id = ?")
    .run(sharedProj.id, userEditor.userId);
  const repaired = await updateProjectPreferences(db, userEditor, sharedProj.id, { pushEnabled: false });
  assert.equal(repaired.preferences.showInTodo, false);
  assert.equal(repaired.preferences.pushEnabled, false);

  // Concurrent downgrade race: editor downgraded to viewer right before preference write batch
  const rawPrepare = sqlite.prepare.bind(sqlite);
  let downgradeOnBatch = false;
  sqlite.prepare = ((sqlText: string) => {
    if (downgradeOnBatch && /insert into [`"]project_member_preference[`"]/i.test(sqlText)) {
      downgradeOnBatch = false;
      rawPrepare("UPDATE project_member SET role = 'viewer' WHERE project_id = ? AND user_id = ?").run(
        sharedProj.id,
        userEditor.userId,
      );
    }
    return rawPrepare(sqlText);
  }) as typeof sqlite.prepare;
  try {
    // Restore editor role + showInTodo=true, then race downgrade on { showInTodo: true } -> 403 via requiredLevel SQL guard
    rawPrepare("UPDATE project_member SET role = 'editor' WHERE project_id = ? AND user_id = ?").run(
      sharedProj.id,
      userEditor.userId,
    );
    await updateProjectPreferences(db, userEditor, sharedProj.id, { showInTodo: false });
    downgradeOnBatch = true;
    await assert.rejects(
      () => updateProjectPreferences(db, userEditor, sharedProj.id, { showInTodo: true }),
      (e: unknown) => e instanceof TaskError && e.status === 403,
    );

    // Restore editor role + showInTodo=true, then race downgrade on { emailEnabled: false } -> effectiveShowInTodo forces showInTodo=false
    rawPrepare("UPDATE project_member SET role = 'editor' WHERE project_id = ? AND user_id = ?").run(
      sharedProj.id,
      userEditor.userId,
    );
    await updateProjectPreferences(db, userEditor, sharedProj.id, { showInTodo: true, emailEnabled: true });
    downgradeOnBatch = true;
    const raced = await updateProjectPreferences(db, userEditor, sharedProj.id, { emailEnabled: false });
    assert.equal(raced.preferences.emailEnabled, false);
    assert.equal(raced.preferences.showInTodo, false);
  } finally {
    sqlite.prepare = rawPrepare;
  }
});

test("マルチメール配信: 質問は編集者・管理者のみ（閲覧者除外）、完了/開始/未着手は全員対象、プロジェクト別・参加時刻・退室を検証", async (t) => {
  const { db, sqlite, sharedProj, privateProj } = await setupFixture(t);
  const sent: Mail[] = [];
  const flush = (nowMs: number, authSchema: "local" | "d1" = "local") =>
    deliverPending(db, {
      origin: ORIGIN,
      authSchema,
      now: () => nowMs,
      send: async (mail) => {
        sent.push(mail);
      },
    });

  // Enable schedule_start and schedule_overdue email for everyone who wants it
  for (const actor of [ownerA, userEditor, userAdmin, userViewer]) {
    await setPreference(db, actor, { topic: "schedule_start", enabled: true });
    await setChannelPreference(db, actor, { channel: "email", topic: "schedule_overdue", enabled: true }, 10_000);
  }

  // 1. Question in sharedProj: owner + editor + admin receive; viewer EXCLUDED
  const qTask = await writeTask(db, aiA1, { title: "機密タイトル共有質問", projectId: sharedProj.id });
  const qc = await recordEvent(db, aiA1, qTask.id, "claim", { version: 0, assignedOnly: false });
  const qq = await recordEvent(db, aiA1, qTask.id, "questions", { version: qc.version, message: "機密本文" });
  const t1 = Date.now() + 5_000;
  // Run twice to flush up to 5-per-batch and verify no duplicates
  await flush(t1);
  await flush(t1 + 1_000);
  const qRecipients = sent
    .filter((m) => m.subject.includes("質問"))
    .map((m) => m.to)
    .sort();
  assert.deepEqual(qRecipients, ["admin@example.test", "editor@example.test", "owner@example.test"]);
  // Viewer must not even be enqueued in member_notification_delivery for questions
  assert.equal(
    (
      sqlite
        .prepare("SELECT COUNT(*) AS n FROM member_notification_delivery WHERE user_id = 'u4' AND topic = 'question'")
        .get() as { n: number }
    ).n,
    0,
  );
  // Privacy: never leak task title or body in mail
  for (const mail of sent) {
    assert.doesNotMatch(mail.text, /機密タイトル|機密本文/);
    assert.match(mail.text, new RegExp(`/app#tasks/${qTask.id}`));
  }

  // 2. Owner opts out of sharedProj email + editor opts out of sharedProj email -> completion goes to admin + viewer ONLY
  sent.length = 0;
  await updateProjectPreferences(db, ownerA, sharedProj.id, { emailEnabled: false });
  await updateProjectPreferences(db, userEditor, sharedProj.id, { emailEnabled: false });
  const qr = await recordEvent(db, userAdmin, qTask.id, "replies", {
    version: qq.version,
    questionId: qq.latestEventId,
    message: "進めてください",
  });
  const qres = await recordEvent(db, aiA1, qTask.id, "resume", { version: qr.version, message: "再開します" });
  await recordEvent(db, aiA1, qTask.id, "complete", { version: qres.version, message: "完了しました" });
  const t2 = Date.now() + 10_000;
  await flush(t2);
  await flush(t2 + 1_000);
  assert.deepEqual(
    sent.filter((m) => m.subject.includes("完了")).map((m) => m.to).sort(),
    ["admin@example.test", "viewer@example.test"],
  );

  // Re-enabling emailEnabled while joined_at is still before qTask completion MUST NOT replay the muted completion!
  sent.length = 0;
  await updateProjectPreferences(db, userEditor, sharedProj.id, { emailEnabled: true }, new Date(t2 + 2_000));
  await flush(t2 + 3_000);
  assert.equal(sent.length, 0);

  // 3. Owner still receives email for privateProj (opt-out is per-project only!)
  sent.length = 0;
  const pTask = await writeTask(db, aiA1, { title: "非公開タスク", projectId: privateProj.id });
  const pc = await recordEvent(db, aiA1, pTask.id, "claim", { version: 0, assignedOnly: false });
  await recordEvent(db, aiA1, pTask.id, "complete", { version: pc.version, message: "完了" });
  const t3 = Date.now() + 15_000;
  await flush(t3);
  assert.deepEqual(sent.map((m) => m.to), ["owner@example.test"]);

  // 4. Joined AFTER event -> never retroactively delivered or enqueued (test on userAdmin whose email_updated_at = 0)
  sent.length = 0;
  const futureJoined = Date.now() + 60_000;
  sqlite.prepare("UPDATE project_member SET joined_at = ?, updated_at = ? WHERE user_id = ?").run(
    futureJoined,
    futureJoined,
    userAdmin.userId,
  );
  const lateTask = await writeTask(db, aiA1, { title: "参加前完了", projectId: sharedProj.id });
  const lc = await recordEvent(db, aiA1, lateTask.id, "claim", { version: 0, assignedOnly: false });
  const lateComp = await recordEvent(db, aiA1, lateTask.id, "complete", { version: lc.version, message: "完了" });
  const t4 = Date.now() + 20_000;
  await flush(t4);
  assert.deepEqual(
    sent.map((m) => m.to).sort(),
    ["viewer@example.test"],
  );
  assert.equal(
    (
      sqlite
        .prepare("SELECT COUNT(*) AS n FROM member_notification_delivery WHERE user_id = 'u3' AND event_id = ?")
        .get(lateComp.latestEventId) as { n: number }
    ).n,
    0,
  );
  // Set admin joined_at to after lateTask but before step 5's scheduled occurrence
  const joinedForStep5 = Date.now() + 30_000;
  sqlite.prepare("UPDATE project_member SET joined_at = ?, updated_at = ? WHERE user_id = ?").run(
    joinedForStep5,
    joinedForStep5,
    userAdmin.userId,
  );

  // 5. Scheduled start & overdue: AI-assigned overdue reaches shared members; owner-assigned does NOT
  sent.length = 0;
  await updateProjectPreferences(db, ownerA, sharedProj.id, { emailEnabled: true });
  // Keep the occurrence after membership and notification preferences, even across midnight.
  const baseNow = new Date(joinedForStep5);
  baseNow.setUTCHours(24, 0, 0, 0); // next 09:00 JST
  const schedAi = await manageSchedule(
    db,
    ownerA,
    {
      title: "共有定期AI",
      project_id: sharedProj.id,
      agentId: "a1",
      rule: { frequency: "daily", hour: 10, minute: 0 },
      time_zone: "Asia/Tokyo",
      brief: { goal: "日次チェック", work: "状況確認", done: "結果報告" },
    },
    baseNow,
  );
  const schedOwner = await manageSchedule(
    db,
    ownerA,
    {
      title: "共有定期所有者担当",
      project_id: sharedProj.id,
      assignee: "owner",
      rule: { frequency: "daily", hour: 10, minute: 0 },
      time_zone: "Asia/Tokyo",
      brief: { goal: "所有者チェック", work: "手動確認", done: "完了記録" },
    },
    baseNow,
  );
  assert.ok(schedAi.id && schedOwner.id);
  // 11:05 JST (1h05m past 10:00 JST scheduled_at)
  const overdueAt = baseNow.getTime() + 125 * 60_000;
  await flush(overdueAt);
  await flush(overdueAt + 1_000);
  const overdueByTo = sent.reduce<Record<string, number>>((acc, m) => {
    acc[m.to] = (acc[m.to] ?? 0) + 1;
    return acc;
  }, {});
  // Owner gets BOTH (AI-assigned + owner-assigned); shared members get ONLY AI-assigned (1 each)
  assert.equal(overdueByTo["owner@example.test"], 2);
  assert.equal(overdueByTo["editor@example.test"], 1);
  assert.equal(overdueByTo["admin@example.test"], 1);
  assert.equal(overdueByTo["viewer@example.test"], 1);
  assert.equal(
    (
      sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM member_notification_delivery WHERE task_id IN (SELECT id FROM task WHERE schedule_id = ?)",
        )
        .get(schedOwner.id) as { n: number }
    ).n,
    0,
  );

  // 6. Removed member is skipped atomically (even if already queued; verify d1 atomic reserve path)
  sent.length = 0;
  const revTask = await writeTask(db, aiA1, { title: "削除競合", projectId: sharedProj.id });
  const rc = await recordEvent(db, aiA1, revTask.id, "claim", { version: 0, assignedOnly: false });
  const compEv = await recordEvent(db, aiA1, revTask.id, "complete", { version: rc.version, message: "ok" });
  // Manually pre-queue member_notification_delivery for u4 then remove u4 before flush
  sqlite
    .prepare(
      `INSERT INTO member_notification_delivery(id, user_id, board_id, project_id, topic, event_id, due_at, status, attempts, next_attempt_at)
       VALUES (?, 'u4', 'b1', ?, 'completion', ?, ?, 'pending', 0, ?)`,
    )
    .run("prequeued-u4", sharedProj.id, compEv.latestEventId, Date.now(), Date.now());
  await removeMember(db, ownerA, sharedProj.id, userViewer.userId);
  await updateProjectPreferences(db, ownerA, sharedProj.id, { emailEnabled: false });
  await updateProjectPreferences(db, userEditor, sharedProj.id, { emailEnabled: false });
  await updateProjectPreferences(db, userAdmin, sharedProj.id, { emailEnabled: false });
  const res = await flush(Date.now() + 25_000, "d1");
  assert.equal(sent.length, 0);
  assert.ok(res.skipped >= 1);
  const row = sqlite.prepare("SELECT status FROM member_notification_delivery WHERE id = 'prequeued-u4'").get() as {
    status: string;
  };
  assert.equal(row.status, "skipped");
});

test("マルチ Web Push 配信: プロジェクト別オフ、スヌーズ尊重、閲覧者の質問除外、takeMemberPushNotice 消費と権限再検証", async (t) => {
  const { db, sqlite, sharedProj, privateProj } = await setupFixture(t);
  const endpoints = {
    u1: "https://fcm.googleapis.com/wp/owner-device",
    u2: "https://fcm.googleapis.com/wp/editor-device",
    u3: "https://fcm.googleapis.com/wp/admin-device",
    u4: "https://fcm.googleapis.com/wp/viewer-device",
  };
  const insSub = sqlite.prepare(
    "INSERT INTO push_subscription(endpoint, user_id, registered_at) VALUES (?, ?, ?)",
  );
  for (const [uid, ep] of Object.entries(endpoints)) insSub.run(ep, uid, 10_000);

  // Enable completion & schedule_start push for all users (question & schedule_overdue are default ON)
  for (const actor of [ownerA, userEditor, userAdmin, userViewer]) {
    await setChannelPreference(db, actor, { channel: "push", topic: "completion", enabled: true }, 10_000);
    await setChannelPreference(db, actor, { channel: "push", topic: "schedule_start", enabled: true }, 10_000);
  }

  const hits: string[] = [];
  const flushPush = (nowMs: number) =>
    deliverPush(
      db,
      pushSecret,
      ORIGIN,
      async (url) => {
        hits.push(String(url));
        return new Response(null, { status: 201 });
      },
      nowMs,
    );

  // 1. Question push: owner + editor + admin get push; viewer excluded; editor snooze delays only editor!
  const qTask = await writeTask(db, aiA1, { title: "Push質問", projectId: sharedProj.id });
  const qc = await recordEvent(db, aiA1, qTask.id, "claim", { version: 0, assignedOnly: false });
  const qRes = await recordEvent(db, aiA1, qTask.id, "questions", { version: qc.version, message: "確認" });
  const t0 = Date.now() + 5_000;
  // Editor snoozes the question until t0 + 1h
  await snoozeQuestion(db, userEditor, { questionId: qRes.latestEventId, until: t0 + 3600_000 });
  const pendingBeforeFlush = await pendingMemberPush(db, t0);
  assert.equal(pendingBeforeFlush.some((row) => row.userId === userEditor.userId), false);
  const pushCounts = await flushPush(t0);
  assert.equal(pushCounts.skipped, 0);
  assert.deepEqual(hits.sort(), [endpoints.u1, endpoints.u3].sort());
  // Viewer must not be enqueued for question push, and claimed question push keeps signal_at = NULL
  assert.equal(
    (
      sqlite
        .prepare("SELECT COUNT(*) AS n FROM member_push_delivery WHERE user_id = 'u4' AND topic = 'question'")
        .get() as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      sqlite
        .prepare("SELECT COUNT(*) AS n FROM member_push_delivery WHERE topic = 'question' AND signal_at IS NOT NULL")
        .get() as { n: number }
    ).n,
    0,
  );
  // Question push does not create a signal for takeMemberPushNotice (falls back to generic Todo notice)
  assert.equal(await takeMemberPushNotice(db, userAdmin, { endpoint: endpoints.u3 }, t0), null);

  // After snooze expires, editor receives push on next tick
  hits.length = 0;
  await flushPush(t0 + 3600_000 + 1_000);
  assert.deepEqual(hits, [endpoints.u2]);

  // 2. Owner opts out of sharedProj push; completion push goes to editor + admin + viewer (and resolves via takeMemberPushNotice)
  hits.length = 0;
  await updateProjectPreferences(db, ownerA, sharedProj.id, { pushEnabled: false });
  const qRep = await recordEvent(db, userAdmin, qTask.id, "replies", {
    version: qRes.version,
    questionId: qRes.latestEventId,
    message: "OK",
  });
  const qResumed = await recordEvent(db, aiA1, qTask.id, "resume", { version: qRep.version, message: "再開" });
  await recordEvent(db, aiA1, qTask.id, "complete", { version: qResumed.version, message: "done" });
  const t1 = Date.now() + 10_000;
  await flushPush(t1);
  assert.deepEqual(hits.sort(), [endpoints.u2, endpoints.u3, endpoints.u4].sort());

  // Editor consumes notice once; second call returns null
  const notice = await takeMemberPushNotice(db, userEditor, { endpoint: endpoints.u2 }, t1 + 1_000);
  assert.deepEqual(notice, { kind: "event", topic: "completion", taskId: qTask.id });
  assert.equal(await takeMemberPushNotice(db, userEditor, { endpoint: endpoints.u2 }, t1 + 2_000), null);

  // Viewer removed before consuming notice -> takeMemberPushNotice returns null (no link leak!)
  await removeMember(db, ownerA, sharedProj.id, userViewer.userId);
  assert.equal(await takeMemberPushNotice(db, userViewer, { endpoint: endpoints.u4 }, t1 + 2_000), null);

  // 3. Owner still receives push for privateProj!
  hits.length = 0;
  const privTask = await writeTask(db, aiA1, { title: "非公開Push", projectId: privateProj.id });
  const pc = await recordEvent(db, aiA1, privTask.id, "claim", { version: 0, assignedOnly: false });
  await recordEvent(db, aiA1, privTask.id, "complete", { version: pc.version, message: "done" });
  await flushPush(Date.now() + 15_000);
  assert.deepEqual(hits, [endpoints.u1]);
});

test("ハヤテ共有対応: プロジェクト範囲隔離・ロール別ツール制限（閲覧者は propose_task 不可・GitHub 不可）・質問者枠課金・コンテキスト解決", async (t) => {
  const { db, sqlite, sharedProj, privateProj } = await setupFixture(t);

  // Owner creates tasks in sharedProj, privateProj, and unclassified, plus board-wide & project instructions
  const sharedTask1 = await writeTask(db, aiA1, {
    title: "共有タスクA",
    description: "共有プロジェクトの重要な実装",
    projectId: sharedProj.id,
  });
  const sc1 = await recordEvent(db, aiA1, sharedTask1.id, "claim", { version: 0, assignedOnly: false });
  await recordEvent(db, aiA1, sharedTask1.id, "progress", { version: sc1.version, message: "共有履歴キーワードXYZ" });

  const sharedOwnerTask = await saveRequest(db, ownerA, {
    title: "所有者担当の共有タスク",
    projectId: sharedProj.id,
    assignedToOwner: true,
    requestId: randomUUID(),
  });
  assert.ok(sharedOwnerTask.id);

  await writeTask(db, aiA1, {
    title: "所有者の秘密タスク",
    description: "共有履歴キーワードXYZ だが別プロジェクト",
    projectId: privateProj.id,
  });
  await saveRequest(db, ownerA, {
    title: "未分類の秘密タスク",
    requestId: randomUUID(),
  });

  // Set board-wide & project-specific instructions on owner's board
  await updateInstructions(db, ownerA, {
    version: 0,
    hook: "on_claim",
    instructions: "所有者ボード全体の秘密ルール",
  });
  await updateInstructions(db, ownerA, {
    version: 1,
    project_id: sharedProj.id,
    hook: "on_claim",
    instructions: "共有プロジェクト固有のルール",
  });

  // 1. Editor searches shared project via Hayate: sees ONLY sharedProj tasks, owner-assigned labeled 所有者, quota billed to u2's board (b2)!
  const searchMock = mockGateway([
    { functionCall: { name: "search_tasks", args: { keyword: "共有履歴キーワードXYZ" } } },
  ]);
  const searchRes = await askBoard(
    db,
    userEditor,
    { question: "進捗を調べて", consent: true, projectId: sharedProj.id, boardId: userEditor.boardId },
    searchMock.env,
    undefined,
    undefined,
    {
      config: {
        clientId: "cid",
        clientSecret: "csec",
        slug: "taka-app",
        secret: "sec",
        callback: `${ORIGIN}/api/github/callback`,
      },
      send: async () => new Response(JSON.stringify({ data: {} }), { status: 200 }),
    },
  );
  assert.ok("view" in searchRes && searchRes.view);
  assert.equal(searchRes.view.total, 1);
  assert.equal(searchRes.view.items[0]?.id, sharedTask1.id);
  // No GitHub review tool in declarations, propose_task IS present for editor
  const editorDecls = (searchMock.queries[0] as { tools: { functionDeclarations: { name: string }[] }[] })
    .tools[0]!.functionDeclarations.map((d) => d.name);
  assert.ok(editorDecls.includes("propose_task"));
  assert.ok(!editorDecls.includes("list_github_reviews"));

  // Check AI quota billed to b2 (editor's board), NOT b1 (owner's board)
  const usageRows = (
    sqlite.prepare("SELECT board_id, used_count FROM board_ai_usage").all() as {
      board_id: string;
      used_count: number;
    }[]
  ).map((r) => ({ board_id: r.board_id, used_count: r.used_count }));
  assert.deepEqual(usageRows, [{ board_id: "b2", used_count: 1 }]);

  // 2. Editor can use propose_task on shared project
  const proposeMock = mockGateway([
    {
      functionCall: {
        name: "propose_task",
        args: { title: "共有の新規依頼", description: "共有プロジェクトにタスクを追加" },
      },
    },
  ]);
  const proposeRes = await askBoard(
    db,
    userEditor,
    { question: "タスクを作って", consent: true, projectId: sharedProj.id, boardId: userEditor.boardId },
    proposeMock.env,
  );
  assert.ok("tool" in proposeRes && proposeRes.tool === "propose_task");

  // 3. Viewer on shared project: search_tasks works (and labels owner-assigned as 所有者), propose_task is stripped & rejected!
  const viewerSearchMock = mockGateway([
    { functionCall: { name: "aggregate_tasks", args: { by: "agent" } } },
  ]);
  const viewerSearchRes = await askBoard(
    db,
    userViewer,
    { question: "担当別の内訳", consent: true, projectId: sharedProj.id, boardId: userViewer.boardId },
    viewerSearchMock.env,
  );
  assert.ok("view" in viewerSearchRes && viewerSearchRes.view);
  assert.equal(viewerSearchRes.view.total, 2);
  assert.ok(viewerSearchRes.view.counts.some((c) => c.label === "所有者" && c.count === 1));
  const viewerDecls = (viewerSearchMock.queries[0] as { tools: { functionDeclarations: { name: string }[] }[] })
    .tools[0]!.functionDeclarations.map((d) => d.name);
  assert.ok(!viewerDecls.includes("propose_task"));
  assert.ok(!viewerDecls.includes("list_github_reviews"));

  // Even if model tries calling propose_task for a viewer (or caller passes all tools), server rejects it
  const viewerProposeAttempt = mockGateway([
    {
      functionCall: {
        name: "propose_task",
        args: { title: "不正作成", description: "閲覧者は提案不可" },
      },
    },
  ]);
  await assert.rejects(
    () =>
      askBoard(
        db,
        userViewer,
        { question: "作って", consent: true, projectId: sharedProj.id, boardId: userViewer.boardId },
        viewerProposeAttempt.env,
        undefined,
        selectHayateTools(),
      ),
    (e: unknown) => e instanceof TaskError && e.status === 502,
  );

  // 4. Outsider cannot askBoard against sharedProj -> 404
  await assert.rejects(
    () =>
      askBoard(
        db,
        userOutsider,
        { question: "見せて", consent: true, projectId: sharedProj.id, boardId: userOutsider.boardId },
        mockGateway([]).env,
      ),
    (e: unknown) => e instanceof TaskError && e.status === 404,
  );

  // 5. resolveHayateContexts: shared task + shared instruction + overview resolve cleanly without leaking owner board rules
  const contexts = await resolveHayateContexts(db, userViewer, [
    { kind: "task", taskId: sharedOwnerTask.id },
    { kind: "instruction", hook: "on_claim", projectId: sharedProj.id },
    { kind: "instruction_overview", projectId: sharedProj.id },
  ]);
  assert.equal(contexts.length, 3);
  const taskCtx = contexts[0]!;
  assert.equal(taskCtx.kind, "task");
  assert.equal(taskCtx.agent, "所有者");
  const instrCtx = contexts[1]!;
  assert.equal(instrCtx.kind, "instruction");
  assert.equal(instrCtx.instructions, "共有プロジェクト固有のルール");
  assert.equal(instrCtx.boardInstructions, undefined);
  assert.doesNotMatch(JSON.stringify(contexts), /所有者ボード全体の秘密ルール/);
  const overviewCtx = contexts[2]!;
  assert.equal(overviewCtx.kind, "instruction_overview");
  assert.ok(overviewCtx.hooks.every((h) => h.boardConfigured === false));
  assert.equal(
    overviewCtx.hooks.find((h) => h.hook === "on_claim")?.instructions,
    "共有プロジェクト固有のルール",
  );

  // Outsider cannot attach shared task or instruction context -> 404
  await assert.rejects(
    () => resolveHayateContexts(db, userOutsider, [{ kind: "task", taskId: sharedTask1.id }]),
    (e: unknown) => e instanceof TaskError && e.status === 404,
  );
  await assert.rejects(
    () => resolveHayateContexts(db, userOutsider, [{ kind: "instruction", hook: "on_claim", projectId: sharedProj.id }]),
    (e: unknown) => e instanceof TaskError && e.status === 404,
  );
});
