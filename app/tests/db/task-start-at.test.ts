import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
import {
  composeTaskStartAt,
  effectiveTaskStartMs,
  formatTaskStartAtJstParts,
  isValidTaskStartAt,
  parseTaskStartAt,
  taskStartAtJstDate,
  validateStartAtAgainstDueOn,
} from "@taka/mcp/task-values";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { claimableTasks } from "../../src/server/db/queries.ts";
import { deliverPending } from "../../src/server/notifications/delivery.ts";
import {
  claimMemberPush,
  pendingMemberPush,
  takeMemberPushNotice,
} from "../../src/server/notifications/member-push.ts";
import { setChannelPreference } from "../../src/server/notifications/preferences.ts";
import {
  claimSchedulePush,
  overdueOccurrences,
  pendingSchedulePush,
  takeScheduleNotice,
} from "../../src/server/notifications/schedule-push.ts";
import { HOUR, dayStart } from "../../src/server/schedules/clock.ts";
import { saveSchedule, scheduleCalendar } from "../../src/server/schedules/service.ts";
import { hayateGroups } from "../../src/shared/hayate-groups.ts";
import { dependencyEligibility, snapshotEligibility } from "../../src/shared/dependency-eligibility.ts";
import { resolveHayateContexts } from "../../src/server/tasks/hayate-contexts.ts";
import { boardTools, isWaitingForStartTime } from "../../src/server/tasks/hayate-tools.ts";
import { agentInbox, getPendingActions } from "../../src/server/tasks/inbox.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";
import {
  completeOwnTask,
  controlTask,
  listTasks,
  pendingTodoBadgeCount,
  recordEvent,
  saveRequest,
  writeTask,
} from "../../src/server/tasks/service.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";

const day = "2027-02-10";
const baseStart = dayStart(day);
const at = (hours: number) => new Date(baseStart + hours * HOUR);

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
  return { sqlite, db, owner, member, agentA, agentC };
}

async function setupSharedProject(
  db: ReturnType<typeof localDatabase>,
  owner: { boardId: string; userId: string },
  member: { boardId: string; userId: string },
  role: "admin" | "editor" | "viewer" = "editor",
) {
  const proj = await saveProject(db, owner, { name: `共有開始-${role}`, color: "#2563eb" });
  const invite = await createInviteLink(
    db,
    owner,
    proj.id,
    { role, expiresInDays: 7, maxUses: 1 },
    { origin: "https://taka.example.test", now: at(8) },
  );
  const token = invite.url.split("/invite/")[1]!;
  await acceptInviteToken(
    db,
    member,
    { token },
    { email: "v@example.test", emailVerified: true },
    at(8.1),
  );
  return proj;
}

