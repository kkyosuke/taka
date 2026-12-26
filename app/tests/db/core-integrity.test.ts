import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { formatHealth, healthQueries } from "../../src/server/health.ts";
import { deliverPending } from "../../src/server/notifications/delivery.ts";
import { claimMemberPush, pendingMemberPush } from "../../src/server/notifications/member-push.ts";
import { setChannelPreference } from "../../src/server/notifications/preferences.ts";
import { overdueOccurrences, pendingSchedulePush } from "../../src/server/notifications/schedule-push.ts";
import { HOUR, dayStart } from "../../src/server/schedules/clock.ts";
import {
  listSchedules,
  manageSchedule,
  saveSchedule,
  scheduleCalendar,
} from "../../src/server/schedules/service.ts";
import { changeWork, decideWork, proposeWork } from "../../src/server/tasks/collaboration.ts";
import { saveDuplicate } from "../../src/server/tasks/duplicates.ts";
import { decideFollowup, proposeFollowup } from "../../src/server/tasks/followups.ts";
import { getPendingActions } from "../../src/server/tasks/inbox.ts";
import { manage } from "../../src/server/tasks/identity.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  acceptInviteToken,
  createInviteLink,
  updateProjectPreferences,
} from "../../src/server/tasks/sharing.ts";
import {
  assignTask,
  boardSnapshot,
  completeOwnTask,
  controlTask,
  detail,
  listTasks,
  ownerTaskDetail,
  pendingTodoBadgeCount,
  recordEvent,
  saveRequest,
  snoozeQuestion,
  writeTask,
} from "../../src/server/tasks/service.ts";
import { listTodoNotices, markTodoNoticeRead } from "../../src/server/tasks/todo-notices.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";

const day = "2027-01-10";
const start = dayStart(day);
const at = (hours: number) => new Date(start + hours * HOUR);

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    `CREATE TABLE session(userId TEXT);
     CREATE TABLE user(id TEXT PRIMARY KEY, email TEXT, name TEXT, emailVerified INTEGER DEFAULT 1);
     INSERT INTO user VALUES
       ('u', 'u@example.test', '所有者U', 1),
       ('v', 'v@example.test', 'メンバーV', 1);`,
  );
  migrateDomain(sqlite);
  sqlite.exec(
    `INSERT INTO board VALUES ('b','u',0),('other','v',0);
     INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES
       ('b','pro','premium',0),('other','pro','premium',0);
     INSERT INTO agent(id,board_id,name,created_at) VALUES
       ('a','b','AI-A',0),('c','b','AI-C',0),('d','other','AI-D',0);
     INSERT INTO legal_acceptance SELECT 'u',kind,max(version),1 FROM legal_document GROUP BY kind;
     INSERT INTO legal_acceptance SELECT 'v',kind,max(version),1 FROM legal_document GROUP BY kind;`,
  );
  const db = localDatabase(sqlite);
  const owner = { boardId: "b", userId: "u" };
  const member = { boardId: "other", userId: "v" };
  const agentA = { boardId: "b", agentId: "a" };
  const agentC = { boardId: "b", agentId: "c" };
  const agentD = { boardId: "other", agentId: "d" };
  return { sqlite, db, owner, member, agentA, agentC, agentD };
}

async function setupSharedProject(
  db: ReturnType<typeof localDatabase>,
  owner: { boardId: string; userId: string },
  member: { boardId: string; userId: string },
  role: "admin" | "editor" | "viewer" = "editor",
) {
  const proj = await saveProject(db, owner, { name: `共有-${role}`, color: "#2563eb" });
  const invite = await createInviteLink(
    db,
    owner,
    proj.id,
    { role, expiresInDays: 7, maxUses: 1 },
    { origin: "https://taka.example.test", now: at(9) },
  );
  await acceptInviteToken(
    db,
    member,
    { token: invite.url.split("/invite/")[1]! },
    { email: "v@example.test", emailVerified: true },
    at(9),
  );
  return proj;
}

