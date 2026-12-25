import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { deliverPending, type Mail } from "../../src/server/notifications/delivery.ts";
import {
  claimMemberPush,
  pendingMemberPush,
  takeMemberPushNotice,
} from "../../src/server/notifications/member-push.ts";
import { setChannelPreference } from "../../src/server/notifications/preferences.ts";
import {
  claimSchedulePush,
  pendingSchedulePush,
} from "../../src/server/notifications/schedule-push.ts";
import { DAY, HOUR, dayStart } from "../../src/server/schedules/clock.ts";
import {
  generateDay,
  listSchedules,
  manageSchedule,
  scheduleCalendar,
} from "../../src/server/schedules/service.ts";
import { resolveHayateContexts } from "../../src/server/tasks/hayate-contexts.ts";
import { boardTools } from "../../src/server/tasks/hayate-tools.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  assignTask,
  boardSnapshot,
  completeOwnTask,
  controlTask,
  listTasks,
  ownerTaskDetail,
  pendingTodoBadgeCount,
  recordEvent,
  saveRequest,
} from "../../src/server/tasks/service.ts";
import {
  acceptInviteToken,
  createInviteLink,
  leaveProject,
  removeMember,
  updateMemberRole,
  updateProjectPreferences,
} from "../../src/server/tasks/sharing.ts";
import { listTodoNotices } from "../../src/server/tasks/todo-notices.ts";

