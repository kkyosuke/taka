import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import {
  listAttachments,
  readAttachment,
  saveAttachment,
  submitArtifact,
} from "../../src/server/attachments/service.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { claimableTasks } from "../../src/server/db/queries.ts";
import { rankHistory } from "../../src/server/intake-runner/history.ts";
import { runHayate } from "../../src/server/intake-runner/runner.ts";
import { issueCode } from "../../src/server/oauth/grants.ts";
import { generateDay, listSchedules, manageSchedule, saveSchedule } from "../../src/server/schedules/service.ts";
import { ensureProxyAgent, proxyAgentId, resolveAgentOwner } from "../../src/server/tasks/access.ts";
import { changeWork, proposeWork } from "../../src/server/tasks/collaboration.ts";
import { proposeFollowup } from "../../src/server/tasks/followups.ts";
import { authenticateBearer, manage } from "../../src/server/tasks/identity.ts";
import { agentInbox, getPendingActions, hasPendingReplies } from "../../src/server/tasks/inbox.ts";
import {
  getInstructions,
  listInstructionHistory,
  resolveHookInstructions,
  updateInstructions,
  updateInstructionsBatch,
} from "../../src/server/tasks/instructions.ts";
import { listIntake, routeIntake } from "../../src/server/tasks/intake.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  assignTask,
  boardSnapshot,
  cancelScheduledRun,
  controlTask,
  detail,
  listProjects,
  listTasks,
  ownerTaskDetail,
  recordEvent,
  saveRequest,
  taskLatestKind,
  writeTask,
} from "../../src/server/tasks/service.ts";
import {
  acceptInviteToken,
  createInviteLink,
  leaveProject,
  removeMember,
  updateMemberRole,
} from "../../src/server/tasks/sharing.ts";
import { listTodoNotices } from "../../src/server/tasks/todo-notices.ts";
import { TaskError, taskErrorStatus } from "../../src/server/tasks/validation.ts";

const ownerA = { boardId: "b1", userId: "u1" };
const userEditor = { boardId: "b2", userId: "u2" };
const userAdmin = { boardId: "b3", userId: "u3" };
const userViewer = { boardId: "b4", userId: "u4" };

const aiOwner = { boardId: "b1", agentId: "a1" };
const aiEditor = { boardId: "b2", agentId: "a_b" };
const aiEditorMgrFlags = { boardId: "b2", agentId: "a_b_mgr" };
const aiAdminBasic = { boardId: "b3", agentId: "a_c_basic" };
const aiAdminMgr = { boardId: "b3", agentId: "a_c_mgr" };
const aiViewer = { boardId: "b4", agentId: "a_d" };
const aiOutsider = { boardId: "b5", agentId: "a_e" };

const ORIGIN = "https://taka.example.test";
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