test("遅延ワークフローの親停滞判定は異常兄弟・work_proposal・遅延後即時工程・完了後1時間猶予・長期offset通知・遅延工程overdue通知・制限ユーザー除外を正しく扱う", async (t) => {
  const { sqlite, db, owner, agentA, agentC } = fixture(t);
  await setChannelPreference(db, owner, { channel: "email", topic: "schedule_overdue", enabled: true }, 0);
  await manage(db, owner, ["agents", "a"], "PATCH", { assignScheduleSteps: true });

  const plan = await saveSchedule(db, agentA, {
    title: "翌朝＋即時後続フロー",
    brief: { goal: "段階実行", work: "翌朝工程のあとに即時工程を実行", done: "親完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 19, minute: 0 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["翌朝工程", "後続即時工程"],
      step_agent_ids: ["c", "a"],
      step_starts: [{ day_offset: 1, hour: 9, minute: 0 }, null],
    },
  }, at(12));
  const run = (await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.scheduleId === plan.id)!;
  await recordEvent(db, agentA, run.id, "claim", {}, undefined, at(19));
  const step0 = (await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.parentId === run.id && r.title === "翌朝工程")!;
  const wakeAt = at(24 + 9); // Day 1 09:00

  // 1) Ad-hoc immediate sibling child stalls while delayed step0 is pending -> parent MUST stall!
  const adhoc = await writeTask(db, agentA, { title: "緊急差し込み子タスク", parentId: run.id });
  await recordEvent(db, agentA, adhoc.id, "claim", { assignedOnly: false }, undefined, at(19.1));
  const atStalledSibling = at(20.5);
  assert.equal(
    (await listTasks(db, agentA, new URLSearchParams(), undefined, false, atStalledSibling))
      .find((r) => r.id === run.id)!.stalled,
    true,
  );
  // Complete the unhealthy sibling -> parent stall suppression resumes cleanly.
  await recordEvent(db, agentA, adhoc.id, "complete", { version: 1, message: "差し込み完了" }, undefined, at(20.6));
  assert.equal(
    (await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(21)))
      .find((r) => r.id === run.id)!.stalled,
    false,
  );

  // 2) Reassignment after stepStartAt gives 1h pickup grace from assigned_at (matching inbox.ts).
  await assignTask(db, owner, step0.id, { agentId: "a", assignmentVersion: step0.assignmentVersion });
  sqlite.prepare("UPDATE task SET assigned_at = ? WHERE id = ?").run(wakeAt.getTime() + 45 * 60_000, step0.id);
  assert.equal(
    (await listTasks(db, agentA, new URLSearchParams(), undefined, false, new Date(wakeAt.getTime() + 75 * 60_000)))
      .find((r) => r.id === run.id)!.stalled,
    false,
  );
  // Restore assigned_at to NULL so overdueOccurrences checks step_start_at + 1h cleanly.
  sqlite.prepare("UPDATE task SET assigned_at = NULL WHERE id = ?").run(step0.id);

  // 3) Delayed workflow step unclaimed past stepStartAt + 1h triggers overdueOccurrences, push & email!
  const overdueAt = wakeAt.getTime() + HOUR + 5 * 60_000;
  const overdueRows = await db.select().from(overdueOccurrences(db, overdueAt, step0.id));
  assert.equal(overdueRows.length, 1);
  assert.equal(overdueRows[0].taskId, step0.id);
  sqlite.prepare(
    "INSERT INTO push_subscription(endpoint,user_id,registered_at) VALUES('https://push.example.test/u','u',0)",
  ).run();
  const pushJobs = await pendingSchedulePush(db, overdueAt);
  assert.ok(pushJobs.some((j) => j.job.taskId === step0.id));
  const sentMails: { to: string; subject: string; text: string }[] = [];
  const mailResult = await deliverPending(db, {
    origin: "https://taka.example.test",
    authSchema: "local",
    send: async (m) => { sentMails.push(m); },
    now: () => overdueAt,
  });
  assert.ok(mailResult.sent >= 1);
  const overdueMails = sentMails.filter((m) => m.text.includes(step0.id));
  assert.equal(overdueMails.length, 1);

  // 4) getPendingActions returns stepStartAt on action rows.
  const actions = await getPendingActions(db, agentA, { limit: 20, offset: 0 }, wakeAt);
  assert.equal(actions.actions.find((a) => a.id === step0.id)?.stepStartAt?.getTime(), wakeAt.getTime());

  // 5) Delayed step0 claims and submits a work_proposal -> while awaiting human approval >1h, parent stays NOT stalled.
  await recordEvent(db, agentA, step0.id, "claim", {}, undefined, new Date(wakeAt.getTime() + 5 * 60_000));
  const prop = await proposeWork(db, agentA, step0.id, { version: 1, reason: "引き継ぎ相談", targetId: "c" });
  assert.equal(
    (await listTasks(db, agentA, new URLSearchParams(), undefined, false, new Date(wakeAt.getTime() + 90 * 60_000)))
      .find((r) => r.id === run.id)!.stalled,
    false,
  );
  await decideWork(db, owner, step0.id, prop.id, { version: 1, decision: "reject" });

  // 6) Completing delayed step0 spawns immediate follow-on step1 (step_start_at = NULL) -> parent stays NOT stalled while step1 is healthy.
  const step0DoneAt = new Date(wakeAt.getTime() + 20 * 60_000);
  await recordEvent(db, agentA, step0.id, "complete", { version: 1, message: "翌朝工程完了" }, undefined, step0DoneAt);
  const step1 = (await listTasks(db, agentA, new URLSearchParams(), undefined, false, step0DoneAt))
    .find((r) => r.parentId === run.id && r.title === "後続即時工程")!;
  assert.equal(step1.stepStartAt, null);
  assert.equal(
    (await listTasks(db, agentA, new URLSearchParams(), undefined, false, new Date(step0DoneAt.getTime() + 20 * 60_000)))
      .find((r) => r.id === run.id)!.stalled,
    false,
  );
  await recordEvent(db, agentA, step1.id, "claim", {}, undefined, new Date(step0DoneAt.getTime() + 25 * 60_000));
  assert.equal(
    (await listTasks(db, agentA, new URLSearchParams(), undefined, false, new Date(step0DoneAt.getTime() + 45 * 60_000)))
      .find((r) => r.id === run.id)!.stalled,
    false,
  );

  // 7) Completing final step1 gives parent 1h wrap-up grace, then parent stalls after +1h!
  const step1DoneAt = new Date(step0DoneAt.getTime() + 50 * 60_000);
  await recordEvent(db, agentA, step1.id, "complete", { version: 1, message: "後続完了" }, undefined, step1DoneAt);
  assert.equal(
    (await listTasks(db, agentA, new URLSearchParams(), undefined, false, new Date(step1DoneAt.getTime() + 30 * 60_000)))
      .find((r) => r.id === run.id)!.stalled,
    false,
  );
  assert.equal(
    (await listTasks(db, agentA, new URLSearchParams(), undefined, false, new Date(step1DoneAt.getTime() + HOUR + 60_000)))
      .find((r) => r.id === run.id)!.stalled,
    true,
  );
  await recordEvent(db, agentA, run.id, "complete", { version: 1, message: "親完了" }, undefined, new Date(step1DoneAt.getTime() + 5 * 60_000));

  // 8) day_offset: 10 (> 7d expiry) unclaimed delayed step MUST still emit a stalled Todo notice via effectiveStallAt!
  const longPlan = await saveSchedule(db, agentA, {
    title: "10日後遅延フロー",
    brief: { goal: "長期待機", work: "10日後に実行", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 21, minute: 0 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["10日後工程"],
      step_starts: [{ day_offset: 10, hour: 9, minute: 0 }],
    },
  }, at(12));
  const longRun = (await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(21)))
    .find((r) => r.scheduleId === longPlan.id)!;
  await recordEvent(db, agentA, longRun.id, "claim", {}, undefined, at(21));
  const day10PastGrace = at(10 * 24 + 10.1);
  const longNotices = await listTodoNotices(db, owner, day10PastGrace);
  const longNotice = longNotices.find((n) => n.kind === "stalled" && n.taskId === longRun.id);
  assert.ok(longNotice, "day_offset >= 7 の親停滞でも Todo 通知が 7 日期限切れで消えないこと");
  assert.ok(longNotice.at.getTime() >= at(10 * 24 + 10).getTime());

  // 9) healthQueries excludes restricted users' frozen stalled tasks!
  const healthBefore = async () => {
    const q = healthQueries(db, day10PastGrace);
    const [b, act, [em], [w], [r], [oe], [ev]] = await db.batch([q.beats, q.active, q.emails, q.web, q.reminders, q.overdueEmails, q.events]);
    return formatHealth(b, act, em, w, r, oe, ev, day10PastGrace).stalled;
  };
  assert.equal(await healthBefore(), 1);
  sqlite.prepare("INSERT INTO user_restriction(user_id,kind,reason,since) VALUES('u','suspended','test',?)").run(day10PastGrace.getTime());
  assert.equal(await healthBefore(), 0);
  assert.ok(agentC.agentId);
});