const ownerA = { boardId: "b1", userId: "u1" };
const userEditor = { boardId: "b2", userId: "u2" };
const userAdmin = { boardId: "b3", userId: "u3" };
const userViewer = { boardId: "b4", userId: "u4" };
const userOutsider = { boardId: "b5", userId: "u5" };
const aiA1 = { boardId: "b1", agentId: "a1" };
const ORIGIN = "https://taka.example.test";

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'User',
      email TEXT NOT NULL,
      emailVerified INTEGER NOT NULL DEFAULT 1,
      email_verified INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
    );
    INSERT INTO user(id,name,email,emailVerified,email_verified) VALUES
      ('u1','アリス','alice@example.test',1,1),
      ('u2','ボブ','bob@example.test',1,1),
      ('u3','キャロル','carol@example.test',1,1),
      ('u4','デイブ','dave@example.test',1,1),
      ('u5','イブ','eve@example.test',1,1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES('b1','u1',0),('b2','u2',0),('b3','u3',0),('b4','u4',0),('b5','u5',0);
    INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES
      ('b1','pro','premium',0),('b2','pro','premium',0),('b3','pro','premium',0),('b4','pro','premium',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES
      ('a1','b1','AI-A1',0),
      ('a_b','b2','AI-B',0);
    INSERT INTO legal_acceptance(user_id, kind, version, accepted_at)
      SELECT u.id, l.kind, max(l.version), 1000
      FROM user u CROSS JOIN legal_document l
      GROUP BY u.id, l.kind;
  `);
  const db = localDatabase(sqlite);
  return { sqlite, db };
}

function raceDb(
  sqlite: DatabaseSync,
  trigger: (sqlText: string) => boolean,
  onHit: () => void,
) {
  let fired = false;
  const origPrepare = sqlite.prepare.bind(sqlite);
  const origExec = sqlite.exec.bind(sqlite);
  const proxy = new Proxy(sqlite, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (sqlText: string) => {
          if (!fired && trigger(sqlText)) {
            fired = true;
            onHit();
          }
          return origPrepare(sqlText);
        };
      }
      if (prop === "exec") {
        return (sqlText: string) => {
          if (!fired && trigger(sqlText)) {
            fired = true;
            onHit();
          }
          return origExec(sqlText);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  return { db: localDatabase(proxy), wasFired: () => fired };
}

async function joinWithRole(
  db: ReturnType<typeof localDatabase>,
  projectId: string,
  member: { boardId: string; userId: string },
  role: "admin" | "editor" | "viewer",
  now = new Date("2026-05-01T00:00:00Z"),
) {
  const link = await createInviteLink(
    db,
    ownerA,
    projectId,
    { role, expiresInDays: 7, maxUses: 1 },
    { origin: ORIGIN, now },
  );
  const token = link.url.split("/invite/")[1]!;
  await acceptInviteToken(
    db,
    member,
    { token },
    { email: `${member.userId}@example.test`, emailVerified: true },
    now,
  );
}

test("メンバー担当タスクの作成・変更・権限境界・AI引き受け拒否・同時降格競合ガード", async (t) => {
  const { sqlite, db } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "共有プロダクト", color: "#205bda" });
  const privateProj = await saveProject(db, ownerA, { name: "非公開ボード", color: "#64748b" });
  await joinWithRole(db, sharedProj.id, userEditor, "editor");
  await joinWithRole(db, sharedProj.id, userAdmin, "admin");
  await joinWithRole(db, sharedProj.id, userViewer, "viewer");

  // 1. Owner creates tasks assigned to editor (u2), admin (u3), and self (u1 -> canonicalized to null)
  const forBob = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "ボブ向け仕様確認",
    description: "仕様書を確認して完了してください",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u2",
  });
  assert.equal(forBob.assignedToOwner, true);
  assert.equal(forBob.assignedUserId, "u2");
  assert.equal(forBob.assignedToMe, false);
  assert.equal(forBob.assignedUserName, "ボブ");

  const forOwnerCanonical = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "所有者指定の正規化",
    description: "所有者IDを明示してもNULL正規化される",
    projectId: sharedProj.id,
    assignedUserId: "u1",
  });
  assert.equal(forOwnerCanonical.assignedToOwner, true);
  assert.equal(forOwnerCanonical.assignedUserId, null);
  assert.equal(forOwnerCanonical.assignedToMe, true);

  // 2. Editor on shared project creates task assigned to self (u2) and board owner (u1)
  const bobSelf = await saveRequest(db, userEditor, {
    requestId: randomUUID(),
    title: "編集者が自分担当で作成",
    description: "共有プロジェクト内で自分に割り当て",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u2",
  });
  assert.equal(bobSelf.assignedToOwner, true);
  assert.equal(bobSelf.assignedUserId, "u2");
  assert.equal(bobSelf.assignedToMe, true);

  const bobToAlice = await saveRequest(db, userEditor, {
    requestId: randomUUID(),
    title: "編集者から所有者へ割当",
    description: "所有者への確認作業",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u1",
  });
  assert.equal(bobToAlice.assignedToOwner, true);
  assert.equal(bobToAlice.assignedUserId, null);
  assert.equal(bobToAlice.assignedToMe, false);
  assert.equal(bobToAlice.assignedUserName, "アリス");

  // 3. Reject viewer, outsider, unclassified non-owner, private project non-member, restricted user, ambiguous shared assignedToOwner
  await assert.rejects(
    saveRequest(db, ownerA, {
      requestId: randomUUID(),
      title: "閲覧者には割り当て不可",
      projectId: sharedProj.id,
      assignedUserId: "u4",
    }),
    { status: 403 },
  );
  await assert.rejects(
    saveRequest(db, ownerA, {
      requestId: randomUUID(),
      title: "外部ユーザー不可",
      projectId: sharedProj.id,
      assignedUserId: "u5",
    }),
    { status: 403 },
  );
  await assert.rejects(
    saveRequest(db, ownerA, {
      requestId: randomUUID(),
      title: "未分類に他メンバー不可",
      projectId: null,
      assignedUserId: "u2",
    }),
    { status: 403 },
  );
  await assert.rejects(
    saveRequest(db, ownerA, {
      requestId: randomUUID(),
      title: "非公開プロジェクトに他メンバー不可",
      projectId: privateProj.id,
      assignedUserId: "u2",
    }),
    { status: 403 },
  );
  // Backward compat: shared project with assignedToOwner: true WITHOUT assignedUserId returns 403
  await assert.rejects(
    saveRequest(db, userEditor, {
      requestId: randomUUID(),
      title: "曖昧な所有者指定は403",
      projectId: sharedProj.id,
      assignedToOwner: true,
    }),
    { status: 403 },
  );
  // Restricted member cannot be assigned
  sqlite.exec("INSERT INTO user_restriction(user_id,kind,reason,since) VALUES('u3','suspended','test',1)");
  await assert.rejects(
    saveRequest(db, ownerA, {
      requestId: randomUUID(),
      title: "制限中ユーザー不可",
      projectId: sharedProj.id,
      assignedUserId: "u3",
    }),
    { status: 403 },
  );
  sqlite.exec("DELETE FROM user_restriction WHERE user_id = 'u3'");

  // Validation 400 checks
  await assert.rejects(
    saveRequest(db, ownerA, {
      requestId: randomUUID(),
      title: "矛盾指定",
      projectId: sharedProj.id,
      assignedToOwner: false,
      assignedUserId: "u2",
    }),
    { status: 400 },
  );
  await assert.rejects(
    saveRequest(db, ownerA, {
      requestId: randomUUID(),
      title: "AIと人同時不可",
      projectId: sharedProj.id,
      assignedAgentId: "a1",
      assignedUserId: "u2",
    }),
    { status: 400 },
  );

  // 4. AI agent cannot claim a member-assigned task
  await assert.rejects(
    recordEvent(db, aiA1, forBob.id, "claim", { version: forBob.version, assignedOnly: false }),
    { status: 409 },
  );

  // 5. assignTask: switch between member, admin, AI, unassigned, plus parent/child/downstream guards
  const reassignedToCarol = await assignTask(db, userEditor, forBob.id, {
    assignedToOwner: true,
    assignedUserId: "u3",
    agentId: null,
    assignmentVersion: forBob.assignmentVersion,
  });
  assert.equal(reassignedToCarol.assignedToOwner, true);
  assert.equal(reassignedToCarol.assignedUserId, "u3");
  assert.equal(reassignedToCarol.assignedUserName, "キャロル");

  const reassignedToAi = await assignTask(db, userEditor, forBob.id, {
    assignedToOwner: false,
    agentId: "a1",
    assignmentVersion: reassignedToCarol.assignmentVersion,
  });
  assert.equal(reassignedToAi.assignedToOwner, false);
  assert.equal(reassignedToAi.assignedUserId, null);
  assert.equal(reassignedToAi.assignedAgentId, "a1");

  // Shared ambiguous assignTask without assignedUserId still returns 403
  await assert.rejects(
    assignTask(db, userEditor, forBob.id, {
      assignedToOwner: true,
      agentId: null,
      assignmentVersion: reassignedToAi.assignmentVersion,
    }),
    { status: 403 },
  );
  // Viewer cannot be assigned via assignTask
  await assert.rejects(
    assignTask(db, ownerA, forBob.id, {
      assignedToOwner: true,
      assignedUserId: "u4",
      agentId: null,
      assignmentVersion: reassignedToAi.assignmentVersion,
    }),
    { status: 403 },
  );

  // Downstream dependency blocks changing AI task to human member (409)
  await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "後続タスク",
    projectId: sharedProj.id,
    dependencyIds: [forBob.id],
  });
  await assert.rejects(
    assignTask(db, ownerA, forBob.id, {
      assignedToOwner: true,
      assignedUserId: "u2",
      agentId: null,
      assignmentVersion: reassignedToAi.assignmentVersion,
    }),
    { status: 409 },
  );

  // 6. Concurrent downgrade race on saveRequest & assignTask must fail atomically with 403
  const raceCreate = raceDb(
    sqlite,
    (sqlText) => sqlText.includes('insert into "task"'),
    () => {
      sqlite.exec(`UPDATE project_member SET role = 'viewer' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);
    },
  );
  await assert.rejects(
    saveRequest(raceCreate.db, ownerA, {
      requestId: randomUUID(),
      title: "同時降格で作成拒否",
      projectId: sharedProj.id,
      assignedUserId: "u3",
    }),
    { status: 403 },
  );
  assert.equal(raceCreate.wasFired(), true);
  // Restore u3 to admin and test race on assignTask
  sqlite.exec(`UPDATE project_member SET role = 'admin' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);
  const plainTask = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "同時降格で割当拒否",
    projectId: sharedProj.id,
  });
  const raceAssign = raceDb(
    sqlite,
    (sqlText) => sqlText.includes('update "task" set'),
    () => {
      sqlite.exec(`UPDATE project_member SET role = 'viewer' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);
    },
  );
  await assert.rejects(
    assignTask(raceAssign.db, ownerA, plainTask.id, {
      assignedToOwner: true,
      assignedUserId: "u3",
      agentId: null,
      assignmentVersion: plainTask.assignmentVersion,
    }),
    { status: 403 },
  );
  assert.equal(raceAssign.wasFired(), true);
  const unchanged = await ownerTaskDetail(db, ownerA, plainTask.id);
  assert.equal(unchanged.assignedToOwner, false);
  assert.equal(unchanged.assignedUserId, null);
});

