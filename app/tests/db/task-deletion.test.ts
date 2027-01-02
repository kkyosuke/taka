import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { manageSchedule } from "../../src/server/schedules/service.ts";
import { saveProjectTag, updateTaskTags } from "../../src/server/tasks/tags.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  assignTask, completeOwnTask, controlTask, deleteRequest, detail, listTasks, recordEvent, saveRequest, writeTask,
} from "../../src/server/tasks/service.ts";

const owner = { boardId: "b", userId: "u" };
const member = { boardId: "other", userId: "v" };
const ai = { boardId: "b", agentId: "a" };

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,name TEXT);
    INSERT INTO user VALUES('u','u@example.test','U'),('v','v@example.test','V');
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b','u',0), ('other','v',0);
    INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES ('b','pro','premium',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','AI',0);
  `);
  const db = localDatabase(sqlite);
  const create = (attrs = {}) => saveRequest(db, owner, { requestId: randomUUID(), title: "投稿案", ...attrs });
  return { db, sqlite, create };
}

function versions(task: { requestUpdatedAt: Date | null; assignmentVersion: number; tagRevision?: string | null }) {
  return { requestVersion: task.requestUpdatedAt!.getTime(), assignmentVersion: task.assignmentVersion, tagRevision: task.tagRevision ?? null };
}

test("削除は対象の未着手依頼だけ。一覧・詳細・着手候補から消え、番号を再利用しない", async t => {
  const { db, sqlite, create } = fixture(t);
  const keep = await create();
  const task = await create({ title: "削除する依頼", workflow: { steps: ["写真", "原稿"] } });
  const number = sqlite.prepare("SELECT number FROM task_number WHERE task_id = ?");
  const before = number.get(task.id)!.number;
  assert.deepEqual(await deleteRequest(db, owner, task.id, versions(task)), { id: task.id });
  await assert.rejects(detail(db, owner, task.id), { status: 404 });
  await assert.rejects(deleteRequest(db, owner, task.id, versions(task)), { status: 404 });
  assert.equal(number.get(task.id), undefined);
  for (const actor of [owner, ai]) {
    const tasks = await listTasks(db, actor, new URLSearchParams(actor === ai ? "claimable_only=true" : ""));
    assert.deepEqual(tasks.map(row => row.id), [keep.id]);
  }
  const quick = await saveRequest(db, owner, { quickText: "ざっくり依頼", requestId: randomUUID(), autoAssign: false });
  assert.ok(Number(number.get(quick.id)!.number) > Number(before));
  await deleteRequest(db, owner, quick.id, versions(quick));
  assert.deepEqual(sqlite.prepare("PRAGMA foreign_key_check").all(), []);
});

test("版の省略・範囲外・余分な入力、別画面の編集・担当変更と削除の競合を拒否", async t => {
  const { db, create } = fixture(t);
  const task = await create();
  const input = versions(task);
  for (const invalid of [
    {}, { ...input, title: "別の依頼" }, { ...input, requestVersion: String(input.requestVersion) },
    { ...input, requestVersion: -1 }, { ...input, requestVersion: 8640000000000000 },
    { ...input, assignmentVersion: -1 }, { ...input, assignmentVersion: 0.1 }, { requestVersion: input.requestVersion },
  ]) await assert.rejects(deleteRequest(db, owner, task.id, invalid), { status: 400 });
  const edited = await saveRequest(db, owner, { title: "更新", requestVersion: input.requestVersion }, task.id);
  await assert.rejects(deleteRequest(db, owner, task.id, input), { status: 409 });
  const assigned = await assignTask(db, owner, task.id, { agentId: "a", assignmentVersion: input.assignmentVersion });
  await assert.rejects(deleteRequest(db, owner, task.id, versions(edited)), { status: 409 });
  assert.equal((await detail(db, owner, task.id)).title, "更新");
  await deleteRequest(db, owner, task.id, versions(assigned));
});

test("セッションと編集権限が必要。共有の閲覧者・制限中の編集者は拒否し、復帰後に削除できる", async t => {
  const { db, sqlite, create } = fixture(t);
  const project = await saveProject(db, owner, { name: "共有", color: "#205bda" });
  const task = await create({ projectId: project.id });
  const remove = () => deleteRequest(db, member, task.id, versions(task));
  await assert.rejects(deleteRequest(db, ai, task.id, versions(task)), { status: 403 });
  await assert.rejects(remove(), { status: 404 });
  sqlite.prepare("INSERT INTO project_member VALUES (?,'b','v','viewer','u',0,0)").run(project.id);
  await assert.rejects(remove(), { status: 403 });
  sqlite.exec("UPDATE project_member SET role='editor'; INSERT INTO user_restriction(user_id,kind,since) VALUES('v','suspended',1)");
  await assert.rejects(remove(), { status: 409 });
  sqlite.exec("DELETE FROM user_restriction");
  assert.deepEqual(await remove(), { id: task.id });
  await assert.rejects(detail(db, owner, task.id), { status: 404 });
});

test("着手・完了・中止済みの依頼と AI 作成タスクを保持する", async t => {
  const { db, create } = fixture(t);
  const working = await create();
  await recordEvent(db, ai, working.id, "claim", { assignedOnly: false });
  const done = await create({ assignedToOwner: true });
  await completeOwnTask(db, owner, done.id, { assignmentVersion: done.assignmentVersion });
  const cancelled = await create();
  await controlTask(db, owner, cancelled.id, "cancel", { version: 0 });
  for (const task of [working, done, cancelled]) {
    await assert.rejects(deleteRequest(db, owner, task.id, versions(task)), { status: 409 });
  }
  const other = await writeTask(db, ai, { title: "AI 作成" });
  await assert.rejects(deleteRequest(db, owner, other.id, versions(working)), { status: 409 });
  assert.equal((await detail(db, owner, working.id)).status, "in_progress");
  assert.equal((await detail(db, owner, done.id)).status, "completed");
  assert.equal((await detail(db, owner, cancelled.id)).status, "cancelled");
});

test("子や後続のある親は削除できない。子だけの削除、参照の解除後に再試行できる", async t => {
  const { db, create } = fixture(t);
  const parent = await create();
  const child = await create({ parentId: parent.id });
  const remove = () => deleteRequest(db, owner, parent.id, versions(parent));
  await assert.rejects(remove(), { status: 409 });
  await deleteRequest(db, owner, child.id, versions(child));
  const later = await create({ dependencyIds: [parent.id] });
  await assert.rejects(remove(), { status: 409 });
  assert.deepEqual((await detail(db, owner, later.id)).dependencyIds, [parent.id]);
  await saveRequest(db, owner, { dependencyIds: [], requestVersion: versions(later).requestVersion }, later.id);
  await remove();
  assert.deepEqual((await detail(db, owner, later.id)).dependencyIds, []);
});

test("定期予定の先行条件、添付、チームメモのある依頼を巻き込まない", async t => {
  const { db, sqlite, create } = fixture(t);
  const first = await create();
  await manageSchedule(db, owner, {
    title: "毎朝", agentId: "a", time_zone: "Asia/Tokyo", rule: { frequency: "daily", hour: 9, minute: 0 },
    brief: { goal: "確認", work: "確認", done: "完了" },
    workflow: { overlap: "parallel", steps: [], depends_on: [first.id] },
  });
  const file = await create();
  sqlite.prepare(`INSERT INTO task_attachment(id,board_id,task_id,shared,delete_only,name,media,size,preview,object_key,sha256,migrate_after)
    VALUES('file','b',?,1,0,'draft.png','image/png',3,'YWJj',NULL,NULL,0)`).run(file.id);
  const project = await saveProject(db, owner, { name: "メモ", color: "#205bda" });
  const memo = await create({ projectId: project.id });
  sqlite.prepare(`INSERT INTO task_memo(id,board_id,task_id,project_id,author_user_id,body,created_at)
    VALUES('memo','b',?,?,'u','確認中',1)`).run(memo.id, project.id);
  const doc = await create();
  sqlite.prepare(`INSERT INTO task_document(id,board_id,task_id,name,media,size,object_key,sha256)
    VALUES('doc','b',?,'draft.md','text/markdown',3,'attachments/doc',?)`).run(doc.id, "a".repeat(64));
  for (const [task, message] of [[first, /予定/], [file, /添付/], [doc, /添付/], [memo, /メモ/]] as const) {
    await assert.rejects(deleteRequest(db, owner, task.id, versions(task)), { status: 409, message });
    assert.equal((await detail(db, owner, task.id)).status, "pending");
  }
});

test("削除前の登録リクエストが遅れて再送されても復活しない。同じ内容の新規登録と別ボードは許可", async t => {
  const { db, create } = fixture(t);
  const input = { title: "二重送信", requestId: randomUUID() };
  const task = await create(input);
  await assert.rejects(deleteRequest(db, owner, task.id, { ...versions(task), assignmentVersion: 1 }), { status: 409 });
  assert.equal((await create(input)).id, task.id);
  await deleteRequest(db, owner, task.id, versions(task));
  await assert.rejects(create(input), { status: 409, message: /削除/ });
  assert.deepEqual(await listTasks(db, owner, new URLSearchParams()), []);
  assert.notEqual((await create({ title: input.title })).id, task.id);
  assert.notEqual((await saveRequest(db, member, input)).id, task.id);
});

test("タグの更新と権限降格が競合した場合は削除せず、再送用のキーも消費しない", async t => {
  const { db, sqlite, create } = fixture(t);
  const project = await saveProject(db, owner, { name: "共有", color: "#205bda" });
  const tag = await saveProjectTag(db, owner, project.id, { name: "重要", color: "#667788" });
  const task = await create({ projectId: project.id });
  await updateTaskTags(db, owner, task.id, { tagIds: [tag.id], tagRevision: null });
  await assert.rejects(deleteRequest(db, owner, task.id, versions(task)), { status: 409 });
  const fresh = await detail(db, owner, task.id);
  sqlite.prepare("INSERT INTO project_member VALUES (?,'b','v','editor','u',0,0)").run(project.id);
  const prepare = sqlite.prepare.bind(sqlite);
  t.mock.method(sqlite, "prepare", (query: string) => {
    if (/insert into ["`]deleted_request/i.test(query))
      prepare("UPDATE project_member SET role='viewer' WHERE user_id='v'").run();
    return prepare(query);
  });
  await assert.rejects(deleteRequest(db, member, task.id, versions(fresh)), { status: 403 });
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM deleted_request").get()!.n, 0);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM task_tag").get()!.n, 1);
  await deleteRequest(db, owner, task.id, versions(fresh));
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM task_tag").get()!.n, 0);
});
