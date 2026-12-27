import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import {
  listAttachments,
  readAttachment,
  saveAttachment,
} from "../../src/server/attachments/service.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { manageSchedule, saveSchedule } from "../../src/server/schedules/service.ts";
import { saveDuplicate } from "../../src/server/tasks/duplicates.ts";
import { decideFollowup, proposeFollowup } from "../../src/server/tasks/followups.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  boardSnapshot,
  completeOwnTask,
  controlTask,
  detail,
  ownerTaskDetail,
  recordEvent,
  saveRequest,
  writeTask,
} from "../../src/server/tasks/service.ts";
import { acceptInviteToken, createInviteLink, updateMemberRole } from "../../src/server/tasks/sharing.ts";
import { saveProjectTag } from "../../src/server/tasks/tags.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";

const ownerA = { boardId: "b1", userId: "u1" };
const userEditor = { boardId: "b2", userId: "u2" };
const userAdmin = { boardId: "b3", userId: "u3" };
const userViewer = { boardId: "b4", userId: "u4" };
const userOutsider = { boardId: "b5", userId: "u5" };
const aiA1 = { boardId: "b1", agentId: "a1" };
const aiB = { boardId: "b2", agentId: "a_b" };
const aiD = { boardId: "b4", agentId: "a_d" };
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
    INSERT INTO board_plan(board_id,plan_id,updated_at) VALUES('b1','pro',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES
      ('a1','b1','AI-A1',0),
      ('a2','b1','AI-A2',0),
      ('a_b','b2','AI-B',0),
      ('a_c','b3','AI-C',0),
      ('a_d','b4','AI-D',0);
  `);
  const db = localDatabase(sqlite);
  return { sqlite, db };
}

async function joinWithRole(
  db: ReturnType<typeof localDatabase>,
  owner: { boardId: string; userId: string },
  projectId: string,
  actor: { boardId: string; userId: string },
  email: string,
  role: "admin" | "editor" | "viewer",
) {
  const link = await createInviteLink(db, owner, projectId, { role }, { origin: ORIGIN });
  const token = link.url.split("/invite/")[1]!;
  await acceptInviteToken(db, actor, { token }, { email, emailVerified: true });
}

test("編集者・管理者が自ボードの未着手タスクを編集して共有プロジェクトへ紐付け・移動できる（担当・添付・リンク・ワークフロー引き継ぎ）", async (t) => {
  const { db, sqlite } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "共同開発", color: "#205bda" });
  const privateProjA = await saveProject(db, ownerA, { name: "非公開A", color: "#64748b" });
  const ownProjB = await saveProject(db, userEditor, { name: "個人B", color: "#197a4b" });
  await joinWithRole(db, ownerA, sharedProj.id, userEditor, "bob@example.test", "editor");
  await joinWithRole(db, ownerA, sharedProj.id, userAdmin, "carol@example.test", "admin");
  await joinWithRole(db, ownerA, sharedProj.id, userViewer, "dave@example.test", "viewer");

  const sharedPre = await writeTask(db, aiA1, { title: "共有先行タスク", projectId: sharedProj.id });
  const privateTaskA = await writeTask(db, aiA1, { title: "非公開Aタスク", projectId: privateProjA.id });

  // 1. Editor moves an unclassified own-board task (with own-board parent/dep cleared and replaced by shared dep)
  const ownPreB = await saveRequest(db, userEditor, {
    title: "個人先行",
    requestId: randomUUID(),
  });
  const ownTask = await saveRequest(db, userEditor, {
    title: "タグなしタスク",
    description: "あとから共有プロジェクトに紐付けたい",
    dependencyIds: [ownPreB.id],
    requestId: randomUUID(),
  });

  // Omitting dependencyIds while own-board dep exists must fail with 400
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: ownTask.requestUpdatedAt!.getTime(),
        },
        ownTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 400,
  );

  // Specifying private A task as dependency on migration must fail with 400
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          dependencyIds: [privateTaskA.id],
          requestVersion: ownTask.requestUpdatedAt!.getTime(),
        },
        ownTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 400,
  );

  // Replace with shared project dependency and migrate
  const moved = await saveRequest(
    db,
    userEditor,
    {
      title: "共有へ移動したタスク",
      description: "あとから共有プロジェクトに紐付けたい",
      projectId: sharedProj.id,
      parentId: null,
      dependencyIds: [sharedPre.id],
      requestVersion: ownTask.requestUpdatedAt!.getTime(),
    },
    ownTask.id,
  );
  assert.equal(moved.id, ownTask.id);
  assert.equal(moved.projectId, sharedProj.id);
  assert.equal(moved.sharedProject, true);
  assert.deepEqual(moved.dependencyIds, [sharedPre.id]);

  // Verify DB board ownership moved to b1 and requested_by_user_id = u2
  const dbRow = sqlite
    .prepare("SELECT board_id, project_id, requested_by_user_id FROM task WHERE id = ?")
    .get(ownTask.id) as { board_id: string; project_id: string; requested_by_user_id: string };
  assert.equal(dbRow.board_id, "b1");
  assert.equal(dbRow.project_id, sharedProj.id);
  assert.equal(dbRow.requested_by_user_id, "u2");

  // Owner A and Editor B both see the task with b1's allocated task number
  const detailA = await ownerTaskDetail(db, ownerA, ownTask.id);
  assert.equal(detailA.title, "共有へ移動したタスク");
  assert.equal(detailA.projectId, sharedProj.id);
  const snapB = await boardSnapshot(db, userEditor);
  const snapTaskB = snapB.tasks.find((item) => item.id === ownTask.id);
  assert.ok(snapTaskB);
  assert.equal(snapTaskB.sharedProject, true);
  assert.equal(snapTaskB.projectId, sharedProj.id);

  // 2. Self-assigned own task -> keeps Bob as assigned member on shared project & Bob can complete it
  const selfTask = await saveRequest(db, userEditor, {
    title: "自分担当タスク",
    projectId: ownProjB.id,
    assignedToOwner: true,
    requestId: randomUUID(),
  });
  const movedSelf = await saveRequest(
    db,
    userEditor,
    {
      projectId: sharedProj.id,
      requestVersion: selfTask.requestUpdatedAt!.getTime(),
    },
    selfTask.id,
  );
  assert.equal(movedSelf.assignedToOwner, true);
  assert.equal(movedSelf.assignedUserId, "u2");
  assert.equal(movedSelf.assignedToMe, true);
  const completedSelf = await completeOwnTask(db, userEditor, movedSelf.id, {
    assignmentVersion: movedSelf.assignmentVersion,
    message: "移動後に完了",
  });
  assert.equal(completedSelf.status, "completed");

  // 3. Task reserved for Bob's own native AI -> converts to proxy agent on shared project and Bob's AI can claim
  const aiReservedTask = await saveRequest(db, userEditor, {
    title: "自分のAI担当タスク",
    assignedAgentId: "a_b",
    requestId: randomUUID(),
  });
  const movedAiTask = await saveRequest(
    db,
    userEditor,
    {
      projectId: sharedProj.id,
      requestVersion: aiReservedTask.requestUpdatedAt!.getTime(),
    },
    aiReservedTask.id,
  );
  assert.equal(movedAiTask.assignedAgentId, `proxy:${sharedProj.id}:a_b`);
  const claimedByB = await recordEvent(db, aiB, movedAiTask.id, "claim", { assignedOnly: true });
  assert.equal(claimedByB.status, "in_progress");

  // 4. Task assigned to a member who is NOT part of target shared project -> cleared to unassigned
  await joinWithRole(db, userEditor, ownProjB.id, userOutsider, "eve@example.test", "editor");
  const outsiderTask = await saveRequest(db, userEditor, {
    title: "別プロジェクトメンバー担当",
    projectId: ownProjB.id,
    assignedToOwner: true,
    assignedUserId: "u5",
    requestId: randomUUID(),
  });
  const movedOutsiderTask = await saveRequest(
    db,
    userEditor,
    {
      projectId: sharedProj.id,
      requestVersion: outsiderTask.requestUpdatedAt!.getTime(),
    },
    outsiderTask.id,
  );
  assert.equal(movedOutsiderTask.assignedToOwner, false);
  assert.equal(movedOutsiderTask.assignedUserId, null);
  assert.equal(movedOutsiderTask.assignedAgentId, null);

  // 5. Attachment migration (both R2 object_key and inline preview) + cleanup table remains empty
  const bucket = memoryBucket();
  const attachedTask = await saveRequest(db, userEditor, {
    title: "画像付きタスク",
    quickText: "ハヤテ相当のざっくり依頼",
    requestId: randomUUID(),
  });
  const req = new Request(`${ORIGIN}/api/tasks/${attachedTask.id}/attachments`, {
    method: "POST",
    headers: {
      "content-type": "image/png",
      "x-attachment-name": "screen.png",
      "x-attachment-share": "assigned",
    },
    body: SAMPLE_PNG,
  });
  const savedAtt = await saveAttachment(db, userEditor, attachedTask.id, req, bucket);
  const inlinePreview = SAMPLE_PNG.toString("base64");
  const inlineAttId = randomUUID();
  sqlite
    .prepare(
      `INSERT INTO task_attachment(id,board_id,task_id,shared,delete_only,name,media,size,preview,object_key,sha256,migrate_after)
       VALUES(?,?,?,1,0,'inline.png','image/png',?,?,NULL,NULL,0)`,
    )
    .run(inlineAttId, "b2", attachedTask.id, SAMPLE_PNG.length, inlinePreview);
  const movedAttached = await saveRequest(
    db,
    userEditor,
    {
      projectId: sharedProj.id,
      requestVersion: attachedTask.requestUpdatedAt!.getTime(),
    },
    attachedTask.id,
  );
  assert.equal(movedAttached.projectId, sharedProj.id);
  assert.equal(movedAttached.quickProjectLocked, true);
  const attListA = await listAttachments(db, ownerA, movedAttached.id, null);
  assert.equal(attListA.attachments.length, 2);
  assert.ok(attListA.attachments.some((a) => a.id === savedAtt.id));
  assert.ok(attListA.attachments.some((a) => a.id === inlineAttId));
  const readA = await readAttachment(db, ownerA, movedAttached.id, savedAtt.id, bucket);
  assert.equal(readA.bytes.length, savedAtt.size);
  const readInlineA = await readAttachment(db, ownerA, movedAttached.id, inlineAttId, bucket);
  assert.equal(readInlineA.bytes.length, SAMPLE_PNG.length);
  const cleanupRows = sqlite.prepare("SELECT * FROM attachment_cleanup").all();
  assert.equal(cleanupRows.length, 0);

  // 6. Workflow handling: own-board step agent rejected if omitted, allowed when updated to shared board AI or inherited
  const wfTask = await saveRequest(db, userEditor, {
    title: "ワークフロー付き",
    workflow: { steps: ["設計", "実装"], step_agent_ids: ["a_b", null] },
    requestId: randomUUID(),
  });
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: wfTask.requestUpdatedAt!.getTime(),
        },
        wfTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 400,
  );
  const movedWf = await saveRequest(
    db,
    userEditor,
    {
      projectId: sharedProj.id,
      workflow: { steps: ["設計", "実装"], step_agent_ids: ["a1", null] },
      requestVersion: wfTask.requestUpdatedAt!.getTime(),
    },
    wfTask.id,
  );
  assert.deepEqual(movedWf.workflow?.step_agent_ids, ["a1", null]);

  // 7. Admin can also migrate an own-board task into shared project
  const adminTask = await saveRequest(db, userAdmin, {
    title: "管理者の未分類タスク",
    requestId: randomUUID(),
  });
  const movedAdmin = await saveRequest(
    db,
    userAdmin,
    {
      projectId: sharedProj.id,
      requestVersion: adminTask.requestUpdatedAt!.getTime(),
    },
    adminTask.id,
  );
  assert.equal(movedAdmin.projectId, sharedProj.id);
  assert.equal(movedAdmin.sharedProject, true);
});

test("権限境界・参照整合性・保存容量上限・同時降格(TOCTOU)の拒否を検証する", async (t) => {
  const { db, sqlite } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "境界検証", color: "#205bda" });
  const privateProjA = await saveProject(db, ownerA, { name: "非公開", color: "#64748b" });
  await joinWithRole(db, ownerA, sharedProj.id, userEditor, "bob@example.test", "editor");
  await joinWithRole(db, ownerA, sharedProj.id, userViewer, "dave@example.test", "viewer");

  // 1. Viewer cannot migrate own-board task into shared project (403, even before requestVersion validation)
  const viewerTask = await saveRequest(db, userViewer, {
    title: "閲覧者のタスク",
    requestId: randomUUID(),
  });
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userViewer,
        {
          projectId: sharedProj.id,
          requestVersion: viewerTask.requestUpdatedAt!.getTime(),
        },
        viewerTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userViewer,
        {
          projectId: sharedProj.id,
          requestVersion: -1,
        },
        viewerTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 403,
  );

  // 2. Non-accessible private project returns 404 (no existence leak)
  const editorTask = await saveRequest(db, userEditor, {
    title: "編集者のタスク",
    requestId: randomUUID(),
  });
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: privateProjA.id,
          requestVersion: editorTask.requestUpdatedAt!.getTime(),
        },
        editorTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 404,
  );

  // 3. Task with subtask on own board -> 409
  const parentOwn = await saveRequest(db, userEditor, {
    title: "子持ちタスク",
    requestId: randomUUID(),
  });
  await saveRequest(db, userEditor, {
    title: "子タスク",
    parentId: parentOwn.id,
    requestId: randomUUID(),
  });
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: parentOwn.requestUpdatedAt!.getTime(),
        },
        parentOwn.id,
      ),
    (err) => err instanceof TaskError && err.status === 409 && /サブタスクがある/.test(err.message),
  );

  // 4. Task referenced as dependency by another own-board task -> 409
  const depTarget = await saveRequest(db, userEditor, {
    title: "先行されているタスク",
    requestId: randomUUID(),
  });
  await saveRequest(db, userEditor, {
    title: "後続タスク",
    dependencyIds: [depTarget.id],
    requestId: randomUUID(),
  });
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: depTarget.requestUpdatedAt!.getTime(),
        },
        depTarget.id,
      ),
    (err) =>
      err instanceof TaskError && err.status === 409 && /他のタスクの先行タスク/.test(err.message),
  );

  // 5. Task in duplicate group -> 409 until detached, then retry succeeds
  const repOwn = await saveRequest(db, userEditor, {
    title: "代表タスク",
    requestId: randomUUID(),
  });
  const dupOwn = await saveRequest(db, userEditor, {
    title: "重複タスク",
    requestId: randomUUID(),
  });
  await saveDuplicate(db, userEditor, dupOwn.id, { representativeId: repOwn.id, version: 0 });
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: dupOwn.requestUpdatedAt!.getTime(),
        },
        dupOwn.id,
      ),
    (err) =>
      err instanceof TaskError && err.status === 409 && /同じ作業のまとめ/.test(err.message),
  );
  await saveDuplicate(db, userEditor, dupOwn.id, { representativeId: null, version: 1 });
  const movedAfterDetach = await saveRequest(
    db,
    userEditor,
    {
      projectId: sharedProj.id,
      requestVersion: dupOwn.requestUpdatedAt!.getTime(),
    },
    dupOwn.id,
  );
  assert.equal(movedAfterDetach.projectId, sharedProj.id);

  // 6. Task created from retry or followup -> 409
  const cancelledOwn = await saveRequest(db, userEditor, {
    title: "中止するタスク",
    requestId: randomUUID(),
  });
  await controlTask(db, userEditor, cancelledOwn.id, "cancel", { version: 0 });
  const retriedOwn = await controlTask(db, userEditor, cancelledOwn.id, "retry", { version: 0 });
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: retriedOwn.requestUpdatedAt!.getTime(),
        },
        retriedOwn.id,
      ),
    (err) => err instanceof TaskError && err.status === 409 && /再実行の履歴/.test(err.message),
  );

  const srcForFollowup = await writeTask(db, aiB, { title: "フォローアップ元" });
  await recordEvent(db, aiB, srcForFollowup.id, "claim", { assignedOnly: false });
  const fp = await proposeFollowup(db, aiB, srcForFollowup.id, {
    title: "フォローアップ案",
    description: "次の作業",
    reason: "必要",
  });
  const approvedFp = await decideFollowup(db, userEditor, srcForFollowup.id, fp.id, {
    decision: "approve",
  });
  const fpTask = await detail(db, userEditor, approvedFp.createdTaskId!);
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: fpTask.requestUpdatedAt!.getTime(),
        },
        fpTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 409 && /提案から作成された/.test(err.message),
  );

  // 7. Task referenced by own-board schedule depends_on -> 409
  const schedDepTask = await saveRequest(db, userEditor, {
    title: "定期予定の先行タスク",
    requestId: randomUUID(),
  });
  await manageSchedule(db, userEditor, {
    title: "個人定期予定",
    agentId: "a_b",
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
    brief: { goal: "確認", work: "確認", done: "完了" },
    workflow: { overlap: "parallel", steps: [], depends_on: [schedDepTask.id] },
  });
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: schedDepTask.requestUpdatedAt!.getTime(),
        },
        schedDepTask.id,
      ),
    (err) =>
      err instanceof TaskError && err.status === 409 && /定期予定の先行タスク/.test(err.message),
  );

  // 8. Owner board attachment storage limit exceeded -> 413 and original task/attachment stays intact
  sqlite.prepare("UPDATE board_plan SET plan_id = 'free' WHERE board_id = 'b1'").run();
  const freeSeed = await writeTask(db, aiA1, { title: "容量消費", projectId: sharedProj.id });
  // Free plan attachment storage limit is 50 MiB (50 * 1024 * 1024). Seed 100 x 524,288B = 50 MiB.
  for (let i = 0; i < 100; i++) {
    const key = `attachments/fill-${i}`;
    sqlite
      .prepare("INSERT INTO attachment_cleanup(object_key, staged, due_at) VALUES(?, 1, 0)")
      .run(key);
    sqlite
      .prepare(
        `INSERT INTO task_attachment(id,board_id,task_id,shared,delete_only,name,media,size,preview,object_key,sha256,migrate_after)
         VALUES(?,?,?,0,0,'fill.png','image/png',524288,NULL,?,?,0)`,
      )
      .run(`fill-${i}`, "b1", freeSeed.id, key, "a".repeat(64));
  }
  const bucket = memoryBucket();
  const attTask = await saveRequest(db, userEditor, {
    title: "容量超過テスト",
    requestId: randomUUID(),
  });
  await saveAttachment(
    db,
    userEditor,
    attTask.id,
    new Request(`${ORIGIN}/api/tasks/${attTask.id}/attachments`, {
      method: "POST",
      headers: { "content-type": "image/png", "x-attachment-name": "tiny.png" },
      body: SAMPLE_PNG,
    }),
    bucket,
  );
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: attTask.requestUpdatedAt!.getTime(),
        },
        attTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 413,
  );
  // Original task & attachment remain untouched on b2
  const stillOwn = sqlite.prepare("SELECT board_id FROM task WHERE id = ?").get(attTask.id) as {
    board_id: string;
  };
  assert.equal(stillOwn.board_id, "b2");
  assert.equal((await listAttachments(db, userEditor, attTask.id, null)).attachments.length, 1);

  // 9. Concurrent demotion race (TOCTOU) right before DELETE FROM task is blocked atomically (403)
  const rawPrepare = sqlite.prepare.bind(sqlite);
  let demoteOnDelete = true;
  const raceSqlite = new Proxy(sqlite, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (sqlText: string) => {
          if (demoteOnDelete && /delete from [`"]task[`"]/i.test(sqlText)) {
            demoteOnDelete = false;
            rawPrepare("UPDATE project_member SET role = 'viewer' WHERE project_id = ? AND user_id = ?").run(
              sharedProj.id,
              "u2",
            );
          }
          return rawPrepare(sqlText);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const raceDb = localDatabase(raceSqlite);
  await assert.rejects(
    () =>
      saveRequest(
        raceDb,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: editorTask.requestUpdatedAt!.getTime(),
        },
        editorTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 403,
  );
  const raceStillOwn = rawPrepare("SELECT board_id, project_id FROM task WHERE id = ?").get(
    editorTask.id,
  ) as { board_id: string; project_id: string | null };
  assert.equal(raceStillOwn.board_id, "b2");
  assert.equal(raceStillOwn.project_id, null);

  // 10. Direct demoted editor call also rejected with 403
  await updateMemberRole(db, ownerA, sharedProj.id, "u2", { role: "editor" });
  await updateMemberRole(db, ownerA, sharedProj.id, "u2", { role: "viewer" });
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: editorTask.requestUpdatedAt!.getTime(),
        },
        editorTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 403,
  );
});