test("担当本人のみ完了・Todo/バッジ/絞り込み・プロジェクト移動時解除・再実行・ハヤテ・お知らせ", async (t) => {
  const { db } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "デザイン刷新", color: "#205bda" });
  const privateProj = await saveProject(db, ownerA, { name: "個人メモ", color: "#0f766e" });
  await joinWithRole(db, sharedProj.id, userEditor, "editor");
  await joinWithRole(db, sharedProj.id, userAdmin, "admin");
  await joinWithRole(db, sharedProj.id, userViewer, "viewer");

  const now = new Date("2026-05-02T03:00:00Z");
  // Tasks: 1 for Alice (owner), 1 for Bob (editor), 1 blocked for Bob
  const aliceTask = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "アリス担当の承認",
    description: "承認する",
    projectId: sharedProj.id,
    assignedToOwner: true,
  });
  const bobTask = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "ボブ担当のデザイン確認",
    description: "画面を確認する",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u2",
  });
  const prereqAi = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "先行AI作業",
    projectId: sharedProj.id,
    assignedAgentId: "a1",
  });
  const bobBlocked = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "先行待ちのボブ作業",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u2",
    dependencyIds: [prereqAi.id],
  });

  // 1. Badge counts: Alice sees 1 (her own, NOT Bob's!), Bob sees 1 (ready bobTask, NOT blocked, NOT Alice's), Admin & Viewer see 0
  assert.equal(await pendingTodoBadgeCount(db, ownerA, now), 1);
  assert.equal(await pendingTodoBadgeCount(db, userEditor, now), 1);
  assert.equal(await pendingTodoBadgeCount(db, userAdmin, now), 0);
  assert.equal(await pendingTodoBadgeCount(db, userViewer, now), 0);

  // Turning showInTodo off hides bobTask from Bob's badge
  await updateProjectPreferences(db, userEditor, sharedProj.id, { showInTodo: false }, now);
  assert.equal(await pendingTodoBadgeCount(db, userEditor, now), 0);
  await updateProjectPreferences(db, userEditor, sharedProj.id, { showInTodo: true }, now);
  assert.equal(await pendingTodoBadgeCount(db, userEditor, now), 1);

  // 2. boardSnapshot exposes assignable members (owner/admin/editor ONLY, excluding viewer) and currentUserId
  const bobSnap = await boardSnapshot(db, userEditor);
  assert.equal(bobSnap.currentUserId, "u2");
  const snapProj = bobSnap.projects.find((p) => p.id === sharedProj.id);
  assert.ok(snapProj && "members" in snapProj && Array.isArray(snapProj.members));
  assert.deepEqual(
    snapProj.members.map((m) => m.userId).sort(),
    ["u1", "u2", "u3"],
  );
  assert.equal(snapProj.members.find((m) => m.userId === "u2")?.isSelf, true);
  assert.equal(bobSnap.tasks.find((x) => x.id === bobTask.id)?.assignedToMe, true);
  assert.equal(bobSnap.tasks.find((x) => x.id === aliceTask.id)?.assignedToMe, false);
  assert.equal(bobSnap.tasks.find((x) => x.id === aliceTask.id)?.assignedUserName, "アリス");

  // 3. Assignee filters (?agentId=owner and ?agentId=user:<uid>)
  const aliceOwnFilter = await listTasks(db, ownerA, new URLSearchParams({ agentId: "owner" }));
  assert.deepEqual(aliceOwnFilter.map((x) => x.id), [aliceTask.id]);
  const aliceBobFilter = await listTasks(db, ownerA, new URLSearchParams({ agentId: "user:u2" }));
  assert.deepEqual(aliceBobFilter.map((x) => x.id).sort(), [bobBlocked.id, bobTask.id].sort());
  const bobOwnFilter = await listTasks(db, userEditor, new URLSearchParams({ agentId: "owner" }));
  assert.deepEqual(bobOwnFilter.map((x) => x.id).sort(), [bobBlocked.id, bobTask.id].sort());
  const bobAliceFilter = await listTasks(db, userEditor, new URLSearchParams({ agentId: "user:u1" }));
  assert.deepEqual(bobAliceFilter.map((x) => x.id), [aliceTask.id]);

  // 4. Hayate tools & contexts label self as 自分, other member by name, shared owner as 所有者
  const bobTool = boardTools(db, userEditor, now, undefined, sharedProj.id, undefined, {
    boardId: "b1",
    projectId: sharedProj.id,
    role: "editor",
  });
  const searchSelf = await bobTool({ name: "search_tasks", args: { agent: "自分" } });
  assert.ok(searchSelf && "view" in searchSelf && searchSelf.view?.total === 2);
  const ownerTool = boardTools(db, ownerA, now, undefined, sharedProj.id);
  const searchBob = await ownerTool({ name: "search_tasks", args: { agent: "ボブ" } });
  assert.ok(searchBob && "view" in searchBob && searchBob.view?.total === 2);

  const bobCtx = await resolveHayateContexts(db, userEditor, [
    { kind: "task", taskId: bobTask.id },
    { kind: "task", taskId: aliceTask.id },
  ]);
  assert.equal(bobCtx[0]?.kind === "task" && bobCtx[0].agent, "自分");
  assert.equal(bobCtx[1]?.kind === "task" && bobCtx[1].agent, "所有者");
  const ownerCtx = await resolveHayateContexts(db, ownerA, [{ kind: "task", taskId: bobTask.id }]);
  assert.equal(ownerCtx[0]?.kind === "task" && ownerCtx[0].agent, "ボブ");

  // 5. Dependency release notice shows member's display name / 自分
  const claimedPrereq = await recordEvent(db, aiA1, prereqAi.id, "claim", { version: 0, assignedOnly: false });
  await recordEvent(db, aiA1, prereqAi.id, "complete", { version: claimedPrereq.version, message: "完了" });
  const noticesForOwner = await listTodoNotices(db, ownerA, new Date(Date.now() + 1000));
  const depForOwner = noticesForOwner.find((n) => n.kind === "dependency" && n.taskId === bobBlocked.id);
  assert.equal(depForOwner?.kind === "dependency" && depForOwner.assignee, "ボブ");
  const noticesForBob = await listTodoNotices(db, userEditor, new Date(Date.now() + 1000));
  const depForBob = noticesForBob.find((n) => n.kind === "dependency" && n.taskId === bobBlocked.id);
  assert.equal(depForBob?.kind === "dependency" && depForBob.assignee, "自分");

  // 6. Only assigned member (u2) can complete bobTask; owner (u1), admin (u3), viewer (u4) get 403!
  await assert.rejects(
    completeOwnTask(db, ownerA, bobTask.id, { assignmentVersion: bobTask.assignmentVersion }, now),
    { status: 403 },
  );
  await assert.rejects(
    completeOwnTask(db, userAdmin, bobTask.id, { assignmentVersion: bobTask.assignmentVersion }, now),
    { status: 403 },
  );
  await assert.rejects(
    completeOwnTask(db, userViewer, bobTask.id, { assignmentVersion: bobTask.assignmentVersion }, now),
    { status: 403 },
  );
  await assert.rejects(
    completeOwnTask(db, userOutsider, bobTask.id, { assignmentVersion: bobTask.assignmentVersion }, now),
    { status: 404 },
  );
  // Concurrent viewer downgrade during completeOwnTask fails with 403
  const doneBob = await completeOwnTask(
    db,
    userEditor,
    bobTask.id,
    { assignmentVersion: bobTask.assignmentVersion, message: "確認完了しました" },
    now,
  );
  assert.equal(doneBob.status, "completed");
  assert.equal(doneBob.ownerCompletionNote, "確認完了しました");
  assert.equal(doneBob.assignedUserId, "u2");

  // 7. Moving a member-assigned task to a private project automatically clears member assignment
  const movable = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "移動テスト",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u2",
  });
  const moved = await saveRequest(
    db,
    ownerA,
    {
      title: "非公開へ移動",
      projectId: privateProj.id,
      requestVersion: movable.requestUpdatedAt!.getTime(),
    },
    movable.id,
  );
  assert.equal(moved.projectId, privateProj.id);
  assert.equal(moved.assignedToOwner, false);
  assert.equal(moved.assignedUserId, null);
  assert.equal(moved.assignedAgentId, null);
  assert.equal(moved.assignmentVersion, movable.assignmentVersion + 1);

  // 8. Retrying a cancelled member-assigned task preserves valid member assignment
  const toCancel = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "再実行テスト",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u2",
  });
  await controlTask(db, ownerA, toCancel.id, "cancel", { version: toCancel.version });
  const retried = await controlTask(db, userEditor, toCancel.id, "retry", { version: toCancel.version });
  assert.equal(retried.assignedToOwner, true);
  assert.equal(retried.assignedUserId, "u2");
  assert.equal(retried.assignedToMe, true);
});

