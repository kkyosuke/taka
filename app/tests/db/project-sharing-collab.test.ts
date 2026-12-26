import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import {
  deleteAttachment,
  listAttachments,
  saveAttachment,
  shareAttachment,
  submitArtifact,
} from "../../src/server/attachments/service.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { listSchedules, manageSchedule, previewSchedule } from "../../src/server/schedules/service.ts";
import { changeWork, decideWork, proposeWork } from "../../src/server/tasks/collaboration.ts";
import { saveDuplicate } from "../../src/server/tasks/duplicates.ts";
import { decideFollowup, proposeFollowup } from "../../src/server/tasks/followups.ts";
import { manage } from "../../src/server/tasks/identity.ts";
import {
  acknowledgeInstructionProposal,
  decideInstructionProposal,
  getInstructionProposalDetail,
} from "../../src/server/tasks/instruction-learning.ts";
import {
  getInstructions,
  updateInstructions,
  updateInstructionsBatch,
} from "../../src/server/tasks/instructions.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  assignTask,
  boardSnapshot,
  controlTask,
  ownerTaskDetail,
  pendingTodoBadgeCount,
  recordEvent,
  saveRequest,
  snoozeQuestion,
  writeTask,
} from "../../src/server/tasks/service.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";
import { listTodoNotices, markTodoNoticeRead } from "../../src/server/tasks/todo-notices.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";

const ownerA = { boardId: "b1", userId: "u1" };
const userEditor = { boardId: "b2", userId: "u2" };
const userAdmin = { boardId: "b3", userId: "u3" };
const userViewer = { boardId: "b4", userId: "u4" };
const userOutsider = { boardId: "b5", userId: "u5" };
const aiA1 = { boardId: "b1", agentId: "a1" };
const aiA2 = { boardId: "b1", agentId: "a2" };
const ORIGIN = "https://taka.example.test";

