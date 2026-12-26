import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { manageSchedule, generateDay } from "../../src/server/schedules/service.ts";
import { HOUR, dayStart } from "../../src/server/schedules/clock.ts";
import { changeWork, decideWork, proposeWork } from "../../src/server/tasks/collaboration.ts";
import { readyPrerequisites } from "../../src/server/tasks/dependency-readiness.ts";
import { saveDuplicate } from "../../src/server/tasks/duplicates.ts";
import { decideFollowup, proposeFollowup } from "../../src/server/tasks/followups.ts";
import { agentInbox, getPendingActions, hasPendingReplies } from "../../src/server/tasks/inbox.ts";
import { routeIntake } from "../../src/server/tasks/intake.ts";
import {
  assignTask,
  boardSnapshot,
  completeOwnTask,
  detail,
  listTasks,
  pendingTodoBadgeCount,
  recordEvent,
  saveRequest,
  writeTask,
} from "../../src/server/tasks/service.ts";
import { listTodoNotices, markTodoNoticeRead } from "../../src/server/tasks/todo-notices.ts";
import { TaskError, taskErrorStatus } from "../../src/server/tasks/validation.ts";

function setupDb(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT);
    INSERT INTO user VALUES
      ('u1','所有者','u1@example.test'),
      ('u2','編集者','u2@example.test'),
      ('u3','閲覧者','u3@example.test');
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b1','u1',0),('b2','u2',0),('b3','u3',0);
    INSERT INTO board_plan(board_id,plan_id,tier,plan_tier,updated_at) VALUES
      ('b1','pro','premium','apex',0),('b2','pro','premium','apex',0),('b3','pro','premium','apex',0);
    INSERT INTO agent(id,board_id,name,created_at,route_intake) VALUES
      ('a1','b1','AI1',0,1),
      ('a1b','b1','AI1-B',0,0),
      ('a2','b2','AI2',0,0);
    INSERT INTO project(id,board_id,name,color,created_at) VALUES
      ('p1','b1','共有案件','#2563eb',0),
      ('p_priv','b1','非公開案件','#64748b',0);
    INSERT INTO project_member(project_id,board_id,user_id,role,invited_by,joined_at,updated_at) VALUES
      ('p1','b1','u2','editor','u1',0,0),
      ('p1','b1','u3','viewer','u1',0,0);
  `);
  return { sqlite, db: localDatabase(sqlite) };
}

test("D1 の 100 バインドパラメータ上限を共有プロジェクト 10 件・先行タスク 110 件でも超えない", async (t) => {
  const { sqlite, db } = setupDb(t);
  const ai2 = { boardId: "b2", agentId: "a2" };
  const ai1 = { boardId: "b1", agentId: "a1" };

  // u2 を 10 個の共有プロジェクトへ editor として参加させる
  for (let i = 1; i <= 10; i++) {
    const pid = `sp_${i}`;
    sqlite.prepare("INSERT INTO project(id,board_id,name,color,created_at) VALUES (?,'b1',?,'#2563eb',0)").run(pid, `共有${i}`);
    sqlite.prepare(
      "INSERT INTO project_member(project_id,board_id,user_id,role,invited_by,joined_at,updated_at) VALUES (?,'b1','u2','editor','u1',0,0)",
    ).run(pid);
  }
  const tShared = await writeTask(db, ai1, { title: "共有候補", projectId: "sp_1" });
  assert.ok(tShared.id);

  // すべての SQL 実行でバインドパラメータ数が 100 以下であることを検証
  let maxParams = 0;
  let offendingSql = "";
  const origPrepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    const target = stmt as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const method of ["all", "get", "run"] as const) {
      const orig = target[method].bind(stmt);
      target[method] = (...args: unknown[]) => {
        if (args.length > maxParams) {
          maxParams = args.length;
          offendingSql = sqlText.slice(0, 120);
        }
        return orig(...args);
      };
    }
    return stmt;
  }) as typeof sqlite.prepare;
  t.after(() => {
    sqlite.prepare = origPrepare;
  });

  await agentInbox(db, ai2);
  await getPendingActions(db, ai2, { limit: 20, offset: 0 });
  await hasPendingReplies(db, ai2);
  await listTasks(
    db,
    ai2,
    new URLSearchParams("claimable_only=true&mine_only=true&awaiting_agent_only=true"),
  );
  await listTasks(db, ai2, new URLSearchParams("assigned_only=true"));

  // 先行タスク 110 件の指定でも D1 100 パラメータ上限を超えない
  const depIds: string[] = [];
  for (let i = 0; i < 110; i++) {
    const id = `dep_${i}`;
    depIds.push(id);
    sqlite.prepare(
      "INSERT INTO task(id,board_id,title,description,created_at,created_by) VALUES (?,'b1',?,'',0,'a1')",
    ).run(id, `先行${i}`);
  }
  await writeTask(db, ai1, { title: "多数依存タスク", dependencyIds: depIds });

  assert.ok(
    maxParams <= 100,
    `D1 bind parameter limit exceeded: ${maxParams} params (max 100) in ${offendingSql}`,
  );

  // listTasks の共有クエリ直前に viewer へ降格された場合も sharedAgentProjectExistsSql が候補から除外する
  let demoted = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!demoted && /json_each/i.test(sqlText) && /project_member pm/i.test(sqlText)) {
      demoted = true;
      origPrepare("UPDATE project_member SET role = 'viewer' WHERE user_id = 'u2'").run();
    }
    return stmt;
  }) as typeof sqlite.prepare;
  const afterDemote = await listTasks(db, ai2, new URLSearchParams("claimable_only=true"));
  assert.equal(afterDemote.some((item) => item.id === tShared.id), false);
});

test("共有プロジェクトのフォローアップ承認は元タスクの project_id と承認者を原子的に引き継ぐ", async (t) => {
  const { sqlite, db } = setupDb(t);
  const ai1 = { boardId: "b1", agentId: "a1" };
  const editor = { boardId: "b2", userId: "u2" };

  const src = await writeTask(db, ai1, { title: "共有元タスク", projectId: "p1" });
  await recordEvent(db, ai1, src.id, "claim", { assignedOnly: false });
  const fp = await proposeFollowup(db, ai1, src.id, {
    title: "後続調査",
    description: "共有案件内で実施",
    reason: "切り分けのため",
  });
  const dec = await decideFollowup(db, editor, src.id, fp.id, { decision: "approve" });
  assert.ok(dec.createdTaskId);

  // 共有編集者がそのまま作成されたタスクを閲覧でき、project_id・requested_by_user_id が一致する
  const created = await detail(db, editor, dec.createdTaskId);
  assert.equal(created.projectId, "p1");
  const row = sqlite
    .prepare("SELECT project_id, requested_by_user_id FROM task WHERE id = ?")
    .get(dec.createdTaskId) as { project_id: string | null; requested_by_user_id: string | null };
  assert.equal(row.project_id, "p1");
  assert.equal(row.requested_by_user_id, "u2");
});

test("writeTask は人担当タスクへの parentId 指定・完了済み同時更新を拒否し、共有移動時に旧担当を解除する", async (t) => {
  const { db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const ai1 = { boardId: "b1", agentId: "a1" };
  const ai2 = { boardId: "b2", agentId: "a2" };

  // 1. 人担当の未着手タスクに parentId を設定できない
  const parent = await writeTask(db, ai1, { title: "親タスク" });
  const child = await writeTask(db, ai1, { title: "人担当予定タスク" });
  await assignTask(db, owner, child.id, { assignedToOwner: true, assignmentVersion: 0 });
  await assert.rejects(
    writeTask(db, ai1, { parentId: parent.id }, child.id),
    { status: 400 },
  );

  // 2. 共有タスクを AI が別プロジェクトへ移すとき、共有メンバー担当とプロキシAI担当が解除される
  const tMember = await writeTask(db, ai1, { title: "メンバー担当共有", projectId: "p1" });
  await assignTask(db, owner, tMember.id, { assignedUserId: "u2", assignmentVersion: 0 });
  const movedMember = await writeTask(db, ai1, { projectId: null }, tMember.id);
  assert.equal(movedMember.projectId, null);
  assert.equal(movedMember.assignedToOwner, false);
  assert.equal(movedMember.assignedUserId, null);

  // プロキシAI担当を付けてから非公開プロジェクトへ移動
  const tProxy = await writeTask(db, ai1, { title: "プロキシ担当共有", projectId: "p1" });
  await assignTask(db, owner, tProxy.id, { agentId: "a2", assignmentVersion: 0 });
  const movedProxy = await writeTask(db, ai1, { projectId: "p_priv" }, tProxy.id);
  assert.equal(movedProxy.projectId, "p_priv");
  assert.equal(movedProxy.assignedAgentId, null);
  // 移動後に ai1 が引き受け可能（ウェッジしていない）
  await recordEvent(db, ai1, tProxy.id, "claim", { assignedOnly: false });
  await assert.rejects(detail(db, ai2, tProxy.id), { status: 404 });
});

test("共有タスクが書き込み直前に非公開へ移動された場合、recordEvent・changeWork・decideWork・saveDuplicate は原子的に拒否する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const ai1 = { boardId: "b1", agentId: "a1" };
  const ai2 = { boardId: "b2", agentId: "a2" };
  const editor = { boardId: "b2", userId: "u2" };

  // 1. recordEvent (reply) の直前に task.project_id = NULL に移動される競合
  const tReply = await writeTask(db, ai1, { title: "返信レース", projectId: "p1" });
  let st = await recordEvent(db, ai1, tReply.id, "claim", { assignedOnly: false });
  st = await recordEvent(db, ai1, tReply.id, "questions", { version: st.version, message: "確認" });
  const qId = st.events.at(-1)!.id;

  const origPrepare = sqlite.prepare.bind(sqlite);
  let movedReply = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!movedReply && /insert into [`"]task_event[`"]/i.test(sqlText)) {
      movedReply = true;
      origPrepare("UPDATE task SET project_id = NULL WHERE id = ?").run(tReply.id);
    }
    return stmt;
  }) as typeof sqlite.prepare;
  t.after(() => {
    sqlite.prepare = origPrepare;
  });

  await assert.rejects(
    recordEvent(db, editor, tReply.id, "replies", { version: st.version, questionId: qId, message: "侵入返信" }),
    (err: unknown) => err instanceof TaskError && (err.status === 404 || err.status === 403 || err.status === 409),
  );
  assert.equal(
    (origPrepare("SELECT count(*) AS n FROM task_event WHERE task_id = ? AND kind = 'reply'").get(tReply.id) as { n: number }).n,
    0,
  );

  // 2. changeWork (pause) の直前に task.project_id = NULL に移動される競合
  sqlite.prepare = origPrepare;
  const tWork = await writeTask(db, ai1, { title: "作業操作レース", projectId: "p1" });
  const ws = await recordEvent(db, ai1, tWork.id, "claim", { assignedOnly: false });
  let movedWork = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!movedWork && /insert into [`"]work_change[`"]/i.test(sqlText)) {
      movedWork = true;
      origPrepare("UPDATE task SET project_id = NULL WHERE id = ?").run(tWork.id);
    }
    return stmt;
  }) as typeof sqlite.prepare;

  await assert.rejects(
    changeWork(db, editor, tWork.id, { kind: "pause", version: ws.version }),
    (err: unknown) => err instanceof TaskError && (err.status === 404 || err.status === 403 || err.status === 409),
  );
  assert.equal(
    (origPrepare("SELECT count(*) AS n FROM work_change WHERE task_id = ?").get(tWork.id) as { n: number }).n,
    0,
  );

  // 3. saveDuplicate の代表タスクが直前に別プロジェクトへ移動された競合
  sqlite.prepare = origPrepare;
  const tDupA = await writeTask(db, ai1, { title: "重複A", projectId: "p1" });
  const tDupB = await writeTask(db, ai1, { title: "重複B", projectId: "p1" });
  let movedTarget = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!movedTarget && /update [`"]task[`"] set [`"]duplicate_of[`"]/i.test(sqlText)) {
      movedTarget = true;
      origPrepare("UPDATE task SET project_id = NULL WHERE id = ?").run(tDupB.id);
    }
    return stmt;
  }) as typeof sqlite.prepare;

  await assert.rejects(
    saveDuplicate(db, editor, tDupA.id, { representativeId: tDupB.id, version: 0 }),
    (err: unknown) => err instanceof TaskError && (err.status === 404 || err.status === 403 || err.status === 409),
  );
  assert.equal(
    (origPrepare("SELECT duplicate_of FROM task WHERE id = ?").get(tDupA.id) as { duplicate_of: string | null }).duplicate_of,
    null,
  );

  // 4. proposeFollowup の直前にタスク完了して競合した場合は 403 ではなく 409 を返す
  sqlite.prepare = origPrepare;
  const tFp = await writeTask(db, ai1, { title: "フォローアップ競合", projectId: "p1" });
  await recordEvent(db, ai2, tFp.id, "claim", { assignedOnly: false });
  let completedBeforeFp = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!completedBeforeFp && /insert into [`"]followup_proposal[`"]/i.test(sqlText)) {
      completedBeforeFp = true;
      origPrepare("UPDATE task SET cancelled_at = 1 WHERE id = ?").run(tFp.id);
    }
    return stmt;
  }) as typeof sqlite.prepare;
  await assert.rejects(
    proposeFollowup(db, ai2, tFp.id, { title: "提案", description: "詳細", reason: "理由" }),
    { status: 409 },
  );
});