test("SSOT: parseTaskStartAt / formatTaskStartAtJstParts / composeTaskStartAt / validateStartAtAgainstDueOn の正常・境界・異常系", () => {
  // Date-only is interpreted as 00:00 JST
  assert.equal(parseTaskStartAt("2027-02-11"), Date.parse("2027-02-11T00:00:00+09:00"));
  assert.equal(parseTaskStartAt("2027-02-11T09:30"), Date.parse("2027-02-11T09:30:00+09:00"));
  assert.equal(parseTaskStartAt("2027-02-11 09:30"), Date.parse("2027-02-11T09:30:00+09:00"));
  assert.equal(parseTaskStartAt("2027-02-11T09:30:45+09:00"), Date.parse("2027-02-11T09:30:45+09:00"));
  assert.equal(parseTaskStartAt("2027-02-11T00:30:00Z"), Date.parse("2027-02-11T09:30:00+09:00"));
  assert.equal(parseTaskStartAt("2028-02-29"), Date.parse("2028-02-29T00:00:00+09:00"));
  assert.equal(isValidTaskStartAt("2027-02-11T23:59"), true);

  // Invalid dates, times, offsets, and negative epochs are rejected
  for (const invalid of [
    "",
    "2027-02-29",
    "2027-04-31",
    "2027-13-01",
    "2027-02-11T24:00",
    "2027-02-11T12:60",
    "2027-02-11T09:00+24:00",
    "2027-02-11T09:00+09:60",
    "1969-12-31",
    "1970-01-01",
    " 2027-02-11",
    "2027-02-11 ",
    "tomorrow",
  ]) {
    assert.equal(parseTaskStartAt(invalid), null, `expected null for ${invalid}`);
    assert.equal(isValidTaskStartAt(invalid), false, `expected false for ${invalid}`);
  }

  // JST parts round-trip across UTC date boundary
  assert.deepEqual(formatTaskStartAtJstParts("2027-02-10T15:00:00.000Z"), {
    date: "2027-02-11",
    time: "00:00",
  });
  assert.deepEqual(formatTaskStartAtJstParts(new Date("2027-02-11T00:45:00.000Z")), {
    date: "2027-02-11",
    time: "09:45",
  });
  assert.deepEqual(formatTaskStartAtJstParts(null), { date: "", time: "" });

  // Compose from UI date + optional time
  assert.deepEqual(composeTaskStartAt("", ""), { value: null });
  assert.deepEqual(composeTaskStartAt("2027-02-11", ""), { value: "2027-02-11T00:00:00+09:00" });
  assert.deepEqual(composeTaskStartAt("2027-02-11", "09:15"), { value: "2027-02-11T09:15:00+09:00" });
  assert.match(composeTaskStartAt("", "09:15").error ?? "", /開始日も入力/);
  assert.match(composeTaskStartAt("2027-02-11", "9:5").error ?? "", /開始時刻を正しく/);

  // JST date vs dueOn cross-validation
  assert.equal(taskStartAtJstDate(Date.parse("2027-02-11T14:59:00Z")), "2027-02-11");
  assert.equal(taskStartAtJstDate(Date.parse("2027-02-11T15:00:00Z")), "2027-02-12");
  assert.equal(
    validateStartAtAgainstDueOn(Date.parse("2027-02-11T23:59:00+09:00"), "2027-02-11"),
    null,
  );
  assert.match(
    validateStartAtAgainstDueOn(Date.parse("2027-02-11T15:00:00Z"), "2027-02-11") ?? "",
    /期限日（日本時間）以前/,
  );

  // effectiveTaskStartMs selects latest non-null timestamp
  assert.equal(
    effectiveTaskStartMs({
      scheduledAt: null,
      stepStartAt: "2027-02-11T09:00:00+09:00",
      startAt: "2027-02-11T10:00:00+09:00",
    }),
    Date.parse("2027-02-11T10:00:00+09:00"),
  );
});