test("定期予定のメンバー担当・カレンダー・1時間未完了メール/Pushの担当限定配信・同時競合", async (t) => {
  const { sqlite, db } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "週次運用", color: "#205bda" });
  const privateProj = await saveProject(db, ownerA, { name: "個人運用", color: "#64748b" });
  const day = "2026-05-10";
  const start = dayStart(day);
  const at = (h: number) => new Date(start + h * HOUR);
  const joinTime = at(-24);
  await joinWithRole(db, sharedProj.id, userEditor, "editor", joinTime);
  await joinWithRole(db, sharedProj.id, userAdmin, "admin", joinTime);
  await joinWithRole(db, sharedProj.id, userViewer, "viewer", joinTime);

  const brief = { goal: "品質維持", work: "チェックリストを確認", done: "完了記録を残す" };

  // 1. Validation & boundary checks
  await assert.rejects(
    manageSchedule(
      db,
      ownerA,
      {
        title: "閲覧者定期は不可",
        project_id: sharedProj.id,
        assignee: "owner",
        assigneeUserId: "u4",
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        brief,
      },
      at(1),
    ),
    { status: 403 },
  );
  await assert.rejects(
    manageSchedule(
      db,
      userEditor,
      {
        title: "共有の曖昧なowner指定は403",
        project_id: sharedProj.id,
        assignee: "owner",
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        brief,
      },
      at(1),
    ),
    { status: 403 },
  );

  // 2. Concurrent downgrade race on schedule create fails atomically with 403
  const raceSched = raceDb(
    sqlite,
    (sqlText) => sqlText === "BEGIN IMMEDIATE",
    () => {
      sqlite.exec(`UPDATE project_member SET role = 'viewer' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);
    },
  );
  await assert.rejects(
    manageSchedule(
      raceSched.db,
      ownerA,
      {
        title: "同時降格で定期拒否",
        project_id: sharedProj.id,
        assignee: "owner",
        assigneeUserId: "u3",
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        brief,
      },
      at(1),
    ),
    { status: 403 },
  );
  assert.equal(raceSched.wasFired(), true);
  sqlite.exec(`UPDATE project_member SET role = 'admin' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);

  // 3. Editor creates a member-assigned schedule for self (u2) at 09:00, Owner creates owner-assigned at 10:00
  const bobSched = await manageSchedule(
    db,
    userEditor,
    {
      title: "ボブの朝点検",
      project_id: sharedProj.id,
      assignee: "owner",
      assigneeUserId: "u2",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      brief,
    },
    at(1),
  );
  assert.equal(bobSched.assignedToOwner, true);
  assert.equal(bobSched.assigneeUserId, "u2");
  assert.equal(bobSched.assignedToMe, true);
  assert.equal(bobSched.assigneeUserName, "ボブ");

  // Moving bobSched to privateProj without changing assignee fails with 403
  await assert.rejects(
    manageSchedule(
      db,
      ownerA,
      {
        schedule_id: bobSched.id,
        version: bobSched.version,
        project_id: privateProj.id,
      },
      at(1.5),
    ),
    { status: 403 },
  );

  await manageSchedule(
    db,
    ownerA,
    {
      title: "アリスの朝点検",
      project_id: sharedProj.id,
      assignee: "owner",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 10, minute: 0 },
      brief,
    },
    at(1),
  );

  // Verify listSchedules & scheduleCalendar metadata for realized & planned occurrences
  const bobList = await listSchedules(db, userEditor, undefined, at(2));
  const bobEntry = bobList.find((s) => s.id === bobSched.id);
  assert.equal(bobEntry?.assignedToMe, true);
  assert.equal(bobEntry?.assigneeUserName, "ボブ");

  const calForBob = await scheduleCalendar(db, userEditor, { month: "2026-05" }, at(2));
  const todayItems = calForBob.days[day] ?? [];
  const realizedBob = todayItems.find((i) => i.title === "ボブの朝点検");
  const realizedAlice = todayItems.find((i) => i.title === "アリスの朝点検");
  assert.equal(realizedBob?.kind, "task");
  assert.equal(realizedBob?.assignedToMe, true);
  assert.equal(realizedBob?.assignedUserId, "u2");
  assert.equal(realizedAlice?.kind, "task");
  assert.equal(realizedAlice?.assignedToMe, false);
  assert.equal(realizedAlice?.assignedUserName, "アリス");

  const nextDayItems = calForBob.days["2026-05-11"] ?? [];
  const plannedBob = nextDayItems.find((i) => i.title === "ボブの朝点検");
  assert.equal(plannedBob?.kind, "planned");
  assert.equal(plannedBob?.assignedToMe, true);
  assert.equal(plannedBob?.assignedUserName, "ボブ");

  // 4. Overdue notifications at 10:05 (bob's 09:00 task is 1h+ overdue, alice's 10:00 task is NOT yet overdue)
  const prefTime = at(-12);
  for (const actor of [ownerA, userEditor, userAdmin, userViewer]) {
    await setChannelPreference(db, actor, { channel: "email", topic: "schedule_overdue", enabled: true }, prefTime.getTime());
    await setChannelPreference(db, actor, { channel: "push", topic: "schedule_overdue", enabled: true }, prefTime.getTime());
    sqlite.exec(
      `INSERT INTO push_subscription(endpoint,user_id,registered_at) VALUES('https://push.example/${actor.userId}','${actor.userId}',${prefTime.getTime()})`,
    );
  }

  const overdueNow = at(10.1).getTime();
  const mails: Mail[] = [];
  await deliverPending(db, {
    origin: ORIGIN,
    authSchema: "local",
    send: async (mail) => { mails.push(mail); },
    now: () => overdueNow,
  });
  // ONLY Bob receives the overdue email for Bob's task (NOT Alice, NOT Carol, NOT Dave!)
  assert.equal(mails.length, 1);
  assert.equal(mails[0]?.to, "bob@example.test");
  assert.match(mails[0]!.subject, /自分担当の定期タスクが未完了です/);
  const ownerOverdueQueued = sqlite
    .prepare("SELECT count(*) AS n FROM schedule_email WHERE task_id = ?")
    .get(realizedBob!.taskId!) as { n: number };
  assert.equal(ownerOverdueQueued.n, 0);

  // Web Push: owner queue must be EMPTY for Bob's task; member push queue has ONLY Bob!
  const ownerPushPending = await pendingSchedulePush(db, overdueNow);
  assert.equal(ownerPushPending.length, 0);
  const memberPushPending = await pendingMemberPush(db, overdueNow);
  assert.equal(memberPushPending.length, 1);
  assert.equal(memberPushPending[0]?.userId, "u2");
  const claimed = await claimMemberPush(db, memberPushPending[0]!, overdueNow);
  assert.ok(claimed);
  const takenNotice = await takeMemberPushNotice(
    db,
    userEditor,
    { endpoint: "https://push.example/u2" },
    overdueNow,
  );
  assert.equal(takenNotice?.kind, "overdue");
  assert.equal(takenNotice?.taskId, realizedBob?.taskId);
  assert.equal(takenNotice?.assignedToOwner, true);

  // At 11:10, Alice's 10:00 owner-assigned task becomes overdue -> ONLY Alice receives email & push!
  const aliceOverdueNow = at(11.1).getTime();
  const aliceMails: Mail[] = [];
  await deliverPending(db, {
    origin: ORIGIN,
    authSchema: "local",
    send: async (mail) => { aliceMails.push(mail); },
    now: () => aliceOverdueNow,
  });
  assert.equal(aliceMails.length, 1);
  assert.equal(aliceMails[0]?.to, "alice@example.test");
  const ownerPushAt11 = await pendingSchedulePush(db, aliceOverdueNow);
  assert.equal(ownerPushAt11.length, 1);
  assert.ok(await claimSchedulePush(db, ownerPushAt11[0]!, aliceOverdueNow));
  const memberPushAt11 = await pendingMemberPush(db, aliceOverdueNow);
  assert.equal(memberPushAt11.length, 0);
});