test("writeTask・controlTask(retry)・completeOwnTask・assignTask・manageSchedule・claimable_only の整合性とデッドロック防止を検証する", async (t) => {
  const { sqlite, db, owner, agentA, agentC } = fixture(t);
  await manage(db, owner, ["agents", "a"], "PATCH", { assignScheduleSteps: true });
  const proj1 = await saveProject(db, owner, { name: "P1", color: "#2563eb" });
  const proj2 = await saveProject(db, owner, { name: "P2", color: "#16a34a" });

  // 1) writeTask rejects editing assignedToOwner task (preventing parentId deadlock) & human claimable_only excludes owner/disabled tasks.
  const parent = await writeTask(db, agentA, { title: "親タスク", projectId: proj1.id });
  const ownable = await writeTask(db, agentA, { title: "人担当になるタスク", projectId: proj1.id });
  await assignTask(db, owner, ownable.id, { assignedToOwner: true, assignmentVersion: ownable.assignmentVersion });
  await assert.rejects(
    writeTask(db, agentA, { parentId: parent.id }, ownable.id),
    (err: unknown) => taskErrorStatus(err) === 400,
  );
  // Disabled-agent reserved task & owner-assigned task must be excluded from human claimable_only=true.
  const disabledReserved = await writeTask(db, agentA, { title: "無効AI宛て" });
  await assignTask(db, owner, disabledReserved.id, { agentId: "c", assignmentVersion: disabledReserved.assignmentVersion });
  sqlite.prepare("UPDATE agent SET disabled_at = 1 WHERE id = 'c'").run();
  const humanClaimable = await listTasks(db, owner, new URLSearchParams("claimable_only=true"));
  assert.equal(humanClaimable.some((r) => r.id === ownable.id), false);
  assert.equal(humanClaimable.some((r) => r.id === disabledReserved.id), false);
  assert.equal(humanClaimable.some((r) => r.id === parent.id), true);
  sqlite.prepare("UPDATE agent SET disabled_at = NULL WHERE id = 'c'").run();

  // 2) Workflow step: createdBy agentA CANNOT mutate pending step0 delegated to agentC, nor mutate scheduled parent projectId/title/description.
  const wfPlan = await saveSchedule(db, agentA, {
    title: "保護フロー",
    brief: { goal: "保護確認", work: "実行", done: "完了" },
    project_id: proj1.id,
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 19, minute: 0 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["委任工程", "次工程"],
      step_agent_ids: ["c", "a"],
      step_starts: [{ day_offset: 1, hour: 9, minute: 0 }, { day_offset: 1, hour: 10, minute: 0 }],
    },
  }, at(12));
  const wfRun = (await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.scheduleId === wfPlan.id)!;
  await recordEvent(db, agentA, wfRun.id, "claim", {}, undefined, at(19));
  // Claiming agent cannot move scheduled parent to another project or overwrite its brief/title.
  await assert.rejects(
    writeTask(db, agentA, { projectId: proj2.id }, wfRun.id),
    (err: unknown) => taskErrorStatus(err) === 403,
  );
  await assert.rejects(
    writeTask(db, agentA, { title: "改ざんタイトル" }, wfRun.id),
    (err: unknown) => taskErrorStatus(err) === 403,
  );
  const step0 = (await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.parentId === wfRun.id)!;
  // Previous step's createdBy (agentA) cannot mutate step0 delegated to agentC.
  await assert.rejects(
    writeTask(db, agentA, { priority: "urgent" }, step0.id),
    (err: unknown) => taskErrorStatus(err) === 403,
  );
  // 3) Cancelling and attempting controlTask("retry") on a workflow subtask MUST reject with 409!
  await controlTask(db, owner, step0.id, "cancel", { version: step0.version });
  const cancelledStep0 = await detail(db, owner, step0.id);
  await assert.rejects(
    controlTask(db, owner, step0.id, "retry", { version: cancelledStep0.version }),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("ワークフロー"),
  );

  // 4) completeOwnTask defensively rejects if stepStartAt > now.
  const futureOwn = await saveRequest(db, owner, { requestId: randomUUID(), title: "将来開始の自分タスク", description: "確認", assignedToOwner: true });
  sqlite.prepare("UPDATE task SET step_start_at = ? WHERE id = ?").run(at(24).getTime(), futureOwn.id);
  await assert.rejects(
    completeOwnTask(db, owner, futureOwn.id, { assignmentVersion: futureOwn.assignmentVersion }, at(20)),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("開始時刻"),
  );

  // 5) Serial schedule deadlock prevention + manageSchedule no-op agentId:null rejection.
  const serialAi = await saveSchedule(db, agentA, {
    title: "直列AI定期",
    brief: { goal: "直列", work: "順番に処理", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 0 },
    workflow: { overlap: "serial", depends_on: [], steps: [] },
  }, at(10));
  const aiRuns = (await listTasks(db, owner, new URLSearchParams(), undefined, false, at(11)))
    .filter((r) => r.scheduleId === serialAi.id)
    .sort((x, y) => x.scheduledAt!.getTime() - y.scheduledAt!.getTime());
  await assert.rejects(
    assignTask(db, owner, aiRuns[0].id, { assignedToOwner: true, assignmentVersion: aiRuns[0].assignmentVersion }),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("直列"),
  );
  await assert.rejects(
    manageSchedule(db, owner, { schedule_id: serialAi.id, version: serialAi.version, agentId: null }, at(10.1)),
    (err: unknown) => taskErrorStatus(err) === 400,
  );

  const serialOwner = await manageSchedule(db, owner, {
    title: "直列自分定期",
    brief: { goal: "直列", work: "順番に完了", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 0 },
    assignee: "owner",
    workflow: { overlap: "serial", depends_on: [], steps: [] },
  }, at(10));
  const ownerRuns = (await listTasks(db, owner, new URLSearchParams(), undefined, false, at(12)))
    .filter((r) => r.scheduleId === serialOwner.id)
    .sort((x, y) => x.scheduledAt!.getTime() - y.scheduledAt!.getTime());
  await completeOwnTask(db, owner, ownerRuns[0].id, { assignmentVersion: ownerRuns[0].assignmentVersion }, at(11.1));
  // Cannot assign Run 1 to AI or switch serial schedule owner -> AI at 11.2 (after Run 0 scheduledAt 11:00)!
  await assert.rejects(
    assignTask(db, owner, ownerRuns[1].id, { agentId: "a", assignmentVersion: ownerRuns[1].assignmentVersion }),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("直列"),
  );
  await assert.rejects(
    manageSchedule(db, owner, { schedule_id: serialOwner.id, version: serialOwner.version, agentId: "a" }, at(11.2)),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("直列"),
  );
  // Switching to parallel at the same time succeeds cleanly!
  const switchedParallel = await manageSchedule(db, owner, {
    schedule_id: serialOwner.id,
    version: serialOwner.version,
    agentId: "a",
    workflow: { overlap: "parallel", depends_on: [], steps: [] },
  }, at(11.2));
  assert.equal(switchedParallel.assignedToOwner, false);
  assert.equal(switchedParallel.workflow?.overlap, "parallel");

  // 6) Human actor claimable_only=true excludes assignedToOwner tasks and disabled-agent reservations.
  sqlite.prepare("INSERT INTO agent(id,board_id,name,created_at,disabled_at) VALUES('disabled_a','b','無効AI',0,100)").run();
  const claimableNormal = await saveRequest(db, owner, { requestId: randomUUID(), title: "通常着手可", description: "確認" });
  const claimableDisabledRes = await saveRequest(db, owner, { requestId: randomUUID(), title: "無効予約", description: "確認" });
  sqlite.prepare("UPDATE task SET assigned_agent_id = 'disabled_a' WHERE id = ?").run(claimableDisabledRes.id);
  const claimableOwnerOnly = await saveRequest(db, owner, { requestId: randomUUID(), title: "自分専用タスク", description: "確認", assignedToOwner: true });
  const humanClaimableIds = new Set(
    (await listTasks(db, owner, new URLSearchParams("claimable_only=true"), undefined, false, at(12))).map((r) => r.id),
  );
  assert.equal(humanClaimableIds.has(claimableNormal.id), true);
  assert.equal(humanClaimableIds.has(claimableOwnerOnly.id), false);
  assert.equal(humanClaimableIds.has(claimableDisabledRes.id), false);
  assert.ok(agentC.agentId);
});