test("シナリオ1: 単発タスクの開始日時による作成・冪等性・編集・期限整合・AI着手候補/inbox/claimの時刻境界", async (t) => {
  const { sqlite, db, owner, agentA } = fixture(t);

  // 1. Create with date-only startAt (defaults to 00:00 JST) and dueOn
  const reqId = randomUUID();
  const created = await saveRequest(db, owner, {
    requestId: reqId,
    title: "朝イチ作業",
    description: "00:00 以降に着手",
    assignedAgentId: "a",
    startAt: "2027-02-11",
    dueOn: "2027-02-12",
  });
  assert.equal(created.startAt?.toISOString(), new Date("2027-02-11T00:00:00+09:00").toISOString());

  // Idempotent retry with identical startAt succeeds; different startAt fails 409
  const replay = await saveRequest(db, owner, {
    requestId: reqId,
    title: "朝イチ作業",
    description: "00:00 以降に着手",
    assignedAgentId: "a",
    startAt: "2027-02-11T00:00:00+09:00",
    dueOn: "2027-02-12",
  });
  assert.equal(replay.id, created.id);
  await assert.rejects(
    saveRequest(db, owner, {
      requestId: reqId,
      title: "朝イチ作業",
      description: "00:00 以降に着手",
      assignedAgentId: "a",
      startAt: "2027-02-11T09:00:00+09:00",
      dueOn: "2027-02-12",
    }),
    (err) => taskErrorStatus(err) === 409,
  );

  // 2. Reject startAt > dueOn on create and update
  await assert.rejects(
    saveRequest(db, owner, {
      requestId: randomUUID(),
      title: "期限超過開始",
      description: "",
      startAt: "2027-02-13T00:00:00+09:00",
      dueOn: "2027-02-12",
    }),
    (err) => taskErrorStatus(err) === 400,
  );
  const v1 = created.requestUpdatedAt!.getTime();
  await assert.rejects(
    saveRequest(db, owner, { requestVersion: v1, dueOn: "2027-02-10" }, created.id),
    (err) => taskErrorStatus(err) === 400,
  );
  await assert.rejects(
    saveRequest(db, owner, { requestVersion: v1, startAt: "2027-02-13T09:00+09:00" }, created.id),
    (err) => taskErrorStatus(err) === 400,
  );

  // 3. Edit startAt to 2027-02-10 12:00 JST (same day as dueOn updated to 2027-02-10)
  const edited = await saveRequest(
    db,
    owner,
    {
      requestVersion: v1,
      startAt: "2027-02-10T12:00",
      dueOn: "2027-02-10",
    },
    created.id,
  );
  const startMs = Date.parse("2027-02-10T12:00:00+09:00");
  assert.equal(edited.startAt?.getTime(), startMs);

  // Peer tasks for cross-check (regular unassigned + intake unrouted)
  const normalUnassigned = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "通常の未割当",
    description: "",
  });
  const unroutedIntake = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "受付待ち",
    description: "",
    intake: true,
  });

  // 4. Before startAt (11:59:59 JST): excluded from claimable/assigned/inbox, claim returns 409
  const justBefore = new Date(startMs - 1000);
  const assignedBefore = await listTasks(db, agentA, new URLSearchParams({ assigned_only: "true" }), undefined, false, justBefore);
  const claimableBefore = await listTasks(db, agentA, new URLSearchParams({ claimable_only: "true" }), undefined, false, justBefore);
  const dbClaimableBefore = await claimableTasks(db, "a", justBefore);
  const pendingBefore = await getPendingActions(db, agentA, { limit: 20, offset: 0 }, justBefore);
  const inboxBefore = await agentInbox(db, agentA, justBefore);

  assert.equal(assignedBefore.some((x) => x.id === edited.id), false);
  assert.equal(claimableBefore.some((x) => x.id === edited.id), false);
  assert.equal(claimableBefore.some((x) => x.id === normalUnassigned.id), true);
  assert.equal(claimableBefore.some((x) => x.id === unroutedIntake.id), false);
  assert.equal(dbClaimableBefore.some((x) => x.taskId === edited.id), false);
  assert.equal(pendingBefore.actions.some((x) => x.id === edited.id), false);
  assert.equal(inboxBefore.assigned_ready, undefined);

  await assert.rejects(
    recordEvent(db, agentA, edited.id, "claim", { version: 0 }, undefined, justBefore),
    (err) => taskErrorStatus(err) === 409 && /開始時刻/.test((err as Error).message),
  );
  await assert.rejects(
    recordEvent(db, agentA, unroutedIntake.id, "claim", { version: 0, assignedOnly: false }, undefined, justBefore),
    (err) => taskErrorStatus(err) === 409,
  );

  // 5. Exactly at startAt (12:00:00 JST): appears as assigned_ready, not yet overdue at +59m, overdue at +60m
  const exactStart = new Date(startMs);
  const assignedAtStart = await listTasks(db, agentA, new URLSearchParams({ assigned_only: "true" }), undefined, false, exactStart);
  assert.equal(assignedAtStart.some((x) => x.id === edited.id), true);
  const pendingAtStart = await getPendingActions(db, agentA, { limit: 20, offset: 0 }, exactStart);
  const readyAction = pendingAtStart.actions.find((x) => x.id === edited.id);
  assert.equal(readyAction?.reason, "assigned_ready");
  assert.equal(readyAction?.startAt?.getTime(), startMs);

  const at59m = new Date(startMs + 59 * 60_000);
  const pending59 = await getPendingActions(db, agentA, { limit: 20, offset: 0 }, at59m);
  assert.equal(pending59.actions.find((x) => x.id === edited.id)?.reason, "assigned_ready");

  const at60m = new Date(startMs + HOUR);
  const pending60 = await getPendingActions(db, agentA, { limit: 20, offset: 0 }, at60m);
  assert.equal(pending60.actions.find((x) => x.id === edited.id)?.reason, "assigned_overdue");

  // Atomic INSERT SQL guard: if start_at moves into the future between read and INSERT, claim still aborts 409
  const racingDb = new Proxy(db, {
    get(target, key, receiver) {
      if (key === "insert") {
        sqlite.prepare("UPDATE task SET start_at = ? WHERE id = ?").run(startMs + 60_000, edited.id);
      }
      return Reflect.get(target, key, receiver);
    },
  });
  await assert.rejects(
    recordEvent(racingDb, agentA, edited.id, "claim", { version: 0 }, undefined, exactStart),
    (err) => taskErrorStatus(err) === 409,
  );
  sqlite.prepare("UPDATE task SET start_at = ? WHERE id = ?").run(startMs, edited.id);

  // Claim succeeds at startAt
  const claimed = await recordEvent(db, agentA, edited.id, "claim", { version: 0 }, undefined, exactStart);
  assert.equal(claimed.status, "in_progress");

  // Editing startAt after claim is rejected with 409
  await assert.rejects(
    saveRequest(db, owner, { requestVersion: edited.requestUpdatedAt!.getTime(), startAt: null }, edited.id),
    (err) => taskErrorStatus(err) === 409,
  );
});