test("無効な questionId や質問以外の状態での返信は 500 ではなく 409 になり、taskErrorStatus も invalid typed reply を 409 に分類する", async (t) => {
  const { db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const ai1 = { boardId: "b1", agentId: "a1" };

  assert.equal(taskErrorStatus(new Error("invalid typed reply")), 409);

  const t1 = await writeTask(db, ai1, { title: "返信検証" });
  const claimed = await recordEvent(db, ai1, t1.id, "claim", { assignedOnly: false });
  // in_progress 中の返信は 409（500 にしない）
  await assert.rejects(
    recordEvent(db, owner, t1.id, "replies", { version: claimed.version, questionId: "bogus", message: "ok" }),
    { status: 409 },
  );
  // 存在しない questionId での返信も 409（500 にしない）
  const asked = await recordEvent(db, ai1, t1.id, "questions", { version: claimed.version, message: "質問" });
  await assert.rejects(
    recordEvent(db, owner, t1.id, "replies", { version: asked.version, questionId: "wrong-question", message: "ok" }),
    { status: 409 },
  );
});

test("pendingTodoBadgeCount は一時停止した定期予定の取り下げ済み未着手回を数えない", async (t) => {
  const { db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const day = "2026-06-01";
  const start = dayStart(day);
  const at = (h: number) => new Date(start + h * HOUR);

  const sched = await manageSchedule(
    db,
    owner,
    {
      title: "自分担当の定期確認",
      brief: { goal: "確認", work: "確認する", done: "記録する" },
      assignee: "owner",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
    },
    at(0.5),
  );
  await generateDay(db, day, at(8));
  assert.equal(await pendingTodoBadgeCount(db, owner, at(10)), 1);

  // 予定を一時停止すると一覧から取り下げられ、バッジ件数も 0 になる
  await manageSchedule(db, owner, { schedule_id: sched.id, version: sched.version, enabled: false }, at(10.5));
  assert.equal(await pendingTodoBadgeCount(db, owner, at(11)), 0);
});

test("共有タスクの runWorkflow.depends_on 非公開ID秘匿・降格 viewer AI の revisionImage 非露出・readyPrerequisites 隔離を検証する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const ai1 = { boardId: "b1", agentId: "a1" };
  const ai2 = { boardId: "b2", agentId: "a2" };
  const viewer = { boardId: "b3", userId: "u3" };

  // 1. runWorkflow.depends_on に非公開タスクIDが含まれる場合でも共有メンバーへ露出しない
  const privTask = await writeTask(db, ai1, { title: "非公開先行", projectId: "p_priv" });
  const day = "2026-06-02";
  const start = dayStart(day);
  await manageSchedule(
    db,
    owner,
    {
      title: "共有定期",
      project_id: "p1",
      agentId: "a1",
      brief: { goal: "目的", work: "作業", done: "完了" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: { overlap: "parallel", depends_on: [privTask.id], steps: ["工程1"] },
    },
    new Date(start + 1 * HOUR),
  );
  await generateDay(db, day, new Date(start + 8 * HOUR));
  const viewerSnap = await boardSnapshot(db, viewer, new Date(start + 10 * HOUR));
  const sharedRun = viewerSnap.tasks.find((item) => item.title === "共有定期");
  assert.ok(sharedRun);
  assert.equal(sharedRun.hasPrivateBlocker, true);
  assert.deepEqual(sharedRun.dependencyIds, []);
  assert.deepEqual(sharedRun.runWorkflow?.depends_on ?? [], []);

  // 2. readyPrerequisites は hasPrivateBlocker を除外し、別ボードのエージェントを自ボードタスクへ流用しない
  const ownBlockedA = await saveRequest(db, viewer, { title: "u3先行", description: "詳細", requestId: randomUUID() });
  await saveRequest(db, viewer, { title: "u3後続", description: "詳細", dependencyIds: [ownBlockedA.id], requestId: randomUUID() });
  const viewerSnap2 = await boardSnapshot(db, viewer, new Date(start + 10 * HOUR));
  // u3 自身のボード b3 には有効エージェントが 0 体なので u3先行 は readyPrerequisites に含まれない
  assert.equal(viewerSnap2.readyPrerequisites.some((r) => r.id === ownBlockedA.id), false);
  // 直接 readyPrerequisites に hasPrivateBlocker: true を渡しても除外される
  const ready = readyPrerequisites(
    [
      { id: "x1", status: "pending", blockedBy: [], hasPrivateBlocker: true, scheduledAt: null, intake: false, assignedAgentId: null },
      { id: "x2", status: "pending", blockedBy: ["x1"], scheduledAt: null, intake: false, assignedAgentId: null },
    ],
    [{ id: "a1", name: "AI1" }],
    new Date(),
  );
  assert.deepEqual(ready, []);

  // 3. 降格された viewer AI の get_task (detail) には revisionImage メタデータを露出しない
  const tRev = await writeTask(db, ai1, { title: "赤入れ隔離", projectId: "p1" });
  let rState = await recordEvent(db, ai2, tRev.id, "claim", { assignedOnly: false });
  rState = await recordEvent(db, ai2, tRev.id, "questions", {
    version: rState.version,
    message: "確認",
    questionType: "review",
    reviewRequired: true,
  });
  const qEvId = rState.events.at(-1)!.id;
  const attId = randomUUID();
  sqlite.prepare("INSERT INTO attachment_cleanup(object_key,staged,due_at) VALUES ('attachments/x',1,0)").run();
  sqlite.prepare(
    "INSERT INTO task_attachment(id,board_id,task_id,shared,submitted_by,submitted_at,name,media,size,object_key,sha256) VALUES (?,'b1',?,1,?,1,'secret.png','image/png',10,'attachments/x',?)",
  ).run(attId, tRev.id, rState.agentId, "a".repeat(64));
  rState = await recordEvent(db, owner, tRev.id, "replies", {
    version: rState.version,
    questionId: qEvId,
    message: "直して",
    reviewDecision: "request_changes",
  });
  const replyEvId = rState.events.at(-1)!.id;
  sqlite.prepare(
    "INSERT INTO revision_image(reply_id,attachment_id,marks) VALUES (?,?,?)",
  ).run(replyEvId, attId, JSON.stringify({ width: 100, height: 100, circles: [{ x: 50, y: 50, radius: 10 }] }));

  // editor の間は見える
  const beforeDowngrade = await detail(db, ai2, tRev.id);
  assert.ok(beforeDowngrade.events.some((e) => "revisionImage" in e && e.revisionImage));
  // viewer に降格すると見えなくなる
  sqlite.prepare("UPDATE project_member SET role = 'viewer' WHERE project_id = 'p1' AND user_id = 'u2'").run();
  const afterDowngrade = await detail(db, ai2, tRev.id);
  assert.equal(afterDowngrade.events.some((e) => "revisionImage" in e && e.revisionImage), false);
});

test("共有メンバーの停滞既読は handoff/decideWork でリセットされ、利用停止中プロキシは無効扱いになり、routeIntake は所有者完了を根拠に受理する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const editor = { boardId: "b2", userId: "u2" };
  const ai1 = { boardId: "b1", agentId: "a1" };

  // 1. 停滞既読リセット（owner changeWork handoff + shared editor changeWork pause + decideWork）
  const tStall = await writeTask(db, ai1, { title: "共有停滞タスク", projectId: "p1" });
  const c1 = await recordEvent(db, ai1, tStall.id, "claim", { assignedOnly: false });
  const stall1 = new Date(Date.now() + 2 * HOUR);
  const notices1 = await listTodoNotices(db, editor, stall1);
  const stalledNotice = notices1.find((n) => n.kind === "stalled" && n.taskId === tStall.id);
  assert.ok(stalledNotice);
  await markTodoNoticeRead(db, editor, { taskId: tStall.id, eventId: stalledNotice.eventId, kind: "stalled" }, stall1);
  assert.equal((await listTodoNotices(db, editor, stall1)).some((n) => n.taskId === tStall.id && n.kind === "stalled"), false);

  await changeWork(db, owner, tStall.id, { kind: "handoff", version: c1.version, targetId: "a1b", note: "引き継ぎ" });
  const stall2 = new Date(Date.now() + 2 * HOUR);
  assert.equal(
    (await listTodoNotices(db, editor, stall2)).some((n) => n.taskId === tStall.id && n.kind === "stalled"),
    true,
  );
  // 共有編集者による changeWork（pause）でも停滞既読がリセットされる
  const ai1b = { boardId: "b1", agentId: "a1b" };
  let c2 = await detail(db, owner, tStall.id);
  await markTodoNoticeRead(db, editor, { taskId: tStall.id, eventId: stalledNotice.eventId, kind: "stalled" }, stall2);
  assert.equal((await listTodoNotices(db, editor, stall2)).some((n) => n.taskId === tStall.id && n.kind === "stalled"), false);
  await changeWork(db, editor, tStall.id, { kind: "pause", version: c2.version });
  assert.equal(
    (sqlite.prepare("SELECT count(*) AS n FROM user_todo_notice_read WHERE task_id = ? AND kind = 'stalled'").get(tStall.id) as { n: number }).n,
    0,
  );
  c2 = await detail(db, owner, tStall.id);
  await changeWork(db, editor, tStall.id, { kind: "restart", version: c2.version });
  // decideWork でも停滞既読がリセットされる
  c2 = await detail(db, owner, tStall.id);
  await markTodoNoticeRead(db, editor, { taskId: tStall.id, eventId: stalledNotice.eventId, kind: "stalled" }, stall2);
  assert.equal((await listTodoNotices(db, editor, stall2)).some((n) => n.taskId === tStall.id && n.kind === "stalled"), false);
  const wp = await proposeWork(db, ai1b, tStall.id, { version: c2.version, reason: "再割当案", targetId: "a1" });
  await decideWork(db, owner, tStall.id, wp.id, { version: c2.version, decision: "reject" });
  const stall3 = new Date(Date.now() + 2 * HOUR);
  assert.equal(
    (await listTodoNotices(db, editor, stall3)).some((n) => n.taskId === tStall.id && n.kind === "stalled"),
    true,
  );

  // 2. 利用停止中メンバーのプロキシは boardSnapshot.sharedAgents で disabled: true になる
  const tProxy = await writeTask(db, ai1, { title: "停止プロキシ確認", projectId: "p1" });
  await assignTask(db, owner, tProxy.id, { agentId: "a2", assignmentVersion: 0 });
  sqlite.prepare("INSERT INTO user_restriction(user_id,kind,since) VALUES ('u2','suspended',1)").run();
  const snapRestricted = await boardSnapshot(db, owner, new Date());
  const suspendedProxy = snapRestricted.sharedAgents.find((a) => a.proxyUserId === "u2");
  assert.ok(suspendedProxy);
  assert.equal(suspendedProxy.disabled, true);
  sqlite.prepare("DELETE FROM user_restriction WHERE user_id = 'u2'").run();

  // 3. routeIntake は所有者完了済みタスクを projectEvidenceTaskId として受理し、requestVersion 上限境界を 400 にする
  const evTask = await saveRequest(db, owner, { title: "所有者完了根拠", description: "詳細", projectId: "p1", requestId: randomUUID() });
  await assignTask(db, owner, evTask.id, { assignedToOwner: true, assignmentVersion: 0 });
  await completeOwnTask(db, owner, evTask.id, { assignmentVersion: 1 });
  const quick = await saveRequest(db, owner, { quickText: "ざっくり依頼の本文", requestId: randomUUID() });
  await assert.rejects(
    routeIntake(db, ai1, quick.id, {
      projectId: "p1",
      projectEvidenceTaskId: evTask.id,
      projectConfidence: "high",
      reason: "境界テスト",
      assignmentVersion: 0,
      requestVersion: 8640000000000000,
    }),
    { status: 400 },
  );
  let routed: Awaited<ReturnType<typeof routeIntake>> | undefined;
  await assert.doesNotReject(async () => {
    routed = await routeIntake(db, ai1, quick.id, {
      projectId: "p1",
      projectEvidenceTaskId: evTask.id,
      projectConfidence: "high",
      reason: "過去の所有者完了タスクと一致",
      assignmentVersion: 0,
      requestVersion: quick.requestUpdatedAt!.getTime(),
    });
  });
  assert.equal(routed?.projectId, "p1");
});