test("取下げ済み予定のカレンダー・PWAバッジ・月間枠除外と共有プロジェクトのリンク秘匿・早期権限チェック・ステップ生成を検証する", async (t) => {
  const { sqlite, db, owner, member, agentA, agentD } = fixture(t);
  const sharedProj = await setupSharedProject(db, owner, member, "editor");
  const privateProj = await saveProject(db, owner, { name: "非公開P", color: "#dc2626" });

  // 1) Withdrawn owner-assigned schedule occurrences must NOT appear in scheduleCalendar or pendingTodoBadgeCount.
  const ownerPlan = await manageSchedule(db, owner, {
    title: "朝の確認",
    brief: { goal: "確認", work: "チェック", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
    assignee: "owner",
  }, at(8));
  assert.equal(await pendingTodoBadgeCount(db, owner, at(9.5)), 1);
  // Move from 09:00 to 11:00 -> old 09:00 pending occurrence is withdrawn.
  await manageSchedule(db, owner, {
    schedule_id: ownerPlan.id,
    version: ownerPlan.version,
    rule: { frequency: "daily", hour: 11, minute: 0 },
  }, at(8.5));
  assert.equal(await pendingTodoBadgeCount(db, owner, at(9.5)), 0);
  const cal = await scheduleCalendar(db, owner, { month: "2027-01" }, at(8.6));
  const dayEntries = (cal.days[day] ?? []).filter((e) => e.scheduleId === ownerPlan.id);
  assert.equal(dayEntries.length, 1);
  assert.equal(dayEntries[0].time, "11:00");

  // 2) Free-plan monthlyScheduledTaskCountSql excludes withdrawn unstarted occurrences when schedule is disabled.
  sqlite.prepare("UPDATE board_plan SET plan_id='free', tier='free' WHERE board_id='b'").run();
  const hourly = await saveSchedule(db, agentA, {
    title: "誤作成の毎時",
    brief: { goal: "テスト", work: "実行", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 0 },
  }, at(12));
  await manageSchedule(db, owner, { schedule_id: hourly.id, version: hourly.version, enabled: false }, at(12.1));
  // Quota is freed for a replacement schedule because the withdrawn unstarted slots are excluded.
  const replacement = await saveSchedule(db, agentA, {
    title: "本来の日次",
    brief: { goal: "本番", work: "実行", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 20, minute: 0 },
  }, at(12.2));
  const activeRep = (await listTasks(db, owner, new URLSearchParams(), undefined, false, at(20)))
    .filter((r) => r.scheduleId === replacement.id);
  assert.equal(activeRep.length, 1);
  sqlite.prepare("UPDATE board_plan SET plan_id='pro', tier='premium' WHERE board_id='b'").run();

  // 3) Shared project: filtered listTasks preserves same-project parentId/dependencyIds/blockedBy,
  //    while private workflow.depends_on & runWorkflow.depends_on are masked!
  const privTask = await writeTask(db, agentA, { title: "非公開先行", projectId: privateProj.id });
  const sharedPre = await writeTask(db, agentA, { title: "共有先行", projectId: sharedProj.id });
  const sharedChild = await writeTask(db, agentA, {
    title: "共有後続",
    projectId: sharedProj.id,
    dependencyIds: [sharedPre.id, privTask.id],
  });
  await recordEvent(db, agentA, sharedPre.id, "claim", { assignedOnly: false }, undefined, at(13));
  // Filter to status=pending -> sharedPre is in_progress (excluded from result), yet sharedChild MUST keep sharedPre in blockedBy and mask privTask!
  const filteredShared = await listTasks(db, agentD, new URLSearchParams("status=pending"), undefined, false, at(13));
  const childRow = filteredShared.find((r) => r.id === sharedChild.id)!;
  assert.deepEqual(childRow.dependencyIds, [sharedPre.id]);
  assert.deepEqual(childRow.blockedBy, [sharedPre.id]);
  assert.equal(childRow.hasPrivateBlocker, true);

  const sharedPlan = await saveSchedule(db, agentA, {
    title: "共有ワークフロー",
    brief: { goal: "共有実行", work: "2工程", done: "完了" },
    project_id: sharedProj.id,
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 19, minute: 0 },
    workflow: {
      overlap: "parallel",
      depends_on: [sharedPre.id, privTask.id],
      steps: ["準備", "翌朝処理"],
      step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
    },
  }, at(13));
  const memberSchedules = await listSchedules(db, member, undefined, at(13));
  const visiblePlan = memberSchedules.find((s) => s.id === sharedPlan.id)!;
  assert.deepEqual(visiblePlan.workflow?.depends_on, [sharedPre.id]);
  const memberBoard = await boardSnapshot(db, member, at(13));
  assert.deepEqual(memberBoard.schedules.find((s) => s.id === sharedPlan.id)?.workflow?.depends_on, [sharedPre.id]);
  const memberRun = memberBoard.tasks.find((r) => r.scheduleId === sharedPlan.id)!;
  assert.deepEqual(memberRun.runWorkflow?.depends_on, [sharedPre.id]);

  // 4) manageSchedule rejects cross-project move by shared editor BEFORE creating any proxy agent in privateProj!
  const proxiesBefore = (sqlite.prepare("SELECT count(*) AS n FROM agent WHERE proxy_project_id = ?").get(privateProj.id) as { n: number }).n;
  await assert.rejects(
    manageSchedule(db, member, {
      schedule_id: sharedPlan.id,
      version: sharedPlan.version,
      project_id: privateProj.id,
      agentId: "d",
    }, at(13.1)),
    (err: unknown) => taskErrorStatus(err) === 403,
  );
  const proxiesAfter = (sqlite.prepare("SELECT count(*) AS n FROM agent WHERE proxy_project_id = ?").get(privateProj.id) as { n: number }).n;
  assert.equal(proxiesAfter, proxiesBefore);
  const agentDPlan = await saveSchedule(db, agentD, {
    title: "共有AI直接定期",
    brief: { goal: "検証", work: "作業", done: "完了" },
    project_id: sharedProj.id,
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 20, minute: 0 },
  }, at(13.1));
  await assert.rejects(
    saveSchedule(db, agentD, {
      schedule_id: agentDPlan.id,
      version: agentDPlan.version,
      project_id: null,
    }, at(13.2)),
    (err: unknown) => taskErrorStatus(err) === 403,
  );

  // 5) recordEvent resolves raw DB stepParent even if parent.project_id differs from child.project_id (never bypassing stepStartAt!).
  await recordEvent(db, agentA, sharedPre.id, "complete", { version: 1, message: "共有先行完了" }, undefined, at(14));
  await recordEvent(db, agentA, privTask.id, "claim", { assignedOnly: false }, undefined, at(14));
  await recordEvent(db, agentA, privTask.id, "complete", { version: 1, message: "非公開完了" }, undefined, at(14.1));
  const sharedRun = (await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.scheduleId === sharedPlan.id)!;
  await recordEvent(db, agentA, sharedRun.id, "claim", {}, undefined, at(19));
  const step0 = (await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.parentId === sharedRun.id)!;
  await assignTask(db, owner, step0.id, { agentId: `proxy:${sharedProj.id}:d`, assignmentVersion: step0.assignmentVersion });
  // Simulate legacy mismatched parent project_id in DB -> step0.parentId is masked for agentD, yet step1 MUST still get stepStartAt!
  sqlite.prepare("UPDATE task SET project_id = ? WHERE id = ?").run(privateProj.id, sharedRun.id);
  await recordEvent(db, agentD, step0.id, "claim", {}, undefined, at(19.1));
  await recordEvent(db, agentD, step0.id, "complete", { version: 1, message: "準備完了" }, undefined, at(19.2));
  const step1Row = sqlite.prepare("SELECT step_start_at FROM task WHERE parent_id = ? AND flow_step = 1").get(sharedRun.id) as { step_start_at: number | null };
  assert.equal(step1Row.step_start_at, at(24 + 9).getTime());
});