test("シナリオ2: MCP writeTask での作成・編集・解除・着手後拒否・定期回/工程子タスク保護・再実行での startAt 引継ぎ", async (t) => {
  const { db, owner, agentA, agentC } = fixture(t);

  // Create via MCP writeTask with startAt and dueOn
  const created = await writeTask(db, agentA, {
    title: "MCP開始予定タスク",
    description: "午後から開始",
    startAt: "2027-02-10T15:30",
    dueOn: "2027-02-11",
  });
  assert.equal(created.startAt?.getTime(), Date.parse("2027-02-10T15:30:00+09:00"));

  // Other agent cannot update
  await assert.rejects(
    writeTask(db, agentC, { startAt: null }, created.id),
    (err) => taskErrorStatus(err) === 403,
  );

  // Creator updates and clears startAt while pending
  const shifted = await writeTask(db, agentA, { startAt: "2027-02-10T16:00:00+09:00" }, created.id);
  assert.equal(shifted.startAt?.getTime(), Date.parse("2027-02-10T16:00:00+09:00"));
  // Updating dueOn earlier than existing startAt fails 400
  await assert.rejects(
    writeTask(db, agentA, { dueOn: "2027-02-09" }, created.id),
    (err) => taskErrorStatus(err) === 400,
  );
  const cleared = await writeTask(db, agentA, { startAt: null }, created.id);
  assert.equal(cleared.startAt, null);

  // Re-set startAt, then claim at startAt and verify post-claim startAt edit is 409 (before range check)
  const reset = await writeTask(db, agentA, { startAt: "2027-02-10T14:00+09:00" }, created.id);
  await recordEvent(db, agentA, reset.id, "claim", { version: 0, assignedOnly: false }, undefined, at(14));
  await assert.rejects(
    writeTask(db, agentA, { startAt: "2027-02-20T15:00+09:00" }, reset.id),
    (err) => taskErrorStatus(err) === 409,
  );
  // Post-claim dueOn earlier than preserved startAt is still rejected 400
  await assert.rejects(
    writeTask(db, agentA, { dueOn: "2027-02-09" }, reset.id),
    (err) => taskErrorStatus(err) === 400,
  );

  // Cancel and retry inherits startAt for one-off task
  const cancelled = await controlTask(db, owner, reset.id, "cancel", { version: 1 });
  const retried = await controlTask(db, owner, cancelled.id, "retry", { version: cancelled.version });
  assert.equal(retried.startAt?.getTime(), Date.parse("2027-02-10T14:00:00+09:00"));

  // Recurring occurrence and workflow child reject startAt writes with 403
  await saveSchedule(
    db,
    agentA,
    {
      title: "定例チェック",
      brief: { goal: "確認", work: "巡回", done: "報告" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 10, minute: 0 },
    },
    at(9),
  );
  const schedTasks = await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(9));
  const occ = schedTasks.find((x) => x.scheduleId !== null);
  assert.ok(occ);
  await assert.rejects(
    writeTask(db, agentA, { startAt: "2027-02-10T11:00+09:00" }, occ.id),
    (err) => taskErrorStatus(err) === 403,
  );

  const wfParent = await writeTask(db, agentA, {
    title: "工程親",
    description: "",
    workflow: { steps: ["工程1"] },
  });
  await recordEvent(db, agentA, wfParent.id, "claim", { version: 0, assignedOnly: false }, undefined, at(10));
  const allAfterClaim = await listTasks(db, agentA, new URLSearchParams(), undefined, false, at(10));
  const wfChild = allAfterClaim.find((x) => x.parentId === wfParent.id && x.flowStep === 0);
  assert.ok(wfChild);
  await assert.rejects(
    writeTask(db, agentA, { startAt: "2027-02-10T12:00+09:00" }, wfChild.id),
    (err) => taskErrorStatus(err) === 403,
  );
});