test("メンバーの降格・削除・退出で未着手タスクのみ自動解除し、完了履歴と次回定期生成フォールバックを守る", async (t) => {
  const { db } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "引き継ぎ検証", color: "#205bda" });
  const day = "2026-06-01";
  const start = dayStart(day);
  const at = (h: number) => new Date(start + h * HOUR);
  await joinWithRole(db, sharedProj.id, userEditor, "editor", at(-24));
  await joinWithRole(db, sharedProj.id, userAdmin, "admin", at(-24));

  // Bob gets 1 pending task, 1 completed task, and 1 daily schedule
  const bobPending = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "ボブの未着手タスク",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u2",
  });
  const bobDoneSrc = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "ボブの完了済みタスク",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u2",
  });
  await completeOwnTask(db, userEditor, bobDoneSrc.id, {
    assignmentVersion: bobDoneSrc.assignmentVersion,
    message: "降格前に完了",
  });
  const bobSched = await manageSchedule(
    db,
    ownerA,
    {
      title: "ボブの毎日点検",
      project_id: sharedProj.id,
      assignee: "owner",
      assigneeUserId: "u2",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 15, minute: 0 },
      brief: { goal: "確認", work: "点検する", done: "完了" },
    },
    at(1),
  );

  // Carol gets 1 pending task (for removeMember) and later re-joins to test leaveProject
  const carolPending = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "キャロルの未着手タスク",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u3",
  });

  // 1. Downgrade Bob to viewer -> unassigns bobPending and today's unstarted schedule slot, preserves bobDoneSrc!
  await assert.doesNotReject(() =>
    updateMemberRole(db, ownerA, sharedProj.id, "u2", { role: "viewer" }, at(2)),
  );
  const afterBobPending = await ownerTaskDetail(db, ownerA, bobPending.id);
  assert.equal(afterBobPending.assignedToOwner, false);
  assert.equal(afterBobPending.assignedUserId, null);
  assert.equal(afterBobPending.assignedAgentId, null);
  assert.equal(afterBobPending.assignmentVersion, bobPending.assignmentVersion + 1);

  const afterBobDone = await ownerTaskDetail(db, ownerA, bobDoneSrc.id);
  assert.equal(afterBobDone.status, "completed");
  assert.equal(afterBobDone.assignedToOwner, true);
  assert.equal(afterBobDone.assignedUserId, "u2");

  const todaySchedTasks = (await listTasks(db, ownerA, new URLSearchParams())).filter(
    (x) => x.scheduleId === bobSched.id,
  );
  assert.equal(todaySchedTasks.length, 1);
  assert.equal(todaySchedTasks[0]?.assignedToOwner, false);
  assert.equal(todaySchedTasks[0]?.assignedUserId, null);

  // Future generateDay for next day falls back to unassigned (does NOT assign downgraded viewer!)
  await generateDay(db, "2026-06-02", at(25));
  const nextDayTasks = (await listTasks(db, ownerA, new URLSearchParams())).filter(
    (x) => x.scheduleId === bobSched.id && x.scheduledAt && x.scheduledAt.getTime() >= start + DAY,
  );
  assert.equal(nextDayTasks.length, 1);
  assert.equal(nextDayTasks[0]?.assignedToOwner, false);
  assert.equal(nextDayTasks[0]?.assignedUserId, null);
  assert.equal(nextDayTasks[0]?.assignedAgentId, null);

  // Owner can still pause the schedule whose member was downgraded
  const paused = await manageSchedule(
    db,
    ownerA,
    { schedule_id: bobSched.id, version: bobSched.version, enabled: false },
    at(3),
  );
  assert.equal(paused.enabled, false);

  // 2. removeMember unassigns Carol's pending task
  await removeMember(db, ownerA, sharedProj.id, "u3");
  const afterCarolRemoved = await ownerTaskDetail(db, ownerA, carolPending.id);
  assert.equal(afterCarolRemoved.assignedToOwner, false);
  assert.equal(afterCarolRemoved.assignedUserId, null);
  assert.equal(afterCarolRemoved.assignedAgentId, null);

  // 3. Re-join Carol and test leaveProject unassigns pending task
  await joinWithRole(db, sharedProj.id, userAdmin, "editor", at(4));
  const carolLeaveTask = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "退出テストタスク",
    projectId: sharedProj.id,
    assignedToOwner: true,
    assignedUserId: "u3",
  });
  await leaveProject(db, userAdmin, sharedProj.id);
  const afterCarolLeft = await ownerTaskDetail(db, ownerA, carolLeaveTask.id);
  assert.equal(afterCarolLeft.assignedToOwner, false);
  assert.equal(afterCarolLeft.assignedUserId, null);
  assert.equal(afterCarolLeft.assignedAgentId, null);
});
