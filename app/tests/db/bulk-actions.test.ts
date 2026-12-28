import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { bulkUpdateTasks, MAX_BULK_TASK_IDS } from "../../src/server/tasks/bulk.ts";
import { resolveActor } from "../../src/server/tasks/identity.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  completeOwnTask,
  ownerTaskDetail,
  recordEvent,
  saveRequest,
} from "../../src/server/tasks/service.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";
import { saveProjectTag } from "../../src/server/tasks/tags.ts";

function setupFixture(t: import("node:test").TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, email TEXT, name TEXT);
    INSERT INTO user VALUES
      ('u_owner', 'owner@example.test', '所有者'),
      ('u_editor', 'editor@example.test', '編集者'),
      ('u_viewer', 'viewer@example.test', '閲覧者'),
      ('u_other', 'other@example.test', '他ユーザー');
  `);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  return { sqlite, db };
}

test("bulkUpdateTasks: AIキー拒否・件数上限・重複ID・アクション別入力検証を厳密に行う", async (t) => {
  const { sqlite, db } = setupFixture(t);
  const owner = await resolveActor(db, null, async () => "u_owner");
  sqlite
    .prepare("INSERT INTO agent(id,board_id,name,created_at) VALUES('a_owner',?,'担当AI',0)")
    .run(owner.boardId);
  const aiActor = { boardId: owner.boardId, agentId: "a_owner" };

  // AI key forbidden
  await assert.rejects(
    bulkUpdateTasks(db, aiActor, { action: "priority", taskIds: ["t1"], priority: "high" }),
    { status: 403 },
  );

  // Unknown action
  await assert.rejects(
    bulkUpdateTasks(db, owner, { action: "delete", taskIds: ["t1"] }),
    { status: 400 },
  );

  // Empty & >50 taskIds
  await assert.rejects(
    bulkUpdateTasks(db, owner, { action: "priority", taskIds: [], priority: "high" }),
    { status: 400 },
  );
  const tooMany = Array.from({ length: MAX_BULK_TASK_IDS + 1 }, (_, i) => `t_${i}`);
  await assert.rejects(
    bulkUpdateTasks(db, owner, { action: "priority", taskIds: tooMany, priority: "high" }),
    { status: 400 },
  );

  // Duplicate taskIds
  await assert.rejects(
    bulkUpdateTasks(db, owner, { action: "priority", taskIds: ["t1", "t1"], priority: "high" }),
    { status: 400 },
  );

  // Invalid priority & extra disallowed keys
  await assert.rejects(
    bulkUpdateTasks(db, owner, { action: "priority", taskIds: ["t1"], priority: "critical" }),
    { status: 400 },
  );
  await assert.rejects(
    bulkUpdateTasks(db, owner, {
      action: "priority",
      taskIds: ["t1"],
      priority: "high",
      projectId: null,
    }),
    { status: 400 },
  );

  // Assign validation
  await assert.rejects(
    bulkUpdateTasks(db, owner, { action: "assign", taskIds: ["t1"] }),
    { status: 400 },
  );
  await assert.rejects(
    bulkUpdateTasks(db, owner, {
      action: "assign",
      taskIds: ["t1"],
      agentId: "a_owner",
      assignedToOwner: true,
    }),
    { status: 400 },
  );

  // Tag validation
  await assert.rejects(
    bulkUpdateTasks(db, owner, { action: "tags", taskIds: ["t1"], tagMode: "add", tagIds: [] }),
    { status: 400 },
  );
  await assert.rejects(
    bulkUpdateTasks(db, owner, { action: "tags", taskIds: ["t1"], tagMode: "merge", tagIds: ["g1"] }),
    { status: 400 },
  );

  // Project validation
  await assert.rejects(
    bulkUpdateTasks(db, owner, { action: "project", taskIds: ["t1"] }),
    { status: 400 },
  );
});

test("シナリオ: 優先度・担当・タグ・プロジェクト・中止の一括操作と部分失敗・共有プロジェクト権限境界を検証する", async (t) => {
  const { sqlite, db } = setupFixture(t);
  const owner = await resolveActor(db, null, async () => "u_owner");
  const editor = await resolveActor(db, null, async () => "u_editor");
  const viewer = await resolveActor(db, null, async () => "u_viewer");
  const other = await resolveActor(db, null, async () => "u_other");

  sqlite
    .prepare("INSERT INTO agent(id,board_id,name,created_at) VALUES('a_owner',?,'担当AI',0)")
    .run(owner.boardId);
  sqlite
    .prepare("INSERT INTO agent(id,board_id,name,created_at) VALUES('a_second',?,'副担当AI',0)")
    .run(owner.boardId);
  const aiActor = { boardId: owner.boardId, agentId: "a_owner" };

  const proj = await saveProject(db, owner, { name: "製品開発", color: "#205bda" });
  const proj2 = await saveProject(db, owner, { name: "運用保守", color: "#09977d" });
  const tagA = await saveProjectTag(db, owner, proj.id, { name: "急ぎ", color: "#d14357" });
  const tagB = await saveProjectTag(db, owner, proj.id, { name: "確認", color: "#205bda" });

  // Share proj with editor & viewer
  const editInv = await createInviteLink(
    db,
    owner,
    proj.id,
    { role: "editor" },
    { origin: "https://taka.example.test" },
  );
  await acceptInviteToken(
    db,
    editor,
    { token: editInv.url.split("/invite/")[1]! },
    { email: "editor@example.test", emailVerified: true },
  );
  const viewInv = await createInviteLink(
    db,
    owner,
    proj.id,
    { role: "viewer" },
    { origin: "https://taka.example.test" },
  );
  await acceptInviteToken(
    db,
    viewer,
    { token: viewInv.url.split("/invite/")[1]! },
    { email: "viewer@example.test", emailVerified: true },
  );

  // Create tasks:
  // t1: pending in proj
  // t2: in_progress in proj
  // t3: completed (owner completed) in proj
  // t4: pending without project (personal)
  // t5: parent with incomplete subtask (cancel guard test)
  const t1 = await saveRequest(db, owner, {
    title: "未着手タスク1",
    description: "仕様確認",
    priority: "normal",
    projectId: proj.id,
    requestId: crypto.randomUUID(),
  });
  const t2 = await saveRequest(db, owner, {
    title: "進行中タスク2",
    description: "実装作業",
    priority: "normal",
    projectId: proj.id,
    assignedAgentId: "a_owner",
    requestId: crypto.randomUUID(),
  });
  await recordEvent(db, aiActor, t2.id, "claim", { version: t2.version });

  const t3 = await saveRequest(db, owner, {
    title: "完了済みタスク3",
    description: "確認完了",
    priority: "normal",
    projectId: proj.id,
    assignedToOwner: true,
    requestId: crypto.randomUUID(),
  });
  await completeOwnTask(db, owner, t3.id, {
    assignmentVersion: t3.assignmentVersion,
    message: "完了しました",
  });

  const t4 = await saveRequest(db, owner, {
    title: "プロジェクト未設定タスク4",
    description: "整理対象",
    priority: "low",
    requestId: crypto.randomUUID(),
  });

  const t5 = await saveRequest(db, owner, {
    title: "子持ち親タスク5",
    description: "親",
    priority: "normal",
    projectId: proj.id,
    requestId: crypto.randomUUID(),
  });
  await saveRequest(db, owner, {
    title: "未完了サブタスク",
    description: "子",
    priority: "normal",
    projectId: proj.id,
    parentId: t5.id,
    requestId: crypto.randomUUID(),
  });

  // 1. Bulk priority: pending + in_progress succeed, completed fails (partial failure)
  const prioRes = await bulkUpdateTasks(db, owner, {
    action: "priority",
    taskIds: [t1.id, t2.id, t3.id],
    priority: "high",
  });
  assert.equal(prioRes.total, 3);
  assert.equal(prioRes.succeeded, 2);
  assert.equal(prioRes.failed, 1);
  assert.equal(prioRes.results[0]?.ok, true);
  assert.equal(prioRes.results[1]?.ok, true);
  assert.equal(prioRes.results[2]?.ok, false);
  assert.equal(prioRes.results[2]?.status, 409);
  assert.equal((await ownerTaskDetail(db, owner, t1.id)).priority, "high");
  assert.equal((await ownerTaskDetail(db, owner, t2.id)).priority, "high");
  assert.equal((await ownerTaskDetail(db, owner, t3.id)).priority, "normal");

  // 2. Bulk tags: add -> remove -> replace, and task without project fails cleanly
  const tagAddRes = await bulkUpdateTasks(db, owner, {
    action: "tags",
    taskIds: [t1.id, t2.id, t4.id],
    tagMode: "add",
    tagIds: [tagA.id],
  });
  assert.equal(tagAddRes.succeeded, 2);
  assert.equal(tagAddRes.failed, 1);
  assert.equal(tagAddRes.results[2]?.status, 400);
  assert.deepEqual(
    ((await ownerTaskDetail(db, owner, t1.id)).tags ?? []).map((tag) => tag.id),
    [tagA.id],
  );

  // Add second tag then remove first
  const tagAdd2 = await bulkUpdateTasks(db, owner, {
    action: "tags",
    taskIds: [t1.id],
    tagMode: "add",
    tagIds: [tagB.id],
  });
  assert.equal(tagAdd2.succeeded, 1);
  assert.deepEqual(
    ((await ownerTaskDetail(db, owner, t1.id)).tags ?? []).map((tag) => tag.id).sort(),
    [tagA.id, tagB.id].sort(),
  );

  const tagRemove = await bulkUpdateTasks(db, owner, {
    action: "tags",
    taskIds: [t1.id],
    tagMode: "remove",
    tagIds: [tagA.id],
  });
  assert.equal(tagRemove.succeeded, 1);
  assert.deepEqual(
    ((await ownerTaskDetail(db, owner, t1.id)).tags ?? []).map((tag) => tag.id),
    [tagB.id],
  );

  // Replace with empty clears tags
  const tagClear = await bulkUpdateTasks(db, owner, {
    action: "tags",
    taskIds: [t1.id],
    tagMode: "replace",
    tagIds: [],
  });
  assert.equal(tagClear.succeeded, 1);
  assert.deepEqual((await ownerTaskDetail(db, owner, t1.id)).tags, []);

  // 3. Bulk assign: t1 succeeds, t2 (in_progress) fails with 409
  const assignRes = await bulkUpdateTasks(db, owner, {
    action: "assign",
    taskIds: [t1.id, t2.id],
    agentId: "a_second",
  });
  assert.equal(assignRes.succeeded, 1);
  assert.equal(assignRes.failed, 1);
  assert.equal(assignRes.results[1]?.status, 409);
  assert.equal((await ownerTaskDetail(db, owner, t1.id)).assignedAgentId, "a_second");

  // 4. Shared project boundaries:
  // - editor can update priority & self-assign on shared task t1
  const editorPrio = await bulkUpdateTasks(db, editor, {
    action: "priority",
    taskIds: [t1.id],
    priority: "low",
  });
  assert.equal(editorPrio.succeeded, 1);
  assert.equal((await ownerTaskDetail(db, owner, t1.id)).priority, "low");

  const editorSelfAssign = await bulkUpdateTasks(db, editor, {
    action: "assign",
    taskIds: [t1.id],
    assignedToOwner: true,
  });
  assert.equal(editorSelfAssign.succeeded, 1);
  assert.equal((await ownerTaskDetail(db, owner, t1.id)).assignedUserId, "u_editor");

  // - viewer gets 403 on shared task t1, while viewer's own task succeeds in the same bulk call
  const viewerOwn = await saveRequest(db, viewer, {
    title: "閲覧者の個人タスク",
    description: "自分のタスク",
    priority: "normal",
    requestId: crypto.randomUUID(),
  });
  const viewerMixed = await bulkUpdateTasks(db, viewer, {
    action: "priority",
    taskIds: [t1.id, viewerOwn.id],
    priority: "high",
  });
  assert.equal(viewerMixed.succeeded, 1);
  assert.equal(viewerMixed.failed, 1);
  assert.equal(viewerMixed.results[0]?.ok, false);
  assert.equal(viewerMixed.results[0]?.status, 403);
  assert.equal(viewerMixed.results[1]?.ok, true);

  // - non-member gets 404
  const otherRes = await bulkUpdateTasks(db, other, {
    action: "priority",
    taskIds: [t1.id],
    priority: "high",
  });
  assert.equal(otherRes.succeeded, 0);
  assert.equal(otherRes.failed, 1);
  assert.equal(otherRes.results[0]?.status, 404);

  // 5. Bulk project move: t4 (pending) moves to proj2, t2 (in_progress) fails with 409
  const moveRes = await bulkUpdateTasks(db, owner, {
    action: "project",
    taskIds: [t4.id, t2.id],
    projectId: proj2.id,
  });
  assert.equal(moveRes.succeeded, 1);
  assert.equal(moveRes.failed, 1);
  assert.equal((await ownerTaskDetail(db, owner, t4.id)).projectId, proj2.id);

  // 6. Bulk cancel: t4 succeeds, t3 (completed) & t5 (parent with open subtask) fail with 409
  const cancelRes = await bulkUpdateTasks(db, owner, {
    action: "cancel",
    taskIds: [t4.id, t3.id, t5.id],
  });
  assert.equal(cancelRes.succeeded, 1);
  assert.equal(cancelRes.failed, 2);
  assert.equal(cancelRes.results[0]?.ok, true);
  assert.equal(cancelRes.results[1]?.status, 409);
  assert.equal(cancelRes.results[2]?.status, 409);
  assert.equal((await ownerTaskDetail(db, owner, t4.id)).status, "cancelled");

  // Cancelled task cannot have priority changed afterward
  const afterCancelPrio = await bulkUpdateTasks(db, owner, {
    action: "priority",
    taskIds: [t4.id],
    priority: "high",
  });
  assert.equal(afterCancelPrio.succeeded, 0);
  assert.equal(afterCancelPrio.failed, 1);
  assert.equal(afterCancelPrio.results[0]?.status, 409);

  // AI-completed task cannot have priority changed
  const t2Latest = await ownerTaskDetail(db, owner, t2.id);
  await recordEvent(db, aiActor, t2.id, "complete", {
    version: t2Latest.version,
    message: "実装完了しました",
  });
  const afterAiCompletePrio = await bulkUpdateTasks(db, owner, {
    action: "priority",
    taskIds: [t2.id],
    priority: "low",
  });
  assert.equal(afterAiCompletePrio.succeeded, 0);
  assert.equal(afterAiCompletePrio.failed, 1);
  assert.equal(afterAiCompletePrio.results[0]?.status, 409);
});

test("bulkUpdateTasks: タグ追加で10件上限を超える場合は失敗し、既存のタグを壊さない", async (t) => {
  const { db } = setupFixture(t);
  const owner = await resolveActor(db, null, async () => "u_owner");
  const proj = await saveProject(db, owner, { name: "タグ上限確認", color: "#205bda" });
  const tagIds: string[] = [];
  for (let i = 1; i <= 11; i++) {
    const tag = await saveProjectTag(db, owner, proj.id, {
      name: `タグ${i}`,
      color: "#205bda",
    });
    tagIds.push(tag.id);
  }
  const created = await saveRequest(db, owner, {
    title: "大量タグ確認タスク",
    description: "上限テスト",
    priority: "normal",
    projectId: proj.id,
    tagIds: tagIds.slice(0, 10),
    requestId: crypto.randomUUID(),
  });
  const overflow = await bulkUpdateTasks(db, owner, {
    action: "tags",
    taskIds: [created.id],
    tagMode: "add",
    tagIds: [tagIds[10]!],
  });
  assert.equal(overflow.succeeded, 0);
  assert.equal(overflow.failed, 1);
  assert.equal(overflow.results[0]?.status, 400);
  assert.equal(((await ownerTaskDetail(db, owner, created.id)).tags ?? []).length, 10);
});

test("bulkUpdateTasks: 共有プロジェクトの権限降格（editor→viewer）が直前に起きても原子的SQLガードで優先度更新を拒否する", async (t) => {
  const { sqlite, db } = setupFixture(t);
  const owner = await resolveActor(db, null, async () => "u_owner");
  const editor = await resolveActor(db, null, async () => "u_editor");
  const proj = await saveProject(db, owner, { name: "TOCTOU検証", color: "#205bda" });
  const inv = await createInviteLink(
    db,
    owner,
    proj.id,
    { role: "editor" },
    { origin: "https://taka.example.test" },
  );
  await acceptInviteToken(
    db,
    editor,
    { token: inv.url.split("/invite/")[1]! },
    { email: "editor@example.test", emailVerified: true },
  );
  const created = await saveRequest(db, owner, {
    title: "権限降格競合タスク",
    description: "TOCTOU",
    priority: "normal",
    projectId: proj.id,
    requestId: crypto.randomUUID(),
  });

  // Simulate role downgrade happening right after resolveTaskAccess and right before UPDATE
  let downgraded = false;
  const origUpdate = db.update.bind(db);
  const racingDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "update") {
        return (...args: Parameters<typeof db.update>) => {
          if (!downgraded) {
            downgraded = true;
            sqlite
              .prepare("UPDATE project_member SET role = 'viewer' WHERE project_id = ? AND user_id = ?")
              .run(proj.id, "u_editor");
          }
          return origUpdate(...args);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });

  const res = await bulkUpdateTasks(racingDb, editor, {
    action: "priority",
    taskIds: [created.id],
    priority: "urgent",
  });
  assert.equal(res.succeeded, 0);
  assert.equal(res.failed, 1);
  assert.equal(res.results[0]?.status, 403);
  assert.equal((await ownerTaskDetail(db, owner, created.id)).priority, "normal");
});