test("シナリオ3: 人担当（所有者・共有メンバー）の開始時刻ゲート、Todo件数バッジ、完了制御", async (t) => {
  const { db, owner, member } = fixture(t);
  const sharedProj = await setupSharedProject(db, owner, member, "editor");

  const ownTask = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "自分の午後タスク",
    description: "15時にやる",
    assignedToOwner: true,
    startAt: "2027-02-10T15:00+09:00",
  });
  const memberTask = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "共有メンバーの午後タスク",
    description: "15時にやる",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "v",
    startAt: "2027-02-10T15:00+09:00",
  });

  // Before startAt: excluded from Todo badge counts and completeOwnTask returns 409
  const before = at(14.99);
  assert.equal(await pendingTodoBadgeCount(db, owner, before), 0);
  assert.equal(await pendingTodoBadgeCount(db, member, before), 0);
  await assert.rejects(
    completeOwnTask(db, owner, ownTask.id, { assignmentVersion: ownTask.assignmentVersion }, before),
    (err) => taskErrorStatus(err) === 409 && /開始時刻/.test((err as Error).message),
  );
  await assert.rejects(
    completeOwnTask(db, member, memberTask.id, { assignmentVersion: memberTask.assignmentVersion }, before),
    (err) => taskErrorStatus(err) === 409 && /開始時刻/.test((err as Error).message),
  );

  // At startAt: included in Todo badge counts and completion succeeds
  const readyAt = at(15);
  assert.equal(await pendingTodoBadgeCount(db, owner, readyAt), 1);
  assert.equal(await pendingTodoBadgeCount(db, member, readyAt), 1);

  const doneOwn = await completeOwnTask(
    db,
    owner,
    ownTask.id,
    { assignmentVersion: ownTask.assignmentVersion, message: "実施しました" },
    readyAt,
  );
  assert.equal(doneOwn.status, "completed");
  const doneMember = await completeOwnTask(
    db,
    member,
    memberTask.id,
    { assignmentVersion: memberTask.assignmentVersion },
    readyAt,
  );
  assert.equal(doneMember.status, "completed");
  assert.equal(await pendingTodoBadgeCount(db, owner, readyAt), 0);
  assert.equal(await pendingTodoBadgeCount(db, member, readyAt), 0);
});