test("フォローアップのproject_id継承・引き継ぎ後の承認可否・共有メンバーの停滞通知リセット・ミュートPush保護・スヌーズ競合・終了お知らせ除外・重複原子的検証を確認する", async (t) => {
  const { sqlite, db, owner, member, agentA, agentC, agentD } = fixture(t);
  const sharedProj = await setupSharedProject(db, owner, member, "editor");
  const mutedProj = await saveProject(db, owner, { name: "ミュートP", color: "#64748b" });
  const activeProj = await saveProject(db, owner, { name: "通知オンP", color: "#2563eb" });

  // 1) Approved followup in shared project inherits project_id so editor can read it!
  const src = await writeTask(db, agentA, { title: "元タスク", projectId: sharedProj.id });
  await recordEvent(db, agentA, src.id, "claim", { assignedOnly: false });
  const fu = await proposeFollowup(db, agentA, src.id, {
    title: "後続フォローアップ",
    description: "追加調査",
    reason: "別件が見つかった",
  });
  // Handoff to agentC makes canApprove = false for agentA's proposal.
  await changeWork(db, owner, src.id, { kind: "handoff", targetId: "c", version: 1, note: "引き継ぎ" });
  const afterHandoff = await ownerTaskDetail(db, owner, src.id);
  assert.equal(afterHandoff.followupProposals.find((p) => p.id === fu.id)?.canApprove, false);
  // Hand back to agentA -> canApprove = true, and approving creates task in sharedProj!
  await changeWork(db, owner, src.id, { kind: "handoff", targetId: "a", version: 2, note: "戻す" });
  const afterReturn = await ownerTaskDetail(db, owner, src.id);
  assert.equal(afterReturn.followupProposals.find((p) => p.id === fu.id)?.canApprove, true);
  const approved = await decideFollowup(db, member, src.id, fu.id, { decision: "approve" });
  assert.ok(approved.createdTaskId);
  const ownerCreated = await ownerTaskDetail(db, owner, approved.createdTaskId);
  assert.equal(ownerCreated.projectId, sharedProj.id);
  const createdDetail = await ownerTaskDetail(db, member, approved.createdTaskId);
  assert.equal(createdDetail.projectId, sharedProj.id);

  // 2) proposeFollowup on shared project returns 409 (not 403) when task concurrently completes.
  const raceTask = await writeTask(db, agentD, { title: "競合タスク", projectId: sharedProj.id });
  await recordEvent(db, agentD, raceTask.id, "claim", { assignedOnly: false });
  await recordEvent(db, agentD, raceTask.id, "complete", { version: 1, message: "完了" });
  await assert.rejects(
    proposeFollowup(db, agentD, raceTask.id, { title: "遅れた提案", description: "内容", reason: "理由" }),
    (err: unknown) => taskErrorStatus(err) === 409,
  );

  // 3) changeWork clears user_todo_notice_read so shared member sees repeat stalled notice!
  const stallTask = await writeTask(db, agentA, { title: "共有停滞タスク", projectId: sharedProj.id });
  await recordEvent(db, agentA, stallTask.id, "claim", { assignedOnly: false });
  const nowStall1 = new Date(Date.now() + 90 * 60_000);
  const stalledNotices1 = await listTodoNotices(db, member, nowStall1);
  const sn1 = stalledNotices1.find((n) => n.kind === "stalled" && n.taskId === stallTask.id)!;
  assert.ok(sn1);
  await markTodoNoticeRead(db, member, { kind: "stalled", taskId: stallTask.id, eventId: sn1.eventId }, nowStall1);
  assert.equal((await listTodoNotices(db, member, nowStall1)).some((n) => n.taskId === stallTask.id), false);
  await changeWork(db, owner, stallTask.id, { kind: "pause", version: 1 });
  await changeWork(db, owner, stallTask.id, { kind: "restart", version: 2 });
  // Advance past the new stall window -> member receives fresh stalled notice!
  const stalledNotices2 = await listTodoNotices(db, member, new Date(Date.now() + 2 * HOUR));
  assert.equal(stalledNotices2.some((n) => n.kind === "stalled" && n.taskId === stallTask.id), true);

  // 4) decideWork rejects handoff approval when target shared member is restricted.
  const handoffSrc = await writeTask(db, agentA, { title: "制限引き継ぎ", projectId: sharedProj.id });
  await recordEvent(db, agentA, handoffSrc.id, "claim", { assignedOnly: false });
  const proxyId = `proxy:${sharedProj.id}:d`;
  const hp = await proposeWork(db, agentA, handoffSrc.id, { version: 1, targetId: proxyId, reason: "委任" });
  sqlite.prepare("INSERT INTO user_restriction(user_id,kind,reason,since) VALUES('v','suspended','test',?)").run(Date.now());
  await assert.rejects(
    decideWork(db, owner, handoffSrc.id, hp.id, { version: 1, decision: "approve" }),
    (err: unknown) => taskErrorStatus(err) === 409,
  );
  sqlite.prepare("DELETE FROM user_restriction WHERE user_id='v'").run();

  // 5) Question in a push-muted project must NOT clobber an unsent push from an unmuted project!
  await updateProjectPreferences(db, owner, mutedProj.id, { pushEnabled: false });
  sqlite.prepare(
    "INSERT INTO push_subscription(endpoint,user_id,registered_at) VALUES('https://push.example.test/u2','u',0)",
  ).run();
  const tActive = await writeTask(db, agentA, { title: "通知オン質問", projectId: activeProj.id });
  const tMuted = await writeTask(db, agentA, { title: "ミュート質問", projectId: mutedProj.id });
  await recordEvent(db, agentA, tActive.id, "claim", { assignedOnly: false }, undefined, at(10));
  await recordEvent(db, agentA, tMuted.id, "claim", { assignedOnly: false }, undefined, at(10));
  const q1 = await recordEvent(db, agentA, tActive.id, "questions", { version: 1, message: "確認1", questionType: "text" }, undefined, at(10.1));
  const q1Id = q1.events.at(-1)!.id;
  await recordEvent(db, agentA, tMuted.id, "questions", { version: 1, message: "確認2", questionType: "text" }, undefined, at(10.2));
  const subRow = sqlite.prepare("SELECT event_id, next_at FROM push_subscription WHERE endpoint='https://push.example.test/u2'").get() as { event_id: string; next_at: number | null };
  assert.equal(subRow.event_id, q1Id);
  assert.equal(subRow.next_at, at(10.1).getTime());

  // 6) claimMemberPush race with concurrent user_task_snooze preserves next_at so push delivers after snooze!
  sqlite.prepare(
    "INSERT INTO push_subscription(endpoint,user_id,registered_at) VALUES('https://push.example.test/v','v',0)",
  ).run();
  const sharedQ = await writeTask(db, agentA, { title: "スヌーズ競合質問", projectId: sharedProj.id });
  await recordEvent(db, agentA, sharedQ.id, "claim", { assignedOnly: false }, undefined, at(10));
  const sq = await recordEvent(db, agentA, sharedQ.id, "questions", { version: 1, message: "共有確認", questionType: "text" }, undefined, at(10.1));
  const sqId = sq.events.at(-1)!.id;
  const pendingBeforeSnooze = await pendingMemberPush(db, at(10.2).getTime());
  const job = pendingBeforeSnooze.find((j) => j.job.eventId === sqId)!;
  assert.ok(job);
  // Member snoozes AFTER pendingMemberPush selected the job, BEFORE claimMemberPush runs.
  await snoozeQuestion(db, member, { questionId: sqId, until: at(12).getTime() });
  const claimedWhileSnoozed = await claimMemberPush(db, job, at(10.2).getTime());
  assert.equal(claimedWhileSnoozed, undefined);
  // After snooze expires at 12:01, pendingMemberPush still finds the preserved job!
  const pendingAfterSnooze = await pendingMemberPush(db, at(12.1).getTime());
  assert.equal(pendingAfterSnooze.some((j) => j.job.eventId === sqId), true);

  // 7) deliverPending skips ended announcements in email delivery (and delivers active ones).
  const annNow = at(15).getTime();
  sqlite.prepare("DELETE FROM notification_delivery").run();
  sqlite.prepare("DELETE FROM member_notification_delivery").run();
  sqlite.prepare("DELETE FROM schedule_email").run();
  sqlite.prepare(
    "INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,ended_at,published_at) VALUES('ann1','u','news','終了済みお知らせ','本文1',?,?,NULL,?)",
  ).run(annNow - 60_000, annNow - 60_000, annNow - 60_000);
  sqlite.prepare("UPDATE announcement SET ended_at = ? WHERE id = 'ann1'").run(annNow - 10_000);
  sqlite.prepare(
    "INSERT INTO announcement(id,author_id,category,title,body,created_at,updated_at,ended_at,published_at) VALUES('ann2','u','news','公開中お知らせ','本文2',?,?,NULL,?)",
  ).run(annNow - 50_000, annNow - 50_000, annNow - 50_000);
  sqlite.prepare("UPDATE notification_delivery SET next_attempt_at = ? WHERE announcement_id IN ('ann1','ann2')").run(annNow - 5_000);
  const annMails: string[] = [];
  await deliverPending(db, {
    origin: "https://taka.example.test",
    authSchema: "local",
    send: async (m) => { annMails.push(m.text); },
    now: () => annNow,
  });
  assert.equal(annMails.some((t) => t.includes("終了済みお知らせ")), false);
  assert.equal(annMails.some((t) => t.includes("公開中お知らせ")), true);
  const ann1Status = sqlite.prepare("SELECT status FROM notification_delivery WHERE announcement_id = 'ann1' AND user_id = 'u'").get() as { status: string };
  assert.equal(ann1Status.status, "skipped");

  // 8) saveDuplicate rejects withdrawn/out-of-project target atomically.
  const dupA = await writeTask(db, agentA, { title: "重複A", projectId: sharedProj.id });
  const dupPriv = await writeTask(db, agentA, { title: "非公開代表", projectId: mutedProj.id });
  await assert.rejects(
    saveDuplicate(db, member, dupA.id, { representativeId: dupPriv.id, version: 0 }),
    (err: unknown) => taskErrorStatus(err) === 404,
  );
  assert.ok(agentC.agentId);
});