// Minimal valid 1x1 PNG (67 bytes) for attachment & revision image tests.
const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function memoryBucket() {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    async put(key: string, value: ArrayBuffer | ArrayBufferView | string) {
      const bytes =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      store.set(key, new Uint8Array(bytes));
    },
    async get(key: string) {
      const bytes = store.get(key);
      if (!bytes) return null;
      return {
        async arrayBuffer() {
          return bytes.slice().buffer;
        },
      };
    },
    async delete(key: string | string[]) {
      for (const k of Array.isArray(key) ? key : [key]) store.delete(k);
    },
  };
}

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
      createdAt TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
    );
    INSERT INTO user(id,name,email,emailVerified) VALUES
      ('u1','アリス','alice@example.test',1),
      ('u2','ボブ','bob@example.test',1),
      ('u3','キャロル','carol@example.test',1),
      ('u4','デイブ','dave@example.test',1),
      ('u5','イブ','eve@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES('b1','u1',0),('b2','u2',0),('b3','u3',0),('b4','u4',0),('b5','u5',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES
      ('a1','b1','AI-A1',0),
      ('a2','b1','AI-A2',0),
      ('a_b','b2','AI-B',0),
      ('a_d','b4','AI-D',0),
      ('a_e','b5','AI-E',0);
  `);
  const db = localDatabase(sqlite);
  return { sqlite, db };
}

async function joinWithRole(
  db: ReturnType<typeof localDatabase>,
  projectId: string,
  actor: { boardId: string; userId: string },
  email: string,
  role: "admin" | "editor" | "viewer",
) {
  const link = await createInviteLink(db, ownerA, projectId, { role }, { origin: ORIGIN });
  const token = link.url.split("/invite/")[1]!;
  await acceptInviteToken(db, actor, { token }, { email, emailVerified: true });
}

test("Step 2: 共有編集者のタスク作成・編集・担当・Todo 返信(承認/修正依頼)・AI 再開・中止/再実行", async (t) => {
  const { db, sqlite } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "共同開発", color: "#205bda" });
  const privateProj = await saveProject(db, ownerA, { name: "非公開案件", color: "#991b1b" });
  await joinWithRole(db, sharedProj.id, userEditor, "bob@example.test", "editor");
  await joinWithRole(db, sharedProj.id, userViewer, "dave@example.test", "viewer");

  const privateTask = await writeTask(db, aiA1, { title: "非公開タスク", projectId: privateProj.id });
  const sharedPre = await writeTask(db, aiA1, { title: "共有先行タスク", projectId: sharedProj.id });

  // Editor cannot create with assignedToOwner: true, viewer/outsider agent, or private dependencies
  await assert.rejects(
    () =>
      saveRequest(db, userEditor, {
        title: "人担当拒否",
        projectId: sharedProj.id,
        assignedToOwner: true,
        requestId: randomUUID(),
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      saveRequest(db, userEditor, {
        title: "閲覧者AI拒否",
        projectId: sharedProj.id,
        assignedAgentId: "a_d",
        requestId: randomUUID(),
      }),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  await assert.rejects(
    () =>
      saveRequest(db, userEditor, {
        title: "部外者AI拒否",
        projectId: sharedProj.id,
        assignedAgentId: "a_e",
        requestId: randomUUID(),
      }),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  await assert.rejects(
    () =>
      saveRequest(db, userEditor, {
        title: "非公開依存拒否",
        projectId: sharedProj.id,
        dependencyIds: [privateTask.id],
        requestId: randomUUID(),
      }),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  await assert.rejects(
    () =>
      saveRequest(db, userEditor, {
        title: "非公開親拒否",
        projectId: sharedProj.id,
        parentId: privateTask.id,
        requestId: randomUUID(),
      }),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );

  // Editor creates task on shared project targeting owner's active AI
  const created = await saveRequest(db, userEditor, {
    title: "編集者が作成した依頼",
    description: "共有プロジェクトの作業内容",
    projectId: sharedProj.id,
    assignedAgentId: "a1",
    dependencyIds: [sharedPre.id],
    requestId: randomUUID(),
  });
  assert.equal(created.projectId, sharedProj.id);
  assert.equal(created.assignedAgentId, "a1");
  assert.equal(created.canEdit, true);
  assert.equal(created.canReply, true);
  const storedTask = sqlite
    .prepare("SELECT board_id, requested_by_user_id FROM task WHERE id = ?")
    .get(created.id) as { board_id: string; requested_by_user_id: string };
  assert.equal(storedTask.board_id, "b1");
  assert.equal(storedTask.requested_by_user_id, "u2");

  // Editor can edit task before claim, but cannot move it out of shared project
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          title: "移動試行",
          projectId: null,
          requestVersion: created.requestUpdatedAt!.getTime(),
        },
        created.id,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  const edited = await saveRequest(
    db,
    userEditor,
    {
      title: "編集者が更新した依頼",
      dependencyIds: [],
      requestVersion: created.requestUpdatedAt!.getTime(),
    },
    created.id,
  );
  assert.equal(edited.title, "編集者が更新した依頼");

  // Editor reassigns task to owner's second AI, rejects own-board AI and assignedToOwner
  await assert.rejects(
    () =>
      assignTask(db, userEditor, created.id, {
        assignedToOwner: true,
        assignmentVersion: edited.assignmentVersion,
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      assignTask(db, userEditor, created.id, {
        agentId: "a_d",
        assignmentVersion: edited.assignmentVersion,
      }),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  const reassigned = await assignTask(db, userEditor, created.id, {
    agentId: "a2",
    assignmentVersion: edited.assignmentVersion,
  });
  assert.equal(reassigned.assignedAgentId, "a2");

  // AI claims, asks a review_required question; editor approves -> AI resumes and completes
  const claimed = await recordEvent(db, aiA2, created.id, "claim", { version: 0 });
  const asked = await recordEvent(db, aiA2, created.id, "questions", {
    version: claimed.version,
    message: "成果物を確認してください。",
    reviewRequired: true,
    questionType: "review",
  });
  const snapEditor = await boardSnapshot(db, userEditor);
  const taskInSnap = snapEditor.tasks.find((item) => item.id === created.id)!;
  assert.equal(taskInSnap.canReply, true);
  assert.equal(taskInSnap.canEdit, true);
  assert.ok(snapEditor.sharedAgents.some((a) => a.id === "a1" && a.boardId === "b1"));

  const replied = await recordEvent(db, userEditor, created.id, "replies", {
    version: asked.version,
    questionId: asked.latestEventId,
    reviewDecision: "approve",
    message: "確認しました、問題ありません。",
  });
  const replyEvent = sqlite
    .prepare("SELECT user_id, acted_by_user_id FROM task_event WHERE task_id = ? AND kind = 'reply'")
    .get(created.id) as { user_id: string; acted_by_user_id: string };
  assert.equal(replyEvent.user_id, "u1");
  assert.equal(replyEvent.acted_by_user_id, "u2");

  // Both owner and shared editor see actedByName ("ボブ") on reply event and snapshot replies
  const detailOwner = await ownerTaskDetail(db, ownerA, created.id);
  const replyForOwner = detailOwner.events.find((e) => e.kind === "reply") as { actedByName?: string };
  assert.equal(replyForOwner.actedByName, "ボブ");
  const snapOwner = await boardSnapshot(db, ownerA);
  assert.equal(
    snapOwner.replies.find((r) => r.taskId === created.id)?.actedByName,
    "ボブ",
  );

  // AI can complete using the shared editor's approval (completion_review trigger passes)
  const completed = await recordEvent(db, aiA2, created.id, "complete", {
    version: replied.version,
    message: "完了しました",
  });
  assert.equal(completed.status, "completed");

  // Editor retries completed task -> stays on owner board in same shared project
  const retried = await controlTask(db, userEditor, created.id, "retry", {
    version: completed.version,
  });
  assert.equal(retried.projectId, sharedProj.id);
  assert.equal(retried.retryOf, created.id);
  const cancelled = await controlTask(db, userEditor, retried.id, "cancel", {
    version: retried.version,
  });
  assert.equal(cancelled.status, "cancelled");
});

test("Step 2: 作業操作・提案承認・フォローアップ・重複まとめ・添付/画像書き込み・定期予定", async (t) => {
  const { db, sqlite } = fixture(t);
  const bucket = memoryBucket();
  const sharedProj = await saveProject(db, ownerA, { name: "運用チーム", color: "#0f766e" });
  const privateProj = await saveProject(db, ownerA, { name: "個人用", color: "#334155" });
  await joinWithRole(db, sharedProj.id, userEditor, "bob@example.test", "editor");
  await joinWithRole(db, sharedProj.id, userViewer, "dave@example.test", "viewer");

  const t1 = await writeTask(db, aiA1, { title: "運用タスク1", projectId: sharedProj.id });
  const t2 = await writeTask(db, aiA1, { title: "運用タスク2", projectId: sharedProj.id });
  const tPriv = await writeTask(db, aiA1, { title: "個人タスク", projectId: privateProj.id });

  // Work controls: pause -> restart -> handoff to a2
  const claimed = await recordEvent(db, aiA1, t1.id, "claim", { version: 0, assignedOnly: false });
  const editorDetail = await ownerTaskDetail(db, userEditor, t1.id);
  assert.deepEqual(
    editorDetail.handoffCandidates.map((c) => c.id),
    ["a2", `proxy:${sharedProj.id}:a_b`],
  );
  const viewerDetail = await ownerTaskDetail(db, userViewer, t1.id);
  assert.deepEqual(viewerDetail.handoffCandidates, []);

  const paused = await changeWork(db, userEditor, t1.id, { kind: "pause", version: claimed.version });
  const restarted = await changeWork(db, userEditor, t1.id, { kind: "restart", version: paused.version });
  const handed = await changeWork(db, userEditor, t1.id, {
    kind: "handoff",
    version: restarted.version,
    targetId: "a2",
    note: "AI-A2へ引き継ぎ",
  });
  assert.equal(handed.kind, "handoff");
  const workRow = sqlite
    .prepare("SELECT owner_id, acted_by_user_id FROM work_change WHERE task_id = ? AND kind = 'handoff'")
    .get(t1.id) as { owner_id: string; acted_by_user_id: string };
  assert.equal(workRow.owner_id, "u1");
  assert.equal(workRow.acted_by_user_id, "u2");

  // Work proposal decision by editor
  const prop = await proposeWork(db, aiA2, t1.id, {
    version: handed.version,
    reason: "再引き継ぎ提案",
    targetId: "a1",
  });
  const decidedWork = await decideWork(db, userEditor, t1.id, prop.id, {
    version: handed.version,
    decision: "reject",
  });
  assert.equal(decidedWork.decision, "reject");
  const wpRow = sqlite
    .prepare("SELECT decided_by, decided_by_user_id FROM work_proposal WHERE id = ?")
    .get(prop.id) as { decided_by: string; decided_by_user_id: string };
  assert.equal(wpRow.decided_by, "u1");
  assert.equal(wpRow.decided_by_user_id, "u2");

  // Followup proposal approval by editor
  const fp = await proposeFollowup(db, aiA2, t1.id, {
    title: "後続調査",
    description: "追加のログ調査",
    reason: "関連エラー発見",
  });
  const editorDetailFp = await ownerTaskDetail(db, userEditor, t1.id);
  assert.equal(editorDetailFp.followupProposals[0]!.canApprove, true);
  const viewerDetailFp = await ownerTaskDetail(db, userViewer, t1.id);
  assert.equal(viewerDetailFp.followupProposals[0]!.canApprove, false);

  const decidedFp = await decideFollowup(db, userEditor, t1.id, fp.id, { decision: "approve" });
  assert.equal(decidedFp.decision, "approve");
  assert.ok(decidedFp.createdTaskId);
  const fpRow = sqlite
    .prepare("SELECT decided_by, decided_by_user_id FROM followup_proposal WHERE id = ?")
    .get(fp.id) as { decided_by: string; decided_by_user_id: string };
  assert.equal(fpRow.decided_by, "u1");
  assert.equal(fpRow.decided_by_user_id, "u2");

  // Duplicates: same project allowed, private task rejected with 404
  await assert.rejects(
    () => saveDuplicate(db, userEditor, t2.id, { representativeId: tPriv.id, version: 0 }),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  const dup = await saveDuplicate(db, userEditor, t2.id, { representativeId: t1.id, version: 0 });
  assert.equal(dup.representativeId, t1.id);

  // Attachments: upload, share toggle, revision image annotation reply, delete
  const uploadReq = new Request("https://taka.example.test/upload", {
    method: "POST",
    headers: {
      "content-type": "image/png",
      "x-attachment-name": encodeURIComponent("screen.png"),
      "x-attachment-share": "assigned",
    },
    body: SAMPLE_PNG,
  });
  const uploaded = await saveAttachment(db, userEditor, t1.id, uploadReq, bucket);
  assert.equal(uploaded.name, "screen.png");
  const toggled = await shareAttachment(db, userEditor, t1.id, uploaded.id, false);
  assert.equal(toggled.shared, false);
  await deleteAttachment(db, userEditor, t1.id, uploaded.id, bucket);
  assert.equal((await listAttachments(db, userEditor, t1.id, null)).attachments.length, 0);

  // Artifact submitted by AI -> editor annotates via revisionImage in request_changes reply
  const artifact = await submitArtifact(
    db,
    aiA2,
    t1.id,
    handed.version,
    "result.png",
    SAMPLE_PNG.toString("base64"),
    bucket,
  );
  const asked = await recordEvent(db, aiA2, t1.id, "questions", {
    version: handed.version,
    message: "画面をご確認ください",
    reviewRequired: true,
    questionType: "review",
  });
  const revised = await recordEvent(
    db,
    userEditor,
    t1.id,
    "replies",
    {
      version: asked.version,
      questionId: asked.latestEventId,
      reviewDecision: "request_changes",
      message: "ここを直してください",
      revisionImage: {
        attachmentId: artifact.id,
        marks: { width: 1, height: 1, circles: [{ x: 0, y: 0, radius: 1 }] },
      },
    },
    bucket,
  );
  assert.equal(revised.latestKind, "reply");

  // Schedules: editor creates, previews, edits, stops; viewer sees canEdit: false
  const now = new Date("2026-06-01T00:00:00.000Z");
  await assert.rejects(
    () =>
      manageSchedule(
        db,
        userEditor,
        {
          title: "自分担当不可",
          project_id: sharedProj.id,
          assignee: "owner",
          rule: { frequency: "daily", hour: 9, minute: 0 },
          time_zone: "Asia/Tokyo",
          brief: { goal: "g", work: "w", done: "d" },
        },
        now,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      manageSchedule(
        db,
        userEditor,
        {
          title: "非公開前提不可",
          project_id: sharedProj.id,
          agentId: "a1",
          rule: { frequency: "daily", hour: 9, minute: 0 },
          time_zone: "Asia/Tokyo",
          brief: { goal: "g", work: "w", done: "d" },
          workflow: { overlap: "parallel", depends_on: [tPriv.id], steps: [] },
        },
        now,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  const sched = await manageSchedule(
    db,
    userEditor,
    {
      title: "共有の朝会サマリー",
      project_id: sharedProj.id,
      agentId: "a1",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      time_zone: "Asia/Tokyo",
      brief: { goal: "日次共有", work: "進捗をまとめる", done: "一覧を出力" },
      workflow: { overlap: "parallel", depends_on: [t2.id], steps: [] },
    },
    now,
  );
  assert.equal(sched.projectId, sharedProj.id);

  const preview = await previewSchedule(
    db,
    userEditor,
    {
      schedule_id: sched.id,
      version: sched.version,
      rule: { frequency: "daily", hour: 10, minute: 0 },
      time_zone: "Asia/Tokyo",
    },
    new Date(now.getTime() + 60_000),
  );
  assert.ok(preview.nextRunAt);

  // Editor cannot switch shared schedule to owner assignee on edit
  await assert.rejects(
    () =>
      manageSchedule(
        db,
        userEditor,
        {
          schedule_id: sched.id,
          version: sched.version,
          assignee: "owner",
        },
        new Date(now.getTime() + 60_000),
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Editor cannot move schedule out of shared project (rejected with 403 before agent resolution)
  await assert.rejects(
    () =>
      manageSchedule(
        db,
        userEditor,
        {
          schedule_id: sched.id,
          version: sched.version,
          project_id: null,
          agentId: "missing-agent",
        },
        new Date(now.getTime() + 60_000),
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  const stopped = await manageSchedule(
    db,
    userEditor,
    { schedule_id: sched.id, version: sched.version, enabled: false },
    new Date(now.getTime() + 60_000),
  );
  assert.equal(stopped.enabled, false);

  const editorSchedules = await listSchedules(db, userEditor, undefined, new Date(now.getTime() + 120_000));
  assert.equal(editorSchedules[0]!.canEdit, true);
  const viewerSchedules = await listSchedules(db, userViewer, undefined, new Date(now.getTime() + 120_000));
  assert.equal(viewerSchedules[0]!.canEdit, false);
});

test("Step 2: メンバー独立スヌーズ・共有 Todo 通知既読・管理者のプロジェクト/AI指示/自動学習承認", async (t) => {
  const { db, sqlite } = fixture(t);
  sqlite.exec("INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, updated_at) VALUES ('b1', 'pro', 'pro', 'pro', 1000)");
  const sharedProj = await saveProject(db, ownerA, { name: "管理プロジェクト", color: "#205bda" });
  await joinWithRole(db, sharedProj.id, userEditor, "bob@example.test", "editor");
  await joinWithRole(db, sharedProj.id, userAdmin, "carol@example.test", "admin");
  await joinWithRole(db, sharedProj.id, userViewer, "dave@example.test", "viewer");

  // 1. Per-member snooze isolation
  const taskQ = await writeTask(db, aiA1, { title: "確認タスク", projectId: sharedProj.id });
  const claimed = await recordEvent(db, aiA1, taskQ.id, "claim", { version: 0, assignedOnly: false });
  const asked = await recordEvent(db, aiA1, taskQ.id, "questions", {
    version: claimed.version,
    message: "方針を選んでください",
  });
  const futureUntil = Date.now() + 60 * 60_000;
  const nowCheck = new Date();
  // Before snooze: owner/editor/admin see badge=1, viewer sees badge=0
  assert.equal(await pendingTodoBadgeCount(db, ownerA, nowCheck), 1);
  assert.equal(await pendingTodoBadgeCount(db, userEditor, nowCheck), 1);
  assert.equal(await pendingTodoBadgeCount(db, userAdmin, nowCheck), 1);
  assert.equal(await pendingTodoBadgeCount(db, userViewer, nowCheck), 0);

  await snoozeQuestion(db, userEditor, { questionId: asked.latestEventId, until: futureUntil });

  const snapEditor = await boardSnapshot(db, userEditor);
  const snapAdmin = await boardSnapshot(db, userAdmin);
  const snapOwner = await boardSnapshot(db, ownerA);
  assert.equal(snapEditor.snoozed.some((s) => s.questionId === asked.latestEventId), true);
  assert.equal(snapAdmin.snoozed.some((s) => s.questionId === asked.latestEventId), false);
  assert.equal(snapOwner.snoozed.some((s) => s.questionId === asked.latestEventId), false);
  // After editor snoozes: editor badge=0, admin/owner badge=1
  assert.equal(await pendingTodoBadgeCount(db, userEditor, nowCheck), 0);
  assert.equal(await pendingTodoBadgeCount(db, userAdmin, nowCheck), 1);
  assert.equal(await pendingTodoBadgeCount(db, ownerA, nowCheck), 1);

  await snoozeQuestion(db, userEditor, { questionId: asked.latestEventId, until: null });
  const snapEditorCleared = await boardSnapshot(db, userEditor);
  assert.equal(snapEditorCleared.snoozed.some((s) => s.questionId === asked.latestEventId), false);
  assert.equal(await pendingTodoBadgeCount(db, userEditor, nowCheck), 1);

  // 2. Per-member Todo notice read isolation (stalled shared task)
  const taskStall = await writeTask(db, aiA1, { title: "停滞タスク", projectId: sharedProj.id });
  const stallClaim = await recordEvent(db, aiA1, taskStall.id, "claim", { version: 0, assignedOnly: false });
  const stallNow = new Date(Date.now() + 2 * 60 * 60_000);
  // Simulate a viewer who previously had show_in_todo=1 before downgrade: role check must still hide notices & badge
  sqlite
    .prepare(
      `INSERT INTO project_member_preference (project_id, user_id, board_id, show_in_todo, email_enabled, push_enabled, updated_at)
       VALUES (?, ?, 'b1', 1, 1, 1, ?)
       ON CONFLICT(project_id, user_id) DO UPDATE SET show_in_todo = 1`,
    )
    .run(sharedProj.id, "u4", Date.now());
  assert.equal(await pendingTodoBadgeCount(db, userViewer, nowCheck), 0);
  const snapViewer = await boardSnapshot(db, userViewer);
  const viewerProj = snapViewer.projects.find((p) => p.id === sharedProj.id) as
    | { preferences?: { showInTodo: boolean } }
    | undefined;
  assert.equal(viewerProj?.preferences?.showInTodo, false);
  // Editor with show_in_todo=0 must be excluded from both shared Todo notices and badge count
  sqlite
    .prepare(
      `INSERT INTO project_member_preference (project_id, user_id, board_id, show_in_todo, email_enabled, push_enabled, updated_at)
       VALUES (?, ?, 'b1', 0, 1, 1, ?)
       ON CONFLICT(project_id, user_id) DO UPDATE SET show_in_todo = 0`,
    )
    .run(sharedProj.id, "u2", Date.now());
  assert.equal(await pendingTodoBadgeCount(db, userEditor, nowCheck), 0);
  assert.equal(
    (await listTodoNotices(db, userEditor, stallNow)).some((n) => n.taskId === taskStall.id),
    false,
  );
  sqlite
    .prepare("UPDATE project_member_preference SET show_in_todo = 1 WHERE project_id = ? AND user_id = ?")
    .run(sharedProj.id, "u2");
  const editorNotices = await listTodoNotices(db, userEditor, stallNow);
  const adminNotices = await listTodoNotices(db, userAdmin, stallNow);
  const ownerNotices = await listTodoNotices(db, ownerA, stallNow);
  const viewerNotices = await listTodoNotices(db, userViewer, stallNow);
  const stalledNotice = editorNotices.find((n) => n.kind === "stalled" && n.taskId === taskStall.id);
  assert.ok(stalledNotice);
  assert.ok(adminNotices.some((n) => n.kind === "stalled" && n.taskId === taskStall.id));
  assert.ok(ownerNotices.some((n) => n.kind === "stalled" && n.taskId === taskStall.id));
  assert.equal(viewerNotices.some((n) => n.taskId === taskStall.id), false);

  // Editor marks read -> only hidden for editor, still visible for admin & owner
  await markTodoNoticeRead(
    db,
    userEditor,
    { kind: "stalled", taskId: taskStall.id, eventId: stalledNotice.eventId },
    stallNow,
  );
  assert.equal(
    (await listTodoNotices(db, userEditor, stallNow)).some((n) => n.taskId === taskStall.id),
    false,
  );
  assert.equal(
    (await listTodoNotices(db, userAdmin, stallNow)).some((n) => n.taskId === taskStall.id),
    true,
  );
  assert.equal(
    (await listTodoNotices(db, ownerA, stallNow)).some((n) => n.taskId === taskStall.id),
    true,
  );
  // Undo read
  await markTodoNoticeRead(
    db,
    userEditor,
    { kind: "stalled", taskId: taskStall.id, eventId: stalledNotice.eventId, read: false },
    stallNow,
  );
  assert.equal(
    (await listTodoNotices(db, userEditor, stallNow)).some((n) => n.taskId === taskStall.id),
    true,
  );
  void stallClaim;

  // 3. Admin project settings & AI instructions (editor/viewer forbidden; delete remains owner-only)
  const renamed = await saveProject(
    db,
    userAdmin,
    {
      name: "管理者が更新",
      color: "#0f766e",
      defaults: { agentId: "a2", icon: null, instructions: "管理者初期ルール" },
      instructionsVersion: 0,
    },
    sharedProj.id,
  );
  assert.equal(renamed.name, "管理者が更新");
  await assert.rejects(
    () => saveProject(db, userEditor, { name: "編集者変更不可" }, sharedProj.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  // Non-owner cannot archive/delete shared project
  await assert.rejects(
    () => manage(db, userAdmin, ["projects", sharedProj.id], "DELETE", {}),
    (err: unknown) => err instanceof TaskError && (err.status === 403 || err.status === 404),
  );

  // Instructions: can_update is true for admin, false for editor & viewer
  const adminRule = await getInstructions(db, userAdmin, { project_id: sharedProj.id, hook: "on_claim" });
  const editorRule = await getInstructions(db, userEditor, { project_id: sharedProj.id, hook: "on_claim" });
  const viewerRule = await getInstructions(db, userViewer, { project_id: sharedProj.id, hook: "on_claim" });
  assert.equal(adminRule.can_update, true);
  assert.equal(editorRule.can_update, false);
  assert.equal(viewerRule.can_update, false);

  const updatedRule = await updateInstructions(db, userAdmin, {
    project_id: sharedProj.id,
    hook: "on_claim",
    version: adminRule.version,
    instructions: "管理者更新ルールv2",
  });
  assert.equal(updatedRule.changed, true);

  const batchedRule = await updateInstructionsBatch(db, userAdmin, {
    project_id: sharedProj.id,
    version: updatedRule.version,
    changes: [
      { hook: "on_claim", instructions: "管理者一括ルールv3" },
      { hook: "before_review", instructions: "レビュー前チェック" },
    ],
  });
  assert.equal(batchedRule.changed, true);
  assert.deepEqual(batchedRule.changed_hooks, ["on_claim", "before_review"]);

  await assert.rejects(
    () =>
      updateInstructions(db, userEditor, {
        project_id: sharedProj.id,
        hook: "on_claim",
        version: batchedRule.version,
        instructions: "編集者NG",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // 4. Project-scoped learning proposals for admin (board-wide proposals hidden)
  const nowMs = Date.now();
  const projProposalId = randomUUID();
  const autoProposalId = randomUUID();
  const boardProposalId = randomUUID();
  sqlite
    .prepare(
      `INSERT INTO instruction_learning_proposal
       (id,board_id,task_id,project_id,hook,reason,policy,previous_instructions,applied_instructions,base_version,applied_version,status,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      projProposalId,
      "b1",
      taskQ.id,
      sharedProj.id,
      "on_claim",
      "テスト不足",
      "テスト実行を明記する",
      null,
      null,
      batchedRule.version,
      null,
      "pending",
      nowMs,
    );
  sqlite
    .prepare(
      `INSERT INTO instruction_learning_proposal
       (id,board_id,task_id,project_id,hook,reason,policy,previous_instructions,applied_instructions,base_version,applied_version,status,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      autoProposalId,
      "b1",
      taskQ.id,
      sharedProj.id,
      "before_review",
      "自動反映理由",
      "方針",
      "旧テキスト",
      "新テキスト",
      batchedRule.version,
      batchedRule.version,
      "auto_applied",
      nowMs,
    );
  sqlite
    .prepare(
      `INSERT INTO instruction_learning_proposal
       (id,board_id,task_id,project_id,hook,reason,policy,previous_instructions,applied_instructions,base_version,applied_version,status,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      boardProposalId,
      "b1",
      taskQ.id,
      null,
      "on_claim",
      "ボード全体提案",
      "非公開方針",
      null,
      null,
      batchedRule.version,
      null,
      "pending",
      nowMs,
    );

  // Admin sees project-scoped proposals in listTodoNotices, NEVER board-wide proposal
  const adminLearningNotices = await listTodoNotices(db, userAdmin, new Date(nowMs + 1000));
  assert.ok(adminLearningNotices.some((n) => n.kind === "instruction_proposal" && n.proposalId === projProposalId));
  assert.ok(adminLearningNotices.some((n) => n.kind === "instruction_auto_applied" && n.proposalId === autoProposalId));
  assert.equal(adminLearningNotices.some((n) => n.eventId === boardProposalId), false);
  // Editor does NOT see learning proposals
  const editorLearningNotices = await listTodoNotices(db, userEditor, new Date(nowMs + 1000));
  assert.equal(editorLearningNotices.some((n) => n.eventId === projProposalId), false);

  // Admin can inspect & reject project proposal, acknowledge auto_applied per-user, and cannot see board proposal
  const detailProj = await getInstructionProposalDetail(db, userAdmin, projProposalId);
  assert.equal(detailProj.projectId, sharedProj.id);
  await assert.rejects(
    () => getInstructionProposalDetail(db, userAdmin, boardProposalId),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  await assert.rejects(
    () => getInstructionProposalDetail(db, userEditor, projProposalId),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  const rejected = await decideInstructionProposal(db, userAdmin, projProposalId, { decision: "reject" });
  assert.equal(rejected.status, "rejected");

  await acknowledgeInstructionProposal(db, userAdmin, autoProposalId, true, new Date(nowMs + 2000));
  assert.equal(
    (await listTodoNotices(db, userAdmin, new Date(nowMs + 3000))).some((n) => n.eventId === autoProposalId),
    false,
  );
  // Owner's auto_applied notice remains unread!
  assert.equal(
    (await listTodoNotices(db, ownerA, new Date(nowMs + 3000))).some((n) => n.eventId === autoProposalId),
    true,
  );
});

test("Step 2: 閲覧者の全更新拒否(403)と同時降格時の原子的ガード検証", async (t) => {
  const { db, sqlite } = fixture(t);
  const bucket = memoryBucket();
  const sharedProj = await saveProject(db, ownerA, { name: "権限検証", color: "#205bda" });
  await joinWithRole(db, sharedProj.id, userEditor, "bob@example.test", "editor");
  await joinWithRole(db, sharedProj.id, userViewer, "dave@example.test", "viewer");

  const tPending = await saveRequest(db, ownerA, {
    title: "未着手共有タスク",
    projectId: sharedProj.id,
    requestId: randomUUID(),
  });
  const tAsk = await writeTask(db, aiA1, { title: "質問中共有タスク", projectId: sharedProj.id });
  const c1 = await recordEvent(db, aiA1, tAsk.id, "claim", { version: 0, assignedOnly: false });
  const q1 = await recordEvent(db, aiA1, tAsk.id, "questions", {
    version: c1.version,
    message: "確認をお願いします",
  });
  const sched = await manageSchedule(db, ownerA, {
    title: "既存定期",
    project_id: sharedProj.id,
    agentId: "a1",
    rule: { frequency: "daily", hour: 8, minute: 0 },
    time_zone: "Asia/Tokyo",
    brief: { goal: "g", work: "w", done: "d" },
  });

  // Viewer is rejected with 403 across all write endpoints
  await assert.rejects(
    () => saveRequest(db, userViewer, { title: "NG", projectId: sharedProj.id, requestId: randomUUID() }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userViewer,
        { title: "NG編集", requestVersion: tPending.requestUpdatedAt!.getTime() },
        tPending.id,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => assignTask(db, userViewer, tPending.id, { agentId: "a1", assignmentVersion: 0 }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => controlTask(db, userViewer, tPending.id, "cancel", { version: 0 }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      recordEvent(db, userViewer, tAsk.id, "replies", {
        version: q1.version,
        questionId: q1.latestEventId,
        message: "閲覧者返信NG",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => snoozeQuestion(db, userViewer, { questionId: q1.latestEventId, until: Date.now() + 60_000 }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      markTodoNoticeRead(db, userViewer, {
        kind: "stalled",
        taskId: tAsk.id,
        eventId: q1.latestEventId!,
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => changeWork(db, userViewer, tAsk.id, { kind: "pause", version: q1.version }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => saveDuplicate(db, userViewer, tPending.id, { representativeId: tAsk.id, version: 0 }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      saveAttachment(
        db,
        userViewer,
        tPending.id,
        new Request("https://taka.example.test/up", {
          method: "POST",
          headers: {
            "content-type": "image/png",
            "x-attachment-name": "v.png",
          },
          body: SAMPLE_PNG,
        }),
        bucket,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      previewSchedule(db, userViewer, {
        schedule_id: sched.id,
        version: sched.version,
        rule: { frequency: "daily", hour: 9, minute: 0 },
        time_zone: "Asia/Tokyo",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      manageSchedule(db, userViewer, {
        schedule_id: sched.id,
        version: sched.version,
        enabled: false,
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => saveProject(db, userViewer, { name: "閲覧者変更不可" }, sharedProj.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Outsider receives 404 (no cross-board leak)
  await assert.rejects(
    () => saveRequest(db, userOutsider, { title: "NG", projectId: sharedProj.id, requestId: randomUUID() }),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );

  // Atomic downgrade race simulation: downgrade member role right before INSERT/UPDATE SQL runs
  const rawPrepare = sqlite.prepare.bind(sqlite);
  let downgradeNextPattern: RegExp | null = null;
  let downgradeTargetRole: "viewer" | "editor" = "viewer";
  const raceProxy = new Proxy(sqlite, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (sqlText: string) => {
          if (downgradeNextPattern && downgradeNextPattern.test(sqlText)) {
            downgradeNextPattern = null;
            rawPrepare("UPDATE project_member SET role = ? WHERE project_id = ? AND user_id = ?").run(
              downgradeTargetRole,
              sharedProj.id,
              "u2",
            );
          }
          return rawPrepare(sqlText);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  const raceDb = localDatabase(raceProxy);

  const resetRole = (role: "editor" | "admin", downgradeTo: "viewer" | "editor" = "viewer") => {
    downgradeTargetRole = downgradeTo;
    rawPrepare("UPDATE project_member SET role = ? WHERE project_id = ? AND user_id = ?").run(
      role,
      sharedProj.id,
      "u2",
    );
  };

  // Race 1: reply INSERT
  resetRole("editor", "viewer");
  downgradeNextPattern = /insert into [`"]task_event[`"]/i;
  await assert.rejects(
    () =>
      recordEvent(raceDb, userEditor, tAsk.id, "replies", {
        version: q1.version,
        questionId: q1.latestEventId,
        message: "降格レース返信",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  const replyCount = (
    rawPrepare("SELECT count(*) AS c FROM task_event WHERE task_id = ? AND kind = 'reply'").get(tAsk.id) as {
      c: number;
    }
  ).c;
  assert.equal(replyCount, 0);

  // Race 2: saveRequest create INSERT
  resetRole("editor", "viewer");
  downgradeNextPattern = /insert into [`"]task[`"]/i;
  await assert.rejects(
    () =>
      saveRequest(raceDb, userEditor, {
        title: "降格レース作成",
        projectId: sharedProj.id,
        requestId: randomUUID(),
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Race 3: assignTask UPDATE
  resetRole("editor", "viewer");
  downgradeNextPattern = /update [`"]task[`"]/i;
  await assert.rejects(
    () => assignTask(raceDb, userEditor, tPending.id, { agentId: "a1", assignmentVersion: 0 }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Race 4: controlTask cancel UPDATE
  resetRole("editor", "viewer");
  downgradeNextPattern = /update [`"]task[`"] set [`"]cancelled_at[`"]/i;
  await assert.rejects(
    () => controlTask(raceDb, userEditor, tPending.id, "cancel", { version: 0 }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Race 5: saveProject admin -> editor downgrade UPDATE
  resetRole("admin", "editor");
  downgradeNextPattern = /update [`"]project[`"]/i;
  await assert.rejects(
    () => saveProject(raceDb, userEditor, { name: "降格レース名前" }, sharedProj.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  assert.equal(
    (rawPrepare("SELECT name FROM project WHERE id = ?").get(sharedProj.id) as { name: string }).name,
    "権限検証",
  );

  // Race 6: updateInstructions admin -> editor downgrade UPDATE
  resetRole("admin", "editor");
  const curInst = await getInstructions(db, userEditor, { project_id: sharedProj.id, hook: "on_claim" });
  downgradeNextPattern = /update [`"]project[`"] set [`"]defaults[`"]/i;
  await assert.rejects(
    () =>
      updateInstructions(raceDb, userEditor, {
        project_id: sharedProj.id,
        hook: "on_claim",
        version: curInst.version,
        instructions: "降格レース指示",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Race 7: decideInstructionProposal admin -> editor downgrade UPDATE
  const raceProposalId = randomUUID();
  rawPrepare(
    `INSERT INTO instruction_learning_proposal
     (id,board_id,task_id,project_id,hook,reason,policy,previous_instructions,applied_instructions,base_version,applied_version,status,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    raceProposalId,
    "b1",
    tAsk.id,
    sharedProj.id,
    "on_claim",
    "レース検証理由",
    "レース検証方針",
    null,
    null,
    curInst.version,
    null,
    "pending",
    Date.now(),
  );
  resetRole("admin", "editor");
  downgradeNextPattern = /update [`"]instruction_learning_proposal[`"]/i;
  await assert.rejects(
    () => decideInstructionProposal(raceDb, userEditor, raceProposalId, { decision: "reject" }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  assert.equal(
    (
      rawPrepare("SELECT status FROM instruction_learning_proposal WHERE id = ?").get(raceProposalId) as {
        status: string;
      }
    ).status,
    "pending",
  );
});