test("シナリオ4: 単発 startAt の1時間未着手通知（プッシュ・共有メンバープッシュ・メール・push-sw文面）と定期専用カレンダー維持", async (t) => {
  const { sqlite, db, owner, member, agentA } = fixture(t);
  const sharedProj = await setupSharedProject(db, owner, member, "editor");
  const nowStart = at(10).getTime();

  // Register push devices and enable schedule_overdue mail for owner & member
  sqlite.exec(
    `INSERT INTO push_subscription(endpoint,user_id,registered_at) VALUES
      ('https://push.example.test/u','u',0),
      ('https://push.example.test/v','v',0);`,
  );
  await setChannelPreference(db, owner, { channel: "email", topic: "schedule_overdue", enabled: true }, 0);
  await setChannelPreference(db, member, { channel: "email", topic: "schedule_overdue", enabled: true }, 0);

  // Create one-off task with future startAt = 2027-02-10 10:00 JST (createdAt is now < startAt)
  const oneOff = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "10時開始の単発タスク",
    description: "AIに頼む",
    projectId: sharedProj.id,
    assignedAgentId: "a",
    startAt: "2027-02-10T10:00+09:00",
  });

  // Also create a task whose startAt is in the past relative to createdAt (max(startAt, createdAt) = createdAt)
  const pastStartTask = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "過去開始日時タスク",
    description: "",
    assignedAgentId: "a",
    startAt: "2026-01-01T08:00+09:00",
  });
  const pastCreatedMs = pastStartTask.createdAt.getTime();
  const pastOverdue59 = await db.select().from(overdueOccurrences(db, pastCreatedMs + 59 * 60_000));
  assert.equal(pastOverdue59.some((r) => r.taskId === pastStartTask.id), false);
  const pastOverdue60 = await db.select().from(overdueOccurrences(db, pastCreatedMs + HOUR));
  assert.equal(pastOverdue60.some((r) => r.taskId === pastStartTask.id), true);

  // Before oneOff startAt + 1h (10:59 JST): oneOff is NOT yet overdue (even though createdAt was months earlier)
  const overdue59 = await db.select().from(overdueOccurrences(db, nowStart + 59 * 60_000));
  assert.equal(overdue59.some((r) => r.taskId === oneOff.id), false);

  // At oneOff startAt + 1h (11:00 JST): oneOff IS overdue with scheduleId === null
  const check11 = nowStart + HOUR;
  const overdue60 = await db.select().from(overdueOccurrences(db, check11));
  assert.equal(overdue60.some((r) => r.taskId === oneOff.id && r.scheduleId === null), true);

  // Owner push flow returns oneOff: true
  const ownerJobs = await pendingSchedulePush(db, check11);
  const ownerJob = ownerJobs.find((j) => j.job.taskId === oneOff.id);
  assert.ok(ownerJob);
  assert.ok(await claimSchedulePush(db, ownerJob, check11));
  const ownerNotice = await takeScheduleNotice(db, owner, { endpoint: "https://push.example.test/u" }, check11);
  assert.deepEqual(ownerNotice, { taskId: oneOff.id, oneOff: true });

  // Member push flow returns oneOff: true
  const memberJobs = await pendingMemberPush(db, check11);
  const memberJob = memberJobs.find((j) => j.job.taskId === oneOff.id);
  assert.ok(memberJob);
  assert.ok(await claimMemberPush(db, memberJob, check11));
  const memberNotice = await takeMemberPushNotice(db, member, { endpoint: "https://push.example.test/v" }, check11);
  assert.deepEqual(memberNotice, { kind: "overdue", taskId: oneOff.id, oneOff: true });

  // Email delivery uses one-off task phrasing instead of "定期タスク"
  const sent: Array<{ to: string; subject: string; text: string }> = [];
  await deliverPending(db, {
    origin: "https://taka.example.test",
    authSchema: "local",
    now: () => check11,
    send: async (mail) => {
      sent.push({ to: mail.to, subject: mail.subject, text: mail.text });
    },
  });
  const oneOffMails = sent.filter((m) => m.text.includes(oneOff.id));
  assert.equal(oneOffMails.length, 2);
  for (const mail of oneOffMails) {
    assert.match(mail.subject, /開始時刻から1時間以上、タスクが引き受けられていません/);
    assert.doesNotMatch(mail.subject, /定期タスク/);
  }

  // push-sw.js noticeOptions renders one-off vs recurring copy accurately
  const swSource = readFileSync(new URL("../../public/push-sw.js", import.meta.url), "utf8");
  const swSandbox = { self: { addEventListener() {} } };
  runInNewContext(swSource + "\nthis.__noticeOptions = noticeOptions;", swSandbox);
  const noticeOptions = (swSandbox as unknown as {
    __noticeOptions: (arg: Record<string, unknown>) => { body: string } | null;
  }).__noticeOptions;
  assert.equal(
    noticeOptions({ taskId: oneOff.id, oneOff: true })?.body,
    "開始時刻から1時間以上、タスクが引き受けられていません。",
  );
  assert.equal(
    noticeOptions({ taskId: oneOff.id, assignedToOwner: true, oneOff: true })?.body,
    "開始時刻から1時間以上、自分担当のタスクが未完了です。",
  );
  assert.equal(
    noticeOptions({ taskId: oneOff.id })?.body,
    "予定時刻から1時間以上、定期タスクが引き受けられていません。",
  );

  // Schedule calendar stays strictly for recurring schedules (no one-off startAt tasks leaked)
  const cal = await scheduleCalendar(db, owner, { month: "2027-02" }, at(9));
  const calItems = Object.values(cal.days).flat();
  assert.equal(calItems.some((item) => item.title === oneOff.title), false);
  // Sanity: recurring schedule still appears on calendar
  await saveSchedule(
    db,
    agentA,
    {
      title: "定期カレンダー確認",
      brief: { goal: "確認", work: "巡回", done: "報告" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
    },
    at(8),
  );
  const calWithSched = await scheduleCalendar(db, owner, { month: "2027-02" }, at(9));
  const calItems2 = Object.values(calWithSched.days).flat();
  assert.equal(calItems2.some((item) => item.title === "定期カレンダー確認"), true);
  assert.equal(calItems2.some((item) => item.title === oneOff.title), false);
});