function fixture(t: TestContext, options?: { freeOwner?: boolean }) {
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
  const ownerPlan = options?.freeOwner ? "free" : "pro";
  sqlite.exec(`
    INSERT INTO board VALUES('b1','u1',0),('b2','u2',0),('b3','u3',0),('b4','u4',0),('b5','u5',0);
    INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES
      ('b1','${ownerPlan}','${ownerPlan === "free" ? "free" : "premium"}',0),
      ('b2','pro','premium',0),
      ('b3','pro','premium',0),
      ('b4','pro','premium',0),
      ('b5','pro','premium',0);
    INSERT INTO agent(id,board_id,name,created_at,manage_instructions,route_intake,manage_projects) VALUES
      ('a1','b1','AI-A1',0,0,0,0),
      ${options?.freeOwner ? "" : "('a_triage','b1','AI-Triage',1,0,1,0),"}
      ('a_b','b2','AI-Bob',0,0,0,0),
      ('a_b_mgr','b2','AI-Bob-Mgr',1,1,0,1),
      ('a_c_basic','b3','AI-Carol-Basic',0,0,0,0),
      ('a_c_mgr','b3','AI-Carol-Mgr',1,1,0,1),
      ('a_d','b4','AI-Dave',0,1,0,1),
      ('a_e','b5','AI-Eve',0,1,0,1);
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
  now = new Date("2026-06-01T00:00:00Z"),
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

test("Step 5: 閲覧者 AI の読取限定・秘密遮断・書込拒否・割当拒否", async (t) => {
  const { db } = fixture(t);
  const bucket = memoryBucket();
  const sharedProj = await saveProject(db, ownerA, { name: "共有プロダクト", color: "#205bda" });
  const privateProj = await saveProject(db, ownerA, { name: "非公開案件", color: "#64748b" });
  const daveOwnProj = await saveProject(db, userViewer, { name: "デイブ個人", color: "#0f766e" });
  await joinWithRole(db, sharedProj.id, userViewer, "viewer");

  await updateInstructions(db, ownerA, {
    version: 0,
    instructions: "アリス秘密ボード全体ルール",
  });
  await updateInstructions(db, ownerA, {
    project_id: sharedProj.id,
    version: 1,
    instructions: "共有プロジェクト共通ルール",
  });
  await updateInstructions(db, userViewer, {
    version: 0,
    instructions: "デイブ個人ボードルール",
  });

  const privTask = await writeTask(db, aiOwner, {
    title: "非公開先行タスク",
    projectId: privateProj.id,
  });
  const uncatTask = await writeTask(db, aiOwner, {
    title: "未分類タスク",
  });
  const sharedTask = await writeTask(db, aiOwner, {
    title: "共有タスク（非公開依存あり）",
    projectId: sharedProj.id,
    dependencyIds: [privTask.id],
  });
  const sharedOpen = await writeTask(db, aiOwner, {
    title: "共有タスク（未割当）",
    projectId: sharedProj.id,
  });
  const scheduleNow = new Date("2026-06-01T23:00:00Z"); // 08:00 JST (before 09:00/10:00 daily slots)
  const sharedSched = await saveSchedule(
    db,
    aiOwner,
    {
      title: "共有の定期確認",
      project_id: sharedProj.id,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      brief: { goal: "品質", work: "確認", done: "記録" },
    },
    scheduleNow,
  );
  await saveSchedule(
    db,
    aiOwner,
    {
      title: "非公開の定期確認",
      project_id: privateProj.id,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 10, minute: 0 },
      brief: { goal: "非公開", work: "確認", done: "記録" },
    },
    scheduleNow,
  );

  // listProjects includes own + shared (with viewer role), excludes private
  const projects = await listProjects(db, aiViewer);
  assert.deepEqual(
    projects.map((p) => p.id),
    [daveOwnProj.id, sharedProj.id],
  );
  const sharedEntry = projects.find((p) => p.id === sharedProj.id) as
    | { shared?: boolean; role?: string }
    | undefined;
  assert.equal(sharedEntry?.shared, true);
  assert.equal(sharedEntry?.role, "viewer");

  // listTasks reads shared tasks (including shared schedule occurrence) & masks private blocker IDs, excludes private/uncategorized
  const allVisible = await listTasks(db, aiViewer, new URLSearchParams());
  assert.equal(allVisible.every((r) => r.projectId === sharedProj.id), true);
  assert.equal(allVisible.some((r) => r.id === sharedOpen.id), true);
  assert.equal(allVisible.some((r) => r.id === sharedTask.id), true);
  assert.equal(allVisible.some((r) => r.scheduleId === sharedSched.id), true);
  assert.equal(allVisible.some((r) => r.id === privTask.id || r.id === uncatTask.id), false);
  const maskedRow = allVisible.find((r) => r.id === sharedTask.id)!;
  assert.deepEqual(maskedRow.dependencyIds, []);
  assert.deepEqual(maskedRow.blockedBy, []);
  assert.equal((maskedRow as { hasPrivateBlocker?: boolean }).hasPrivateBlocker, true);

  // claimable_only / assigned_only / mine_only / awaiting_agent_only MUST exclude viewer shared projects
  for (const param of ["claimable_only=true", "assigned_only=true", "mine_only=true", "awaiting_agent_only=true"]) {
    const filtered = await listTasks(db, aiViewer, new URLSearchParams(param));
    assert.equal(filtered.length, 0, `${param} must exclude viewer shared tasks`);
  }

  // detail / taskLatestKind allowed on shared, 404 on private/uncategorized
  const sharedDetail = await detail(db, aiViewer, sharedOpen.id);
  assert.equal(sharedDetail.id, sharedOpen.id);
  assert.equal((await taskLatestKind(db, aiViewer, sharedOpen.id)).latestKind, null);
  await assert.rejects(
    () => detail(db, aiViewer, privTask.id),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  await assert.rejects(
    () => detail(db, aiViewer, uncatTask.id),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );

  // listSchedules includes shared (canEdit: false), excludes private
  const scheds = await listSchedules(db, aiViewer);
  assert.deepEqual(scheds.map((s) => s.id), [sharedSched.id]);
  assert.equal((scheds[0] as { sharedProject?: boolean; canEdit?: boolean }).sharedProject, true);
  assert.equal((scheds[0] as { canEdit?: boolean }).canEdit, false);

  // Inbox / pendingActions / hasPendingReplies strictly exclude viewer shared projects
  assert.equal(await hasPendingReplies(db, aiViewer), false);
  const inbox = await agentInbox(db, aiViewer);
  assert.equal(inbox.has_pending_actions, false);
  assert.equal(inbox.assigned_ready, undefined);
  const pending = await getPendingActions(db, aiViewer, { limit: 20, offset: 0 });
  assert.deepEqual(pending.actions, []);

  // Outsider AI sees 0 projects/tasks from Owner A and gets 404 on shared task detail
  assert.deepEqual(await listProjects(db, aiOutsider), []);
  assert.deepEqual(await listTasks(db, aiOutsider, new URLSearchParams()), []);
  await assert.rejects(
    () => detail(db, aiOutsider, sharedOpen.id),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );

  // Instructions: readable with can_update=false; NEVER leaks Alice's board-wide rules
  const viewerInst = await getInstructions(db, aiViewer, { project_id: sharedProj.id });
  assert.equal(viewerInst.instructions, "共有プロジェクト共通ルール");
  assert.equal(viewerInst.board_instructions, "");
  assert.equal(viewerInst.can_update, false);
  const viewerHist = await listInstructionHistory(db, aiViewer, { project_id: sharedProj.id });
  assert.equal(viewerHist.history.length, 1);
  const hookInst = await resolveHookInstructions(db, aiViewer, "on_claim", { taskId: sharedOpen.id });
  assert.equal(hookInst?.board, "デイブ個人ボードルール");
  assert.equal(hookInst?.project, "共有プロジェクト共通ルール");
  assert.ok(!JSON.stringify(hookInst).includes("アリス秘密ボード全体ルール"));

  // All writes rejected with 403 for viewer AI (even though a_d has manage_instructions/manage_projects=1 on b4!)
  await assert.rejects(
    () => writeTask(db, aiViewer, { title: "閲覧者作成不可", projectId: sharedProj.id }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => writeTask(db, aiViewer, { title: "閲覧者更新不可" }, sharedOpen.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => recordEvent(db, aiViewer, sharedOpen.id, "claim", { version: 0, assignedOnly: false }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => submitArtifact(db, aiViewer, sharedOpen.id, 0, "out.png", SAMPLE_PNG.toString("base64"), bucket),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      saveSchedule(db, aiViewer, {
        title: "閲覧者予定不可",
        project_id: sharedProj.id,
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        brief: { goal: "g", work: "w", done: "d" },
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      saveSchedule(db, aiViewer, {
        schedule_id: sharedSched.id,
        version: sharedSched.version,
        title: "閲覧者予定編集不可",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => proposeWork(db, aiViewer, sharedOpen.id, { version: 0, reason: "r", targetId: "a1" }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      proposeFollowup(db, aiViewer, sharedOpen.id, {
        title: "次",
        description: "説明",
        reason: "理由",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      updateInstructions(db, aiViewer, {
        project_id: sharedProj.id,
        version: 2,
        instructions: "閲覧者更新不可",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      updateInstructionsBatch(db, aiViewer, {
        project_id: sharedProj.id,
        version: 2,
        changes: [{ hook: "on_claim", instructions: "閲覧者一括更新不可" }],
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => saveProject(db, aiViewer, { name: "閲覧者変更不可" }, sharedProj.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Human assignment rejects viewer AI & outsider AI across all entry points
  for (const forbiddenAgentId of ["a_d", proxyAgentId(sharedProj.id, "a_d"), "a_e"]) {
    await assert.rejects(
      () =>
        saveRequest(db, ownerA, {
          title: "不可",
          projectId: sharedProj.id,
          assignedAgentId: forbiddenAgentId,
          requestId: randomUUID(),
        }),
      (err: unknown) => err instanceof TaskError && err.status === 400,
    );
    await assert.rejects(
      () =>
        assignTask(db, ownerA, sharedOpen.id, {
          agentId: forbiddenAgentId,
          assignmentVersion: 0,
        }),
      (err: unknown) => err instanceof TaskError && err.status === 404,
    );
    await assert.rejects(
      () =>
        manageSchedule(db, ownerA, {
          title: "不可予定",
          project_id: sharedProj.id,
          agentId: forbiddenAgentId,
          time_zone: "Asia/Tokyo",
          rule: { frequency: "daily", hour: 9, minute: 0 },
          brief: { goal: "g", work: "w", done: "d" },
        }),
      (err: unknown) => err instanceof TaskError && err.status === 404,
    );
    await assert.rejects(
      () =>
        saveProject(
          db,
          ownerA,
          { name: "共有プロダクト", defaults: { agentId: forbiddenAgentId } },
          sharedProj.id,
        ),
      (err: unknown) => err instanceof TaskError && err.status === 400,
    );
  }
  const claimedByOwnerAi = await recordEvent(db, aiOwner, sharedOpen.id, "claim", {
    version: 0,
    assignedOnly: false,
  });
  await assert.rejects(
    () =>
      changeWork(db, ownerA, sharedOpen.id, {
        kind: "handoff",
        version: claimedByOwnerAi.version,
        targetId: "a_d",
        note: "閲覧者AIへ引継不可",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
});

test("Step 5: 編集者 AI の共有タスク実行・添付・提案・定期予定・権限境界シナリオ", async (t) => {
  const { db, sqlite } = fixture(t);
  const bucket = memoryBucket();
  const sharedProj = await saveProject(db, ownerA, { name: "共同開発", color: "#205bda" });
  const privateProj = await saveProject(db, ownerA, { name: "非公開", color: "#64748b" });
  await joinWithRole(db, sharedProj.id, userEditor, "editor");
  await joinWithRole(db, sharedProj.id, userViewer, "viewer");

  await updateInstructions(db, ownerA, { version: 0, instructions: "アリス秘密ルール" });
  await updateInstructions(db, ownerA, {
    project_id: sharedProj.id,
    version: 1,
    instructions: "共有開発ルール",
  });
  await updateInstructions(db, userEditor, { version: 0, instructions: "ボブ個人ルール" });

  const bobProxyId = proxyAgentId(sharedProj.id, "a_b");
  const privTask = await writeTask(db, aiOwner, { title: "非公開タスク", projectId: privateProj.id });
  const blockedShared = await writeTask(db, aiOwner, {
    title: "非公開依存あり",
    projectId: sharedProj.id,
    dependencyIds: [privTask.id],
  });

  // Owner assigns a shared task directly to Editor B's AI (via sourceAgentId) -> materializes proxy row
  const assignedReq = await saveRequest(db, ownerA, {
    title: "ボブAI宛てタスク",
    description: "仕様書をレビューしてください",
    projectId: sharedProj.id,
    assignedAgentId: "a_b",
    requestId: randomUUID(),
  });
  assert.equal(assignedReq.assignedAgentId, bobProxyId);

  // Board snapshots for both Owner A & Editor B expose memberAgents and keep proxy out of #agents
  const ownerSnap = await boardSnapshot(db, ownerA);
  assert.equal(ownerSnap.agents.some((a) => a.id === bobProxyId), false);
  const ownerProjSnap = ownerSnap.projects.find((p) => p.id === sharedProj.id);
  assert.ok(ownerProjSnap?.memberAgents?.some((a) => a.id === bobProxyId && a.ownerName === "ボブ"));
  assert.equal(ownerProjSnap?.memberAgents?.some((a) => a.sourceAgentId === "a_d"), false);

  const editorSnap = await boardSnapshot(db, userEditor);
  assert.equal(editorSnap.agents.some((a) => a.id === bobProxyId), false);
  const editorProjSnap = editorSnap.projects.find((p) => p.id === sharedProj.id);
  assert.ok(editorProjSnap?.memberAgents?.some((a) => a.id === bobProxyId && a.isOwnAgent === true));

  // Editor AI sees assigned shared task in inbox, pendingActions, and filtered listTasks
  const inboxBefore = await agentInbox(db, aiEditor);
  assert.equal(inboxBefore.assigned_ready, 1);
  assert.equal(inboxBefore.has_pending_actions, true);
  const pending = await getPendingActions(db, aiEditor, { limit: 20, offset: 0 });
  assert.deepEqual(
    pending.actions.map((a) => ({ id: a.id, reason: a.reason })),
    [{ id: assignedReq.id, reason: "assigned_ready" }],
  );
  const assignedList = await listTasks(db, aiEditor, new URLSearchParams("assigned_only=true"));
  assert.deepEqual(assignedList.map((r) => r.id), [assignedReq.id]);
  assert.equal(assignedList[0]?.isAssignedToMe, true);
  const bySourceId = await listTasks(db, aiEditor, new URLSearchParams("agent_id=a_b"));
  assert.ok(bySourceId.some((r) => r.id === assignedReq.id));

  // Private-blocker shared task cannot be claimed even with assignedOnly=false
  await assert.rejects(
    () => recordEvent(db, aiEditor, blockedShared.id, "claim", { version: 0, assignedOnly: false }),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );

  // Claim assigned shared task with default assignedOnly=true
  const claimed = await recordEvent(db, aiEditor, assignedReq.id, "claim", { version: 0 });
  assert.equal(claimed.agentId, bobProxyId);
  assert.equal(claimed.isAssignee, true);
  assert.equal(claimed.status, "in_progress");

  // Hook instructions combine Bob's own board + shared project, never Alice's board rules
  const hook = await resolveHookInstructions(db, aiEditor, "on_claim", { taskId: assignedReq.id });
  assert.equal(hook?.board, "ボブ個人ルール");
  assert.equal(hook?.project, "共有開発ルール");

  // Shared attachment read + artifact submit (stored under target board b1), private attachment hidden
  const privateFile = await saveAttachment(
    db,
    ownerA,
    assignedReq.id,
    new Request("https://taka.test/upload", {
      method: "POST",
      headers: {
        "content-type": "image/png",
        "x-attachment-name": encodeURIComponent("private.png"),
      },
      body: new Uint8Array(SAMPLE_PNG),
    }),
    bucket,
  );
  const humanFile = await saveAttachment(
    db,
    ownerA,
    assignedReq.id,
    new Request("https://taka.test/upload", {
      method: "POST",
      headers: {
        "content-type": "image/png",
        "x-attachment-name": encodeURIComponent("spec.png"),
        "x-attachment-share": "assigned",
      },
      body: new Uint8Array(SAMPLE_PNG),
    }),
    bucket,
  );
  const listed = await listAttachments(db, aiEditor, assignedReq.id, null);
  assert.equal(listed.attachments.some((i) => i.id === humanFile.id), true);
  assert.equal(listed.attachments.some((i) => i.id === privateFile.id), false);
  const readFile = await readAttachment(db, aiEditor, assignedReq.id, humanFile.id, bucket);
  assert.equal(readFile.media, "image/png");
  await assert.rejects(
    () => readAttachment(db, aiEditor, assignedReq.id, privateFile.id, bucket),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );

  const artifact = await submitArtifact(
    db,
    aiEditor,
    assignedReq.id,
    claimed.version,
    "result.png",
    SAMPLE_PNG.toString("base64"),
    bucket,
  );
  const attRow = sqlite
    .prepare("SELECT board_id, submitted_by FROM task_attachment WHERE id = ?")
    .get(artifact.id) as { board_id: string; submitted_by: string };
  assert.equal(attRow.board_id, "b1");
  assert.equal(attRow.submitted_by, bobProxyId);

  // Progress -> review_required question -> Editor human approves -> auto-resume complete
  const progressed = await recordEvent(db, aiEditor, assignedReq.id, "progress", {
    version: claimed.version,
    message: "レビュー対応中です",
  });
  const asked = await recordEvent(db, aiEditor, assignedReq.id, "questions", {
    version: progressed.version,
    message: "修正版を確認してください",
    questionType: "review",
    reviewRequired: true,
  });
  const replied = await recordEvent(db, userEditor, assignedReq.id, "replies", {
    version: asked.version,
    questionId: asked.latestEventId,
    reviewDecision: "approve",
    message: "LGTM です",
  });
  assert.equal(await hasPendingReplies(db, aiEditor), true);
  assert.equal((await agentInbox(db, aiEditor)).pending_replies, 1);
  const completed = await recordEvent(db, aiEditor, assignedReq.id, "complete", {
    version: replied.version,
    message: "完了しました",
  });
  assert.equal(completed.status, "completed");

  // writeTask create & edit in shared project, cross-project/move rejection
  await assert.rejects(
    () =>
      writeTask(db, aiEditor, {
        title: "非公開親不可",
        projectId: sharedProj.id,
        parentId: privTask.id,
      }),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  await assert.rejects(
    () =>
      writeTask(db, aiEditor, {
        title: "非公開依存不可",
        projectId: sharedProj.id,
        dependencyIds: [privTask.id],
      }),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );
  const createdByAi = await writeTask(db, aiEditor, {
    title: "ボブAIが起票した共有タスク",
    description: "詳細",
    projectId: sharedProj.id,
  });
  assert.equal(createdByAi.createdBy, bobProxyId);
  // Updating own created task works; moving out of shared project is 403
  const updatedByAi = await writeTask(db, aiEditor, { title: "ボブAIが更新" }, createdByAi.id);
  assert.equal(updatedByAi.title, "ボブAIが更新");
  await assert.rejects(
    () => writeTask(db, aiEditor, { projectId: null }, createdByAi.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  // Claiming unassigned task requires assignedOnly=false
  await assert.rejects(
    () => recordEvent(db, aiEditor, createdByAi.id, "claim", { version: 0 }),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  const claimedUnassigned = await recordEvent(db, aiEditor, createdByAi.id, "claim", {
    version: 0,
    assignedOnly: false,
  });
  // Propose work & followup on claimed shared task
  const workProp = await proposeWork(db, aiEditor, createdByAi.id, {
    version: claimedUnassigned.version,
    reason: "アリスAIへ引継ぎ提案",
    targetId: "a1",
  });
  assert.equal(workProp.status, "pending");
  const followupProp = await proposeFollowup(db, aiEditor, createdByAi.id, {
    title: "後続テスト追加",
    description: "E2E を補強する",
    reason: "カバレッジ向上",
  });
  assert.equal(followupProp.status, "pending");

  // Shared schedule create/edit/generateDay by Editor AI
  const now = new Date("2026-06-02T00:00:00Z"); // 09:00 JST
  const sched = await saveSchedule(
    db,
    aiEditor,
    {
      title: "ボブAIの毎日巡回",
      project_id: sharedProj.id,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 10, minute: 0 },
      brief: { goal: "品質確認", work: "テスト結果確認", done: "報告済み" },
    },
    now,
  );
  assert.equal((sched as { sharedProject?: boolean }).sharedProject, true);
  assert.equal(sched.assigneeAgentId, bobProxyId);
  // An editor cannot delegate the owner's agents using a grant on the editor's own board.
  await manage(db, userEditor, ["agents", aiEditor.agentId], "PATCH", { assignScheduleSteps: true });
  await assert.rejects(saveSchedule(db, aiEditor, {
    schedule_id: sched.id, version: sched.version,
    workflow: { overlap: "parallel", depends_on: [], steps: ["確認"], step_agent_ids: [aiOwner.agentId] },
  }, new Date(now.getTime() + 1000)), { status: 403 });
  // Moving shared schedule out of shared project is rejected (403)
  await assert.rejects(
    () =>
      saveSchedule(
        db,
        aiEditor,
        { schedule_id: sched.id, version: sched.version, project_id: null },
        new Date(now.getTime() + 1000),
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  const nextDayGen = await generateDay(db, "2026-06-03", new Date("2026-06-02T16:00:00Z"));
  assert.equal(nextDayGen.written, 1);
  const nextDayRow = sqlite
    .prepare("SELECT assigned_agent_id FROM task WHERE schedule_id = ? ORDER BY scheduled_at DESC LIMIT 1")
    .get(sched.id) as { assigned_agent_id: string | null };
  assert.equal(nextDayRow.assigned_agent_id, bobProxyId);

  // Editor AI STILL gets 403 on updateInstructions / updateInstructionsBatch / saveProject EVEN with manage flags!
  await assert.rejects(
    () =>
      updateInstructions(db, aiEditorMgrFlags, {
        project_id: sharedProj.id,
        version: 2,
        instructions: "編集者は不可",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      updateInstructionsBatch(db, aiEditorMgrFlags, {
        project_id: sharedProj.id,
        version: 2,
        changes: [{ hook: "on_claim", instructions: "編集者は不可" }],
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => saveProject(db, aiEditorMgrFlags, { name: "編集者はプロジェクト変更不可" }, sharedProj.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
});

test("Step 5: 管理者 AI の二重権限検証（admin + manageInstructions / manageProjects）", async (t) => {
  const { db } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "管理対象プロジェクト", color: "#205bda" });
  await joinWithRole(db, sharedProj.id, userAdmin, "admin");
  await updateInstructions(db, ownerA, { version: 0, instructions: "アリス全体ルール" });

  // Admin AI WITHOUT manage flags cannot update instructions or project
  const basicInst = await getInstructions(db, aiAdminBasic, { project_id: sharedProj.id });
  assert.equal(basicInst.can_update, false);
  await assert.rejects(
    () =>
      updateInstructions(db, aiAdminBasic, {
        project_id: sharedProj.id,
        version: 1,
        instructions: "権限なし更新不可",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      updateInstructionsBatch(db, aiAdminBasic, {
        project_id: sharedProj.id,
        version: 1,
        changes: [{ hook: "on_claim", instructions: "権限なし一括不可" }],
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => saveProject(db, aiAdminBasic, { name: "権限なし名称変更不可" }, sharedProj.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Admin AI WITH manage flags CAN update shared project instructions & settings
  const mgrInst = await getInstructions(db, aiAdminMgr, { project_id: sharedProj.id });
  assert.equal(mgrInst.can_update, true);
  assert.equal(mgrInst.board_instructions, "");
  const updatedInst = await updateInstructions(db, aiAdminMgr, {
    project_id: sharedProj.id,
    version: mgrInst.version,
    instructions: "管理者AIが更新したルール",
  });
  assert.equal(updatedInst.version, mgrInst.version + 1);
  assert.equal(updatedInst.changed, true);

  const batchUpdated = await updateInstructionsBatch(db, aiAdminMgr, {
    project_id: sharedProj.id,
    version: updatedInst.version,
    changes: [
      { hook: "on_claim", instructions: "管理者AI一括更新ルール" },
      { hook: "on_complete", instructions: "完了時に共有ログを残す" },
    ],
  });
  assert.equal(batchUpdated.changed, true);

  // History records proxy agent display name
  const hist = await listInstructionHistory(db, ownerA, { project_id: sharedProj.id });
  assert.equal(hist.history[0]?.updated_by, "AI-Carol-Mgr");

  // Admin AI with manageProjects can update shared project metadata
  const updatedProj = await saveProject(
    db,
    aiAdminMgr,
    { name: "管理対象プロジェクト改", color: "#0f766e" },
    sharedProj.id,
  );
  assert.equal(updatedProj.name, "管理対象プロジェクト改");
  assert.equal(updatedProj.color, "#0f766e");

  // Updating without project_id ONLY affects Admin C's own board, never Owner A's board
  await updateInstructions(db, aiAdminMgr, { version: 0, instructions: "キャロル自ボードルール" });
  const ownerBoardInst = await getInstructions(db, ownerA, {});
  assert.equal(ownerBoardInst.instructions, "アリス全体ルール");
});

test("Step 5: プロキシ隔離（Free上限非算入・認証拒否・受付振り分け除外・プロジェクト移動時解除・アイコン同期）", async (t) => {
  const { db, sqlite } = fixture(t, { freeOwner: true });
  const sharedProj = await saveProject(db, ownerA, { name: "無料ボード共有", color: "#205bda" });
  const otherProj = await saveProject(db, ownerA, { name: "別プロジェクト", color: "#0f766e" });
  await joinWithRole(db, sharedProj.id, userEditor, "editor");
  await joinWithRole(db, sharedProj.id, userAdmin, "admin");

  // Owner A is on Free plan (activeAgentLimit = 2) and already has a1.
  // Materialize 2 member proxy rows FIRST, then confirm creating a 2nd native agent STILL succeeds (proxies excluded from quota), while 3rd hits 429!
  const bobTask = await saveRequest(db, ownerA, {
    title: "プロキシ1体目",
    projectId: sharedProj.id,
    assignedAgentId: "a_b",
    requestId: randomUUID(),
  });
  await saveRequest(db, ownerA, {
    title: "プロキシ2体目",
    projectId: sharedProj.id,
    assignedAgentId: "a_c_basic",
    requestId: randomUUID(),
  });
  const bobProxyId = proxyAgentId(sharedProj.id, "a_b");
  assert.equal(bobTask.assignedAgentId, bobProxyId);
  await assert.doesNotReject(() => manage(db, ownerA, ["agents"], "POST", { name: "2体目ネイティブ" }));
  await assert.rejects(
    () => manage(db, ownerA, ["agents"], "POST", { name: "3体目ネイティブ" }),
    (err: unknown) => err instanceof TaskError && err.status === 429,
  );
  // Proxy row cannot be resolved as a native agent owner
  assert.equal(await resolveAgentOwner(db, { boardId: "b1", agentId: bobProxyId }), null);

  // Proxy row cannot authenticate via Bearer credential or OAuth issueCode
  const fakeToken = "taka_proxy_secret_token_for_test_only";
  const fakeHash = createHash("sha256").update(fakeToken).digest("hex");
  sqlite.exec(`
    INSERT INTO agent_credential(id, agent_id, token_hash, created_at, expires_at)
    VALUES ('${bobProxyId}', '${bobProxyId}', '${fakeHash}', ${Date.now()}, ${Date.now() + 86_400_000});
  `);
  await assert.rejects(
    () => authenticateBearer(db, `Bearer ${fakeToken}`),
    (err: unknown) => err instanceof TaskError && err.status === 401,
  );
  const oauthCode = await issueCode(db, "b1", bobProxyId, {
    clientHash: "c",
    clientName: "test",
    challenge: "ch",
    redirectUri: "https://example.test/cb",
    state: null,
  });
  assert.equal(oauthCode, null);

  // Proxy row never appears in listIntake candidates and cannot be targeted by routeIntake
  sqlite.exec("UPDATE agent SET route_intake = 1 WHERE id = 'a1'");
  const intakeTask = await saveRequest(db, ownerA, {
    title: "受付タスク",
    projectId: sharedProj.id,
    intake: true,
    requestId: randomUUID(),
  });
  const intake = await listIntake(db, aiOwner);
  assert.equal(intake.candidates.some((c) => c.id === bobProxyId), false);
  await assert.rejects(
    () =>
      routeIntake(db, aiOwner, intakeTask.id, {
        agentId: bobProxyId,
        reason: "プロキシは不可",
        assignmentVersion: intakeTask.assignmentVersion,
        requestVersion: intakeTask.requestUpdatedAt!.getTime(),
      }),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );

  // Moving a pending task assigned to Bob's proxy out of sharedProj clears assignedAgentId
  const moved = await saveRequest(
    db,
    ownerA,
    {
      projectId: otherProj.id,
      requestVersion: bobTask.requestUpdatedAt!.getTime(),
    },
    bobTask.id,
  );
  assert.equal(moved.projectId, otherProj.id);
  assert.equal(moved.assignedAgentId, null);
  assert.equal(moved.assignmentVersion, bobTask.assignmentVersion + 1);

  // Moving a periodic schedule assigned to Bob's proxy out of sharedProj without changing assignee is 403
  const bobSched = await manageSchedule(db, ownerA, {
    title: "ボブAI定期",
    project_id: sharedProj.id,
    agentId: bobProxyId,
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
    brief: { goal: "g", work: "w", done: "d" },
  });
  await assert.rejects(
    () =>
      manageSchedule(
        db,
        ownerA,
        {
          schedule_id: bobSched.id,
          version: bobSched.version,
          project_id: otherProj.id,
        },
        new Date(bobSched.version + 1000),
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Updating source agent iconPreset syncs to active proxy rows
  await manage(db, userEditor, ["agents", "a_b"], "PATCH", { iconPreset: "claude" });
  const proxyIcon = sqlite
    .prepare("SELECT icon_preset FROM agent WHERE id = ?")
    .get(bobProxyId) as { icon_preset: string | null };
  assert.equal(proxyIcon.icon_preset, "claude");
});

test("Step 5: 降格・削除・退出・ソースAI削除の自動失効と引き継ぎ・再参加・同時競合レース", async (t) => {
  const { db, sqlite } = fixture(t);
  const bucket = memoryBucket();
  const sharedProj = await saveProject(db, ownerA, { name: "失効テスト", color: "#205bda" });
  await joinWithRole(db, sharedProj.id, userEditor, "editor");
  await joinWithRole(db, sharedProj.id, userAdmin, "admin");
  const bobProxyId = proxyAgentId(sharedProj.id, "a_b");

  // 1. Set project default AI, pending task, in-progress task, and periodic schedule to Bob's proxy AI
  await saveProject(
    db,
    ownerA,
    { name: "失効テスト", defaults: { agentId: bobProxyId } },
    sharedProj.id,
  );
  const pendingTask = await saveRequest(db, ownerA, {
    title: "未着手ボブAIタスク",
    projectId: sharedProj.id,
    assignedAgentId: bobProxyId,
    requestId: randomUUID(),
  });
  const activeTask = await saveRequest(db, ownerA, {
    title: "進行中ボブAIタスク",
    projectId: sharedProj.id,
    assignedAgentId: bobProxyId,
    requestId: randomUUID(),
  });
  const claimed = await recordEvent(db, aiEditor, activeTask.id, "claim", { version: 0 });
  const sharedAtt = await saveAttachment(
    db,
    ownerA,
    activeTask.id,
    new Request("https://taka.test/upload", {
      method: "POST",
      headers: {
        "content-type": "image/png",
        "x-attachment-name": encodeURIComponent("active-spec.png"),
        "x-attachment-share": "assigned",
      },
      body: new Uint8Array(SAMPLE_PNG),
    }),
    bucket,
  );
  const schedNow = new Date("2026-06-10T00:00:00Z");
  const sched = await saveSchedule(
    db,
    aiEditor,
    {
      title: "ボブAI定期（失効確認）",
      project_id: sharedProj.id,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 11, minute: 0 },
      brief: { goal: "g", work: "w", done: "d" },
    },
    schedNow,
  );

  // 2. Downgrade Editor B -> Viewer: clears pending & default, disables proxy, preserves in-progress
  await assert.doesNotReject(() =>
    updateMemberRole(db, ownerA, sharedProj.id, "u2", { role: "viewer" }),
  );
  assert.equal(await ensureProxyAgent(db, "b1", sharedProj.id, "a_b", "u2"), null);
  const pendingAfter = await ownerTaskDetail(db, ownerA, pendingTask.id);
  assert.equal(pendingAfter.assignedAgentId, null);
  assert.equal(pendingAfter.assignmentVersion, pendingTask.assignmentVersion + 1);
  const projRow = sqlite
    .prepare("SELECT defaults FROM project WHERE id = ?")
    .get(sharedProj.id) as { defaults: string };
  assert.equal(JSON.parse(projRow.defaults).agentId, null);

  const activeAfter = await ownerTaskDetail(db, ownerA, activeTask.id);
  assert.equal(activeAfter.status, "in_progress");
  assert.equal(activeAfter.agentId, bobProxyId);
  assert.equal(activeAfter.assigneeDisabled, true);

  // Downgraded AI is immediately blocked on progress / attachments / artifact / proposals / schedules
  await assert.rejects(
    () => recordEvent(db, aiEditor, activeTask.id, "progress", { version: claimed.version, message: "不可" }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => listAttachments(db, aiEditor, activeTask.id, null),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  await assert.rejects(
    () => readAttachment(db, aiEditor, activeTask.id, sharedAtt.id, bucket),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  await assert.rejects(
    () =>
      submitArtifact(
        db,
        aiEditor,
        activeTask.id,
        claimed.version,
        "blocked.png",
        SAMPLE_PNG.toString("base64"),
        bucket,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => proposeWork(db, aiEditor, activeTask.id, { version: claimed.version, reason: "不可", targetId: "a1" }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => proposeFollowup(db, aiEditor, activeTask.id, { title: "不可", description: "不可", reason: "不可" }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Next-day schedule generation falls back to unassigned even if proxy disabled_at were not yet set (live pm.role check)
  sqlite.exec(`UPDATE agent SET disabled_at = NULL WHERE id = '${bobProxyId}'`);
  await generateDay(db, "2026-06-11", new Date("2026-06-10T16:00:00Z"));
  const fallbackRun = sqlite
    .prepare("SELECT assigned_agent_id FROM task WHERE schedule_id = ? ORDER BY scheduled_at DESC LIMIT 1")
    .get(sched.id) as { assigned_agent_id: string | null };
  assert.equal(fallbackRun.assigned_agent_id, null);
  sqlite.exec(`UPDATE agent SET disabled_at = ${Date.now()} WHERE id = '${bobProxyId}'`);

  // 3. Re-promote Bob to editor -> proxy reactivated -> Bob's AI can report progress again!
  await updateMemberRole(db, ownerA, sharedProj.id, "u2", { role: "editor" });
  // Disabled proxy row is excluded from getPendingActions / agentInbox even while role is editor
  const inboxWhileActive = await agentInbox(db, aiEditor);
  assert.equal(inboxWhileActive.in_progress, 1);
  sqlite.exec(`UPDATE agent SET disabled_at = ${Date.now()} WHERE id = '${bobProxyId}'`);
  const inboxWhileProxyDisabled = await agentInbox(db, aiEditor);
  assert.equal(inboxWhileProxyDisabled.in_progress ?? 0, 0);
  sqlite.exec(`UPDATE agent SET disabled_at = NULL WHERE id = '${bobProxyId}'`);

  let resumedProgress!: Awaited<ReturnType<typeof recordEvent>>;
  await assert.doesNotReject(async () => {
    resumedProgress = await recordEvent(db, aiEditor, activeTask.id, "progress", {
      version: claimed.version,
      message: "再昇格後に作業を継続しました",
    });
  });
  assert.equal(resumedProgress.version, claimed.version + 1);

  // 4. Remove member -> disables proxy; Owner hands off to a1; Re-join via link reactivates proxy
  await removeMember(db, ownerA, sharedProj.id, "u2");
  await assert.rejects(
    () => recordEvent(db, aiEditor, activeTask.id, "progress", { version: resumedProgress.version, message: "削除後不可" }),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  const handoff = await changeWork(db, ownerA, activeTask.id, {
    kind: "handoff",
    version: resumedProgress.version,
    targetId: "a1",
    note: "ボブ退出のためAI-A1へ引き継ぎ",
  });
  assert.equal(handoff.kind, "handoff");

  // Re-join as editor -> proxy reactivated
  await joinWithRole(db, sharedProj.id, userEditor, "editor");
  const proxyReactivated = sqlite
    .prepare("SELECT disabled_at FROM agent WHERE id = ?")
    .get(bobProxyId) as { disabled_at: number | null };
  assert.equal(proxyReactivated.disabled_at, null);

  // 5. leaveProject cleans up pending reservation & disables proxy
  const leaveTask = await saveRequest(db, ownerA, {
    title: "退出で解除されるタスク",
    projectId: sharedProj.id,
    assignedAgentId: bobProxyId,
    requestId: randomUUID(),
  });
  await leaveProject(db, userEditor, sharedProj.id);
  const afterLeave = await ownerTaskDetail(db, ownerA, leaveTask.id);
  assert.equal(afterLeave.assignedAgentId, null);

  // 6. deleteAgent on Bob's own board succeeds EVEN WHILE a shared task is in_progress on Alice's board!
  await joinWithRole(db, sharedProj.id, userEditor, "editor");
  const inProgForDelete = await saveRequest(db, ownerA, {
    title: "ソースAI削除時の進行中タスク",
    projectId: sharedProj.id,
    assignedAgentId: bobProxyId,
    requestId: randomUUID(),
  });
  const pendingForDelete = await saveRequest(db, ownerA, {
    title: "ソースAI削除時の未着手タスク",
    projectId: sharedProj.id,
    assignedAgentId: bobProxyId,
    requestId: randomUUID(),
  });
  await saveProject(
    db,
    ownerA,
    { name: "失効テスト", defaults: { agentId: bobProxyId } },
    sharedProj.id,
  );
  const claimedForDelete = await recordEvent(db, aiEditor, inProgForDelete.id, "claim", { version: 0 });
  // Bob deletes a_b on b2 -> MUST NOT fail with 409 because of Alice's shared task!
  await assert.doesNotReject(() => manage(db, userEditor, ["agents", "a_b"], "DELETE", {}));
  const pendingCleared = await ownerTaskDetail(db, ownerA, pendingForDelete.id);
  assert.equal(pendingCleared.assignedAgentId, null);
  const projAfterDelete = sqlite
    .prepare("SELECT defaults FROM project WHERE id = ?")
    .get(sharedProj.id) as { defaults: string };
  assert.equal(JSON.parse(projAfterDelete.defaults).agentId, null);
  const inProgAfterDelete = await ownerTaskDetail(db, ownerA, inProgForDelete.id);
  assert.equal(inProgAfterDelete.status, "in_progress");
  assert.equal(inProgAfterDelete.assigneeDisabled, true);
  // Next-day schedule falls back to unassigned even though Bob is still an editor
  await generateDay(db, "2026-06-12", new Date("2026-06-11T16:00:00Z"));
  const afterSourceDelRun = sqlite
    .prepare("SELECT assigned_agent_id FROM task WHERE schedule_id = ? ORDER BY scheduled_at DESC LIMIT 1")
    .get(sched.id) as { assigned_agent_id: string | null };
  assert.equal(afterSourceDelRun.assigned_agent_id, null);
  // Owner can hand off the orphaned task to Admin C's proxy AI!
  const carolProxyId = proxyAgentId(sharedProj.id, "a_c_mgr");
  const handoffToCarol = await changeWork(db, ownerA, inProgForDelete.id, {
    kind: "handoff",
    version: claimedForDelete.version,
    targetId: carolProxyId,
    note: "キャロルAIへ引き継ぎ",
  });
  assert.equal(handoffToCarol.kind, "handoff");

  // 7. Concurrent downgrade races via raceDb (Admin C downgraded mid-flight)
  const carolTask = await writeTask(db, aiAdminMgr, {
    title: "レース検証タスク",
    projectId: sharedProj.id,
  });
  const carolClaimed = await recordEvent(db, aiAdminMgr, carolTask.id, "claim", {
    version: 0,
    assignedOnly: false,
  });

  // 7a. writeTask create raced by downgrade to viewer
  const raceCreate = raceDb(
    sqlite,
    (sqlText) => sqlText.includes('insert into "task"'),
    () => sqlite.exec(`UPDATE project_member SET role = 'viewer' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`),
  );
  await assert.rejects(
    () => writeTask(raceCreate.db, aiAdminMgr, { title: "競合作成", projectId: sharedProj.id }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  assert.equal(raceCreate.wasFired(), true);
  sqlite.exec(`UPDATE project_member SET role = 'admin' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);

  // 7b. recordEvent progress raced by downgrade to viewer
  const raceProgress = raceDb(
    sqlite,
    (sqlText) => sqlText.includes('insert into "task_event"'),
    () => sqlite.exec(`UPDATE project_member SET role = 'viewer' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`),
  );
  await assert.rejects(
    () =>
      recordEvent(raceProgress.db, aiAdminMgr, carolTask.id, "progress", {
        version: carolClaimed.version,
        message: "競合報告",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  assert.equal(raceProgress.wasFired(), true);
  sqlite.exec(`UPDATE project_member SET role = 'admin' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);

  // 7c. updateInstructions raced by downgrade from admin to editor
  const raceInst = raceDb(
    sqlite,
    (sqlText) => sqlText.includes('update "project" set'),
    () => sqlite.exec(`UPDATE project_member SET role = 'editor' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`),
  );
  await assert.rejects(
    () =>
      updateInstructions(raceInst.db, aiAdminMgr, {
        project_id: sharedProj.id,
        version: 0,
        instructions: "競合指示更新",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  assert.equal(raceInst.wasFired(), true);
  sqlite.exec(`UPDATE project_member SET role = 'admin' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);

  // 7c2. updateInstructions raced by revoking manage_instructions = 0 mid-flight
  const raceFlag = raceDb(
    sqlite,
    (sqlText) => sqlText.includes('update "project" set'),
    () => sqlite.exec("UPDATE agent SET manage_instructions = 0 WHERE id = 'a_c_mgr'"),
  );
  await assert.rejects(
    () =>
      updateInstructions(raceFlag.db, aiAdminMgr, {
        project_id: sharedProj.id,
        version: 0,
        instructions: "権限剥奪レース",
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  assert.equal(raceFlag.wasFired(), true);
  sqlite.exec("UPDATE agent SET manage_instructions = 1 WHERE id = 'a_c_mgr'");

  // 7c3. saveProject raced by downgrade from admin to editor mid-flight
  const raceProj = raceDb(
    sqlite,
    (sqlText) => sqlText.includes('update "project" set'),
    () => sqlite.exec(`UPDATE project_member SET role = 'editor' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`),
  );
  await assert.rejects(
    () => saveProject(raceProj.db, aiAdminMgr, { name: "競合プロジェクト変更" }, sharedProj.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  assert.equal(raceProj.wasFired(), true);
  sqlite.exec(`UPDATE project_member SET role = 'admin' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);

  // 7d. assignTask to Carol's proxy raced by downgrade to viewer
  const raceAssignTask = await saveRequest(db, ownerA, {
    title: "割当レース",
    projectId: sharedProj.id,
    requestId: randomUUID(),
  });
  const raceAssign = raceDb(
    sqlite,
    (sqlText) => sqlText.includes('update "task" set'),
    () => sqlite.exec(`UPDATE project_member SET role = 'viewer' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`),
  );
  await assert.rejects(
    () =>
      assignTask(raceAssign.db, ownerA, raceAssignTask.id, {
        agentId: carolProxyId,
        assignmentVersion: 0,
      }),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  assert.equal(raceAssign.wasFired(), true);
  sqlite.exec(`UPDATE project_member SET role = 'admin' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);

  // 7e. saveSchedule raced by downgrade to viewer (commit downgrade right before db.batch starts)
  let raceSchedFired = false;
  const baseSchedDb = localDatabase(sqlite);
  const raceSchedDb = new Proxy(baseSchedDb, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return (queries: Parameters<typeof baseSchedDb.batch>[0]) => {
          if (!raceSchedFired) {
            raceSchedFired = true;
            sqlite.exec(`UPDATE project_member SET role = 'viewer' WHERE project_id = '${sharedProj.id}' AND user_id = 'u3'`);
          }
          return target.batch(queries);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  await assert.rejects(
    () =>
      saveSchedule(raceSchedDb, aiAdminMgr, {
        title: "競合予定",
        project_id: sharedProj.id,
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        brief: { goal: "g", work: "w", done: "d" },
      }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  assert.equal(raceSchedFired, true);
});

test("Step 5: プロキシ隔離の追加境界（claimableTasks・intake-runner・todo-notices の非漏洩）", async (t) => {
  const { db, sqlite } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "共有隔離検証", color: "#205bda" });
  const otherSharedProj = await saveProject(db, ownerA, { name: "別共有プロジェクト", color: "#0f766e" });
  const privateProj = await saveProject(db, ownerA, { name: "非公開プロジェクト", color: "#64748b" });
  await joinWithRole(db, sharedProj.id, userEditor, "editor");
  await joinWithRole(db, otherSharedProj.id, userAdmin, "admin");

  // 1. claimableTasks(db, proxyId) must NEVER return tasks directly for a proxy row
  const readyTask = await saveRequest(db, ownerA, {
    title: "着手可能な共有タスク",
    projectId: sharedProj.id,
    requestId: randomUUID(),
  });
  const bobProxyId = await ensureProxyAgent(db, ownerA.boardId, sharedProj.id, aiEditor.agentId, userEditor.userId);
  assert.ok(bobProxyId);
  const claimNow = new Date();
  const nativeClaimable = await claimableTasks(db, "a1", claimNow);
  assert.equal(nativeClaimable.some((row) => row.taskId === readyTask.id), true);
  assert.deepEqual(await claimableTasks(db, bobProxyId, claimNow), []);

  // 2. rankHistory ignores completed tasks done by a collaborator's proxy row
  for (const title of ["画面のボタンを修正", "UI の配置を調整"]) {
    const doneByBob = await writeTask(db, aiEditor, { title, projectId: sharedProj.id });
    await recordEvent(db, aiEditor, doneByBob.id, "claim", { assignedOnly: false });
    await recordEvent(db, aiEditor, doneByBob.id, "complete", { version: 1, message: "完了" });
  }
  const historyWithOnlyProxy = await rankHistory(
    db,
    ownerA,
    { projectId: null, quickProjectOpen: true },
    ["interface"],
  );
  assert.equal("ranked" in historyWithOnlyProxy, false);

  // 3. runHayate refuses to assign an agent if it becomes a proxy row before the atomic update
  for (const title of ["モバイル画面のレイアウト修正", "UI 表示の調整"]) {
    const doneByNative = await writeTask(db, aiOwner, { title, projectId: privateProj.id });
    await recordEvent(db, aiOwner, doneByNative.id, "claim", { assignedOnly: false });
    await recordEvent(db, aiOwner, doneByNative.id, "complete", { version: 1, message: "完了" });
  }
  const quickReq = await saveRequest(
    db,
    ownerA,
    {
      quickText: "画面の不具合を直す",
      autoAssign: true,
      requestId: randomUUID(),
    },
    undefined,
    () => {},
  );
  const raceHayate = raceDb(
    sqlite,
    (sqlText) => sqlText.includes('update "task" set') && sqlText.includes('"intake_routing_reason"'),
    () =>
      sqlite.exec(
        `UPDATE agent SET source_agent_id = 'a_c_basic', proxy_project_id = '${privateProj.id}', proxy_user_id = 'u3' WHERE id = 'a1'`,
      ),
  );
  await runHayate(raceHayate.db, ownerA, quickReq.id);
  assert.equal(raceHayate.wasFired(), true);
  const afterHayate = await detail(db, ownerA, quickReq.id);
  assert.equal(afterHayate.assignedAgentId, null);
  // Restore a1 as a native agent before next section
  sqlite.exec(
    "UPDATE agent SET source_agent_id = NULL, proxy_project_id = NULL, proxy_user_id = NULL WHERE id = 'a1'",
  );

  // 4. todo-notices hasAgent scoping (own board + shared board):
  //    a) Owner board with 0 native active agents + Bob's proxy ONLY in sharedProj:
  //       - dependent task in privateProj -> eligibility "unavailable" (unrelated proxy excluded)
  //       - dependent task in sharedProj -> eligibility "available" (same-project proxy counted)
  //    b) Shared board (Bob in sharedProj) with 0 native active agents + Carol's proxy ONLY in otherSharedProj:
  //       - when Bob's proxy in sharedProj is disabled -> eligibility "unavailable" (other-project proxy excluded)
  //       - when Bob's proxy in sharedProj is active -> eligibility "available" (same-project proxy counted)
  const carolProxyId = await ensureProxyAgent(
    db,
    ownerA.boardId,
    otherSharedProj.id,
    aiAdminBasic.agentId,
    userAdmin.userId,
  );
  assert.ok(carolProxyId);

  const privPre = await saveRequest(db, ownerA, {
    title: "非公開先行",
    projectId: privateProj.id,
    requestId: randomUUID(),
  });
  const privDep = await saveRequest(db, ownerA, {
    title: "非公開後続",
    projectId: privateProj.id,
    dependencyIds: [privPre.id],
    requestId: randomUUID(),
  });
  await recordEvent(db, aiOwner, privPre.id, "claim", { assignedOnly: false });
  await recordEvent(db, aiOwner, privPre.id, "complete", { version: 1, message: "完了" });

  const sharedPre = await saveRequest(db, ownerA, {
    title: "共有先行",
    projectId: sharedProj.id,
    requestId: randomUUID(),
  });
  const sharedDep = await saveRequest(db, ownerA, {
    title: "共有後続",
    projectId: sharedProj.id,
    dependencyIds: [sharedPre.id],
    requestId: randomUUID(),
  });
  await recordEvent(db, aiOwner, sharedPre.id, "claim", { assignedOnly: false });
  await recordEvent(db, aiOwner, sharedPre.id, "complete", { version: 1, message: "完了" });

  // Disable ALL native agents on ownerA's board (a1 and a_triage)
  sqlite.exec(`UPDATE agent SET disabled_at = ${Date.now()} WHERE board_id = 'b1' AND source_agent_id IS NULL`);

  const now = new Date(Date.now() + 1000);
  const ownerNotices = await listTodoNotices(db, ownerA, now);
  const ownerPrivNotice = ownerNotices.find((n) => n.kind === "dependency" && n.taskId === privDep.id);
  const ownerSharedNotice = ownerNotices.find((n) => n.kind === "dependency" && n.taskId === sharedDep.id);
  assert.ok(ownerPrivNotice && ownerPrivNotice.kind === "dependency");
  assert.ok(ownerSharedNotice && ownerSharedNotice.kind === "dependency");
  assert.equal(ownerPrivNotice.eligibility, "unavailable");
  assert.equal(ownerSharedNotice.eligibility, "available");

  const bobNoticesWithProxy = await listTodoNotices(db, userEditor, now);
  const bobSharedNoticeWithProxy = bobNoticesWithProxy.find(
    (n) => n.kind === "dependency" && n.taskId === sharedDep.id,
  );
  assert.ok(bobSharedNoticeWithProxy && bobSharedNoticeWithProxy.kind === "dependency");
  assert.equal(bobSharedNoticeWithProxy.eligibility, "available");

  // Disable Bob's proxy in sharedProj while Carol's proxy in otherSharedProj remains active!
  sqlite.exec(`UPDATE agent SET disabled_at = ${Date.now()} WHERE id = '${bobProxyId}'`);
  const bobNoticesWithoutSharedProxy = await listTodoNotices(db, userEditor, now);
  const bobSharedNoticeWithoutProxy = bobNoticesWithoutSharedProxy.find(
    (n) => n.kind === "dependency" && n.taskId === sharedDep.id,
  );
  assert.ok(bobSharedNoticeWithoutProxy && bobSharedNoticeWithoutProxy.kind === "dependency");
  assert.equal(bobSharedNoticeWithoutProxy.eligibility, "unavailable");
});

test("共有の定期実行回の一括中止は保存時にも編集権限を確認する", async (t) => {
  const { db, sqlite } = fixture(t);
  const project = await saveProject(db, ownerA, { name: "配信", color: "#205bda" });
  await joinWithRole(db, project.id, userEditor, "editor");
  const now = new Date("2026-06-02T00:00:00Z");
  await saveSchedule(db, aiEditor, {
    title: "定期配信", project_id: project.id, time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 10, minute: 0 },
    brief: { goal: "配信", work: "投稿", done: "投稿済み" },
  }, now);
  const [run] = await listTasks(db, aiEditor, new URLSearchParams());
  const setRole = (role: string) => sqlite.prepare(
    "UPDATE project_member SET role = ? WHERE project_id = ? AND user_id = ?",
  ).run(role, project.id, userEditor.userId);
  const race = raceDb(sqlite, sql => /update "task" set "cancelled_at"/i.test(sql), () => setRole("viewer"));
  await assert.rejects(cancelScheduledRun(race.db, aiEditor, run.id, 0, 0, now), { status: 409 });
  assert.equal(race.wasFired(), true);
  await assert.rejects(cancelScheduledRun(db, aiEditor, run.id, 0, 0, now), { status: 403 });
  await assert.rejects(cancelScheduledRun(db, aiOutsider, run.id, 0, 0, now), { status: 404 });
  assert.equal((await detail(db, aiOwner, run.id)).status, "pending");
  setRole("editor");
  const due = new Date(+now + 3_600_000);
  const started = await recordEvent(db, aiEditor, run.id, "claim", {}, undefined, due);
  const visible = await saveRequest(db, ownerA, {
    title: "共有作業", projectId: project.id, requestId: randomUUID(), parentId: run.id,
  });
  const hidden = await saveRequest(db, ownerA, {
    title: "非公開作業", requestId: randomUUID(), parentId: run.id,
  });
  const cancel = (store: typeof db) =>
    cancelScheduledRun(store, aiEditor, run.id, started.version, started.assignmentVersion, due);
  await assert.rejects(cancel(db), error => taskErrorStatus(error) === 409);
  assert.equal((await detail(db, aiOwner, hidden.id)).status, "pending");
  assert.equal((await detail(db, aiEditor, visible.id)).status, "pending");
  await controlTask(db, ownerA, hidden.id, "cancel", { version: 0 });

  const demotion = raceDb(sqlite, sql => /update "task" set "cancelled_at"/i.test(sql), () => setRole("viewer"));
  await assert.rejects(cancel(demotion.db), { status: 409 });
  assert.equal(demotion.wasFired(), true);
  assert.equal((await detail(db, aiOwner, visible.id)).status, "pending");
  assert.equal((await detail(db, aiOwner, run.id)).status, "in_progress");
  setRole("editor");
  assert.equal((await cancel(db)).cancelledSubtaskCount, 1);
  assert.equal((await detail(db, aiEditor, visible.id)).status, "cancelled");
  assert.equal((await detail(db, aiOwner, run.id)).status, "cancelled");
});

async function startedRun(t: TestContext) {
  const { db, sqlite } = fixture(t);
  const now = new Date("2026-06-02T00:00:00Z");
  const due = new Date(+now + 3_600_000);
  await saveSchedule(db, aiOwner, {
    title: "定期配信", time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 10, minute: 0 },
    brief: { goal: "配信", work: "投稿", done: "投稿済み" },
    workflow: { overlap: "serial", depends_on: [], steps: ["投稿"] },
  }, now);
  const [run] = await listTasks(db, aiOwner, new URLSearchParams());
  await recordEvent(db, aiOwner, run.id, "claim", {}, undefined, due);
  const parent = await detail(db, aiOwner, run.id);
  assert.equal(parent.childIds.length, 1);
  return { db, sqlite, due, parent };
}

test("自分のボードでも定期実行回の中止を保存する直前に利用停止されたら親子を変更しない", async (t) => {
  const { sqlite, due, parent } = await startedRun(t);
  const race = raceDb(sqlite, sql => /BEGIN IMMEDIATE/i.test(sql), () => {
    sqlite.prepare("INSERT INTO user_restriction(user_id,kind,since) VALUES (?, 'suspended', ?)").run(ownerA.userId, +due);
  });
  await assert.rejects(
    cancelScheduledRun(race.db, aiOwner, parent.id, parent.version, parent.assignmentVersion, due),
    { status: 409 },
  );
  assert.equal(race.wasFired(), true);
  const read = sqlite.prepare("SELECT status FROM task_state WHERE task_id = ?");
  assert.equal(read.get(parent.id)?.status, "in_progress");
  assert.equal(read.get(parent.childIds[0])?.status, "pending");
});

test("階層の取得後に孫が増えたら中止を取り消し、再試行で全階層を中止する", async (t) => {
  const { db, sqlite, due, parent } = await startedRun(t);
  const [child] = parent.childIds;
  const race = raceDb(sqlite, sql => /BEGIN IMMEDIATE/i.test(sql), () => {
    sqlite.prepare(`INSERT INTO task(id, board_id, title, description, parent_id, created_at, created_by)
      VALUES ('grandchild', ?, '追加作業', '', ?, ?, ?)`).run(aiOwner.boardId, child, +due, aiOwner.agentId);
  });
  const cancel = (store: typeof db) =>
    cancelScheduledRun(store, aiOwner, parent.id, parent.version, parent.assignmentVersion, due);
  await assert.rejects(cancel(race.db), error => taskErrorStatus(error) === 409);
  assert.equal(race.wasFired(), true);
  assert.equal((await detail(db, aiOwner, parent.id)).status, "in_progress");
  assert.equal((await detail(db, aiOwner, child)).status, "pending");
  assert.equal((await detail(db, aiOwner, "grandchild")).status, "pending");
  assert.equal((await cancel(db)).cancelledSubtaskCount, 2);
  for (const id of [parent.id, child, "grandchild"]) {
    assert.equal((await detail(db, aiOwner, id)).status, "cancelled");
  }
});