test("MCP(AI) update_task での自ボード未着手タスクの共有プロジェクト紐付け・移動と、既存定期予定の共有プロジェクト変更拒否(403)を検証する", async (t) => {
  const { db, sqlite } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "MCP共同", color: "#205bda" });
  const privateProjA = await saveProject(db, ownerA, { name: "非公開", color: "#64748b" });
  await joinWithRole(db, ownerA, sharedProj.id, userEditor, "bob@example.test", "editor");
  await joinWithRole(db, ownerA, sharedProj.id, userViewer, "dave@example.test", "viewer");

  // 1. Editor AI migrates own-board pending task via writeTask (MCP update_task)
  const ownAiTask = await writeTask(db, aiB, {
    title: "AIが個人ボードに作ったタスク",
    description: "後から共有プロジェクトへ紐付け",
  });
  const movedAi = await writeTask(
    db,
    aiB,
    {
      title: "AIが共有プロジェクトへ移動したタスク",
      projectId: sharedProj.id,
    },
    ownAiTask.id,
  );
  assert.equal(movedAi.id, ownAiTask.id);
  assert.equal(movedAi.projectId, sharedProj.id);
  assert.equal(movedAi.sharedProject, true);
  assert.equal(movedAi.createdBy, `proxy:${sharedProj.id}:a_b`);
  // Editor AI can immediately claim & complete the migrated task
  const claimed = await recordEvent(db, aiB, movedAi.id, "claim", { assignedOnly: false });
  assert.equal(claimed.status, "in_progress");
  const ownerView = await ownerTaskDetail(db, ownerA, movedAi.id);
  assert.equal(ownerView.status, "in_progress");

  // 2. In-progress own-board task cannot be moved to shared project via writeTask (409, before allocating proxy agent)
  const freshShared = await saveProject(db, ownerA, { name: "MCP新規共有", color: "#197a4b" });
  await joinWithRole(db, ownerA, freshShared.id, userEditor, "bob@example.test", "editor");
  const startedOwn = await writeTask(db, aiB, { title: "着手済みタスク" });
  await recordEvent(db, aiB, startedOwn.id, "claim", { assignedOnly: false });
  await assert.rejects(
    () => writeTask(db, aiB, { projectId: freshShared.id }, startedOwn.id),
    (err) => err instanceof TaskError && err.status === 409 && /着手済みまたは終了済み/.test(err.message),
  );
  const proxyCreatedOnFail = sqlite
    .prepare("SELECT id FROM agent WHERE id = ?")
    .get(`proxy:${freshShared.id}:a_b`);
  assert.equal(proxyCreatedOnFail, undefined);

  // 3. Viewer AI cannot migrate own-board task into shared project (403, even on an in-progress task)
  const viewerAiTask = await writeTask(db, aiD, { title: "閲覧者AIタスク" });
  await assert.rejects(
    () => writeTask(db, aiD, { projectId: sharedProj.id }, viewerAiTask.id),
    (err) => err instanceof TaskError && err.status === 403,
  );
  await recordEvent(db, aiD, viewerAiTask.id, "claim", { assignedOnly: false });
  await assert.rejects(
    () => writeTask(db, aiD, { projectId: sharedProj.id }, viewerAiTask.id),
    (err) => err instanceof TaskError && err.status === 403,
  );

  // 4. Unaccessible private project returns 404
  const anotherOwn = await writeTask(db, aiB, { title: "未公開テスト" });
  await assert.rejects(
    () => writeTask(db, aiB, { projectId: privateProjA.id }, anotherOwn.id),
    (err) => err instanceof TaskError && err.status === 404,
  );

  // 5. Existing own-board schedule cannot be moved to shared project via Web or MCP (403), private returns 404
  const ownSched = await manageSchedule(db, userEditor, {
    title: "既存の個人定期予定",
    agentId: "a_b",
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
    brief: { goal: "確認", work: "確認", done: "完了" },
  });
  await assert.rejects(
    () =>
      manageSchedule(
        db,
        userEditor,
        {
          schedule_id: ownSched.id,
          version: ownSched.version,
          project_id: sharedProj.id,
        },
        new Date(ownSched.version + 1000),
      ),
    (err) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      saveSchedule(
        db,
        aiB,
        {
          schedule_id: ownSched.id,
          version: ownSched.version,
          project_id: sharedProj.id,
        },
        new Date(ownSched.version + 1000),
      ),
    (err) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      saveSchedule(
        db,
        aiB,
        {
          schedule_id: ownSched.id,
          version: ownSched.version,
          project_id: privateProjA.id,
        },
        new Date(ownSched.version + 1000),
      ),
    (err) => err instanceof TaskError && err.status === 404,
  );

  // Confirm DB integrity: migrated task is only on b1, not b2
  const rowsInB2 = sqlite.prepare("SELECT id FROM task WHERE board_id = 'b2' AND id = ?").all(ownAiTask.id);
  assert.equal(rowsInB2.length, 0);

  // 6. Concurrent storage limit TOCTOU race right before DELETE FROM task rejects with 413
  sqlite.prepare("DELETE FROM board_plan WHERE board_id = 'b1'").run();
  const raceSeed = await saveRequest(db, ownerA, {
    title: "容量充填用ベース",
    projectId: sharedProj.id,
    requestId: randomUUID(),
  });
  // Fill 99 * 512 KiB = 49.5 MiB (still below 50 MiB so pre-check passes for a 70B PNG)
  for (let i = 0; i < 99; i++) {
    const key = `attachments/race-fill-${i}`;
    sqlite
      .prepare("INSERT INTO attachment_cleanup(object_key, staged, due_at) VALUES(?, 1, 0)")
      .run(key);
    sqlite
      .prepare(
        `INSERT INTO task_attachment(id,board_id,task_id,shared,delete_only,name,media,size,preview,object_key,sha256,migrate_after)
         VALUES(?,?,?,0,0,'fill.png','image/png',524288,NULL,?,?,0)`,
      )
      .run(`race-fill-${i}`, "b1", raceSeed.id, key, "b".repeat(64));
  }
  const bucket = memoryBucket();
  const raceAttTask = await saveRequest(db, userEditor, {
    title: "容量TOCTOUタスク",
    requestId: randomUUID(),
  });
  await saveAttachment(
    db,
    userEditor,
    raceAttTask.id,
    new Request(`${ORIGIN}/api/tasks/${raceAttTask.id}/attachments`, {
      method: "POST",
      headers: { "content-type": "image/png", "x-attachment-name": "tiny.png" },
      body: SAMPLE_PNG,
    }),
    bucket,
  );
  const rawPrepare = sqlite.prepare.bind(sqlite);
  let fillFinalBlock = true;
  const storageRaceSqlite = new Proxy(sqlite, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (sqlText: string) => {
          if (fillFinalBlock && /delete from [`"]task[`"]/i.test(sqlText)) {
            fillFinalBlock = false;
            const key = "attachments/race-fill-final";
            rawPrepare("INSERT INTO attachment_cleanup(object_key, staged, due_at) VALUES(?, 1, 0)").run(key);
            rawPrepare(
              `INSERT INTO task_attachment(id,board_id,task_id,shared,delete_only,name,media,size,preview,object_key,sha256,migrate_after)
               VALUES(?,?,?,0,0,'fill.png','image/png',524288,NULL,?,?,0)`,
            ).run("race-fill-final", "b1", raceSeed.id, key, "c".repeat(64));
          }
          return rawPrepare(sqlText);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await assert.rejects(
    () =>
      saveRequest(
        localDatabase(storageRaceSqlite),
        userEditor,
        {
          projectId: sharedProj.id,
          requestVersion: raceAttTask.requestUpdatedAt!.getTime(),
        },
        raceAttTask.id,
      ),
    (err) => err instanceof TaskError && err.status === 413,
  );
  const raceAttStillOwn = rawPrepare("SELECT board_id FROM task WHERE id = ?").get(raceAttTask.id) as {
    board_id: string;
  };
  assert.equal(raceAttStillOwn.board_id, "b2");

  // 7. Concurrent MCP agent demotion TOCTOU race right before DELETE FROM task rejects with 403
  const raceMcpTask = await writeTask(db, aiB, { title: "MCP権限TOCTOUタスク" });
  let demoteMcpOnDelete = true;
  const mcpRaceSqlite = new Proxy(sqlite, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (sqlText: string) => {
          if (demoteMcpOnDelete && /delete from [`"]task[`"]/i.test(sqlText)) {
            demoteMcpOnDelete = false;
            rawPrepare("UPDATE project_member SET role = 'viewer' WHERE project_id = ? AND user_id = ?").run(
              sharedProj.id,
              "u2",
            );
          }
          return rawPrepare(sqlText);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await assert.rejects(
    () => writeTask(localDatabase(mcpRaceSqlite), aiB, { projectId: sharedProj.id }, raceMcpTask.id),
    (err) => err instanceof TaskError && err.status === 403,
  );
  const raceMcpStillOwn = rawPrepare("SELECT board_id FROM task WHERE id = ?").get(raceMcpTask.id) as {
    board_id: string;
  };
  assert.equal(raceMcpStillOwn.board_id, "b2");
});

test("UI 契約: 個人親のサブタスク追加と既存個人定期予定の編集では共有プロジェクトを候補から除外する", () => {
  const requestsJs = readFileSync(new URL("../../public/live/requests.js", import.meta.url), "utf8");
  const planEditorJs = readFileSync(new URL("../../public/live/plan-editor.js", import.meta.url), "utf8");

  assert.match(
    requestsJs,
    /const selectableProjects =\s*!task && parentRow && !parentRow\.raw\?\.sharedProject\s*\?\s*projects\.filter\(\(p\) => !p\.shared\)\s*:\s*projects;/,
    "requests.js must exclude shared projects only when creating a subtask under an own-board parent",
  );
  assert.match(
    planEditorJs,
    /const projectList = lockedShared\s*\?\s*editableProjects\.filter\(\(p\) => p\.id === plan\.projectId\)\s*:\s*plan\s*\?\s*editableProjects\.filter\(\(p\) => !p\.shared\)\s*:\s*editableProjects;/,
    "plan-editor.js must exclude shared projects when editing an existing own-board schedule",
  );
});

test("共有プロジェクトへの移動時に旧プロジェクトのタグを解除し、共有プロジェクトのタグを原子的に付与・検証できる", async (t) => {
  const { db, sqlite } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, { name: "タグ付き共有", color: "#205bda" });
  const ownProjB = await saveProject(db, userEditor, { name: "個人タグ側", color: "#197a4b" });
  await joinWithRole(db, ownerA, sharedProj.id, userEditor, "bob@example.test", "editor");
  await joinWithRole(db, ownerA, sharedProj.id, userAdmin, "carol@example.test", "admin");

  // Admin can create project tags & edit project settings; Editor cannot (403)
  const sharedTag = await saveProjectTag(db, userAdmin, sharedProj.id, {
    name: "要確認",
    color: "#205bda",
  });
  await assert.rejects(
    () => saveProjectTag(db, userEditor, sharedProj.id, { name: "編集者タグ", color: "#197a4b" }),
    (err) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => saveProject(db, userEditor, { name: "編集者改名", color: "#205bda" }, sharedProj.id),
    (err) => err instanceof TaskError && err.status === 403,
  );
  const adminRenamed = await saveProject(
    db,
    userAdmin,
    {
      name: "タグ付き共有（管理者更新）",
      color: "#205bda",
      defaults: { agentId: null, instructions: "", icon: null },
      instructionsVersion: 0,
    },
    sharedProj.id,
  );
  assert.equal(adminRenamed.name, "タグ付き共有（管理者更新）");

  const ownTag = await saveProjectTag(db, userEditor, ownProjB.id, {
    name: "個人メモ",
    color: "#197a4b",
  });

  // 1. Migrating own-project tagged task with sharedTag drops ownTag and attaches sharedTag
  const taggedOwn = await saveRequest(db, userEditor, {
    title: "タグ付き移動タスク",
    projectId: ownProjB.id,
    tagIds: [ownTag.id],
    requestId: randomUUID(),
  });
  assert.deepEqual(taggedOwn.tags?.map((x) => x.id), [ownTag.id]);

  // Passing tagRevision without tagIds rejects with 400
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          tagRevision: taggedOwn.tagRevision,
          requestVersion: taggedOwn.requestUpdatedAt!.getTime(),
        },
        taggedOwn.id,
      ),
    (err) => err instanceof TaskError && err.status === 400,
  );

  // Passing foreign/source project tag rejects with 400 and leaves original intact
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          tagIds: [ownTag.id],
          tagRevision: taggedOwn.tagRevision,
          requestVersion: taggedOwn.requestUpdatedAt!.getTime(),
        },
        taggedOwn.id,
      ),
    (err) => err instanceof TaskError && err.status === 400,
  );

  // Passing stale tagRevision rejects with 409 and leaves original intact
  await assert.rejects(
    () =>
      saveRequest(
        db,
        userEditor,
        {
          projectId: sharedProj.id,
          tagIds: [sharedTag.id],
          tagRevision: "00000000-0000-4000-8000-000000000000",
          requestVersion: taggedOwn.requestUpdatedAt!.getTime(),
        },
        taggedOwn.id,
      ),
    (err) => err instanceof TaskError && err.status === 409,
  );

  const movedWithTag = await saveRequest(
    db,
    userEditor,
    {
      projectId: sharedProj.id,
      tagIds: [sharedTag.id],
      tagRevision: taggedOwn.tagRevision,
      requestVersion: taggedOwn.requestUpdatedAt!.getTime(),
    },
    taggedOwn.id,
  );
  assert.equal(movedWithTag.projectId, sharedProj.id);
  assert.deepEqual(movedWithTag.tags?.map((x) => x.id), [sharedTag.id]);
  const ownerTagged = await ownerTaskDetail(db, ownerA, taggedOwn.id);
  assert.deepEqual(ownerTagged.tags?.map((x) => x.id), [sharedTag.id]);

  // 2. Migrating own-project tagged task without tagIds clears source-project tags cleanly
  const taggedClear = await saveRequest(db, userEditor, {
    title: "旧タグ解除確認タスク",
    projectId: ownProjB.id,
    tagIds: [ownTag.id],
    requestId: randomUUID(),
  });
  const movedCleared = await saveRequest(
    db,
    userEditor,
    {
      projectId: sharedProj.id,
      requestVersion: taggedClear.requestUpdatedAt!.getTime(),
    },
    taggedClear.id,
  );
  assert.equal(movedCleared.projectId, sharedProj.id);
  assert.deepEqual(movedCleared.tags, []);
  const remainingTagRows = sqlite
    .prepare("SELECT tag_id FROM task_tag WHERE task_id = ?")
    .all(taggedClear.id);
  assert.equal(remainingTagRows.length, 0);
});