test("シナリオ5: ハヤテ検索・詳細・添付コンテキスト・依存関係資格・reasons.jsでの開始日時対応", async (t) => {
  const { db, owner } = fixture(t);
  const created = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "明日朝の準備",
    description: "開始時刻を待つタスク",
    assignedAgentId: "a",
    startAt: "2027-02-11T09:00+09:00",
    dueOn: "2027-02-11",
  });

  const now = at(12); // 2027-02-10 12:00 JST
  assert.equal(
    isWaitingForStartTime({ status: "pending", scheduledAt: null, stepStartAt: null, startAt: created.startAt }, now),
    true,
  );
  assert.equal(
    isWaitingForStartTime(
      { status: "pending", scheduledAt: null, stepStartAt: null, startAt: created.startAt },
      new Date("2027-02-11T09:00:00+09:00"),
    ),
    false,
  );

  // Hayate tools: search by date=scheduled and get_task return startAt + waitingForStartTime
  const execute = boardTools(db, owner, now);
  const searchRes = await execute({
    name: "search_tasks",
    args: { date: "scheduled", from: "2027-02-11", until: "2027-02-12" },
  });
  const searchData = searchRes?.data as { total: number; items: Array<Record<string, unknown>> };
  assert.equal(searchData.total, 1);
  assert.equal(searchData.items[0]?.title, "明日朝の準備");
  assert.equal(searchData.items[0]?.waitingForStartTime, true);
  assert.ok(searchData.items[0]?.startAt);

  const taskNumber = searchData.items[0]?.number as number;
  const detailRes = await execute({ name: "get_task", args: { number: taskNumber } });
  const detailTask = (detailRes?.data as { task?: Record<string, unknown> } | undefined)?.task;
  assert.ok(detailTask);
  assert.equal(detailTask.waitingForStartTime, true);
  assert.ok(detailTask.startAt);

  // hayateGroups "今日の定期タスク" does NOT mix one-off startAt tasks
  const groups = hayateGroups({
    today: "2027-02-11",
    tasks: [
      {
        status: "pending",
        scheduledAt: null,
        stepStartAt: null,
        startAt: "2027-02-11T09:00:00+09:00",
      } as Parameters<typeof hayateGroups>[0]["tasks"][number],
    ],
  });
  assert.equal(groups["今日の定期タスク"].length, 0);

  // Hayate attached context includes startAt and waitingForStartTime
  const resolved = await resolveHayateContexts(db, owner, [{ kind: "task", taskId: created.id }], now);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]?.kind, "task");
  if (resolved[0]?.kind === "task") {
    assert.equal(resolved[0].startAt?.getTime(), created.startAt?.getTime());
    assert.equal(resolved[0].waitingForStartTime, true);
  }

  // Dependency eligibility & snapshotEligibility mark future startAt as "scheduled"
  assert.equal(
    dependencyEligibility(
      {
        candidate: true,
        scheduledAt: null,
        stepStartAt: null,
        startAt: created.startAt,
        intake: false,
        assignedAgentId: "a",
        activeReservation: true,
        hasAgent: true,
      },
      now,
    ),
    "scheduled",
  );
  assert.equal(
    snapshotEligibility(
      {
        scheduledAt: null,
        stepStartAt: null,
        startAt: created.startAt!.toISOString(),
        intake: false,
        assignedAgentId: "a",
      },
      new Map([["a", "AI-A"]]),
      now,
    ),
    "scheduled",
  );

  // reasons.js waitingReason reports "開始時刻待ち" before startAt and clears at startAt
  const reasonsSrc = readFileSync(new URL("../../public/live/reasons.js", import.meta.url), "utf8");
  const reasonsCtx = {};
  runInNewContext(reasonsSrc + "\nthis.__waitingReason = waitingReason;", reasonsCtx);
  const waitingReason = (reasonsCtx as unknown as {
    __waitingReason: (task: Record<string, unknown>, nowMs: number) => [string, string] | null;
  }).__waitingReason;
  const beforeReason = waitingReason(
    { status: "pending", blockedBy: [], startAt: created.startAt!.toISOString(), assignedAgentId: "a" },
    now.getTime(),
  );
  assert.deepEqual(Array.from(beforeReason ?? []), ["開始時刻待ち", "予定時刻になると着手できます"]);
  const afterReason = waitingReason(
    { status: "pending", blockedBy: [], startAt: created.startAt!.toISOString(), assignedAgentId: "a" },
    created.startAt!.getTime(),
  );
  assert.deepEqual(Array.from(afterReason ?? []), ["引き受け待ち", "指定した AI の次の巡回をお待ちください"]);
});
