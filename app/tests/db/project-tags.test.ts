import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { boardSnapshot, detail, listProjects, listTasks, recordEvent, saveRequest, writeTask } from "../../src/server/tasks/service.ts";
import { deleteProjectTag, saveProjectTag, updateTaskTags } from "../../src/server/tasks/tags.ts";

const owner = { boardId: "b", userId: "u" };
const member = { boardId: "other", userId: "v" };
const ai = { boardId: "b", agentId: "a" };
const attrs = { name: "要確認", color: "#205bda" };

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, email TEXT, name TEXT, emailVerified INTEGER DEFAULT 1);
    INSERT INTO user VALUES ('u','u@example.test','所有者',1),('v','v@example.test','メンバー',1);`);
  migrateDomain(sqlite);
  sqlite.exec(`INSERT INTO board VALUES ('b','u',0),('other','v',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','AI',0);
    INSERT INTO project(id,board_id,name,color,created_at) VALUES
      ('p','b','企画','#205bda',1),('q','b','開発','#8354d6',2),('r','other','別ボード','#09977d',3);`);
  return { db: localDatabase(sqlite), sqlite };
}

test("複数タグで依頼を登録し、再送、更新、検索、削除、プロジェクト移動まで紐付けを維持する", async t => {
  const { db, sqlite } = fixture(t);
  const first = await saveProjectTag(db, owner, "p", attrs);
  const second = await saveProjectTag(db, owner, "p", { ...attrs, name: "  急ぎ  " });
  assert.equal(second.name, "急ぎ");
  const request = { title: "資料", requestId: randomUUID(), projectId: "p", tagIds: [first.id, second.id] };
  const task = await saveRequest(db, owner, request);
  assert.deepEqual(task.tags, [second, first]);
  const replay = await saveRequest(db, owner, { ...request, tagIds: [second.id, first.id] });
  assert.equal(replay.id, task.id);
  await assert.rejects(saveRequest(db, owner, { ...request, tagIds: [] }), { status: 409 });
  const another = await saveRequest(db, owner, { ...request, title: "別の資料", requestId: randomUUID() });
  const edited = await saveRequest(db, owner, {
    requestVersion: task.requestUpdatedAt!.getTime(), tagIds: [first.id], tagRevision: task.tagRevision,
  }, task.id);
  assert.deepEqual(edited.tags, [first]);
  await assert.rejects(saveRequest(db, owner, {
    requestVersion: task.requestUpdatedAt!.getTime(), tagIds: [],
  }, task.id), { status: 409 });
  const renamed = await saveProjectTag(db, owner, "p", { name: "公開前", color: "#123456" }, first.id);
  const board = await boardSnapshot(db, owner);
  assert.deepEqual(board.projects.find(p => p.id === "p")?.tags, [renamed, second]);
  assert.deepEqual(board.tasks.find(row => row.id === task.id)?.tags, [renamed]);
  assert.equal((await listTasks(db, owner, new URLSearchParams({ q: "公開前" }))).length, 2);
  await deleteProjectTag(db, owner, "p", first.id);
  assert.deepEqual((await detail(db, owner, task.id)).tags, []);
  assert.deepEqual((await detail(db, owner, another.id)).tags, [second]);
  const unchanged = await saveRequest(db, owner, {
    requestVersion: another.requestUpdatedAt!.getTime(), projectId: "p",
  }, another.id);
  assert.deepEqual(unchanged.tags, [second]);
  const moved = await saveRequest(db, owner, {
    requestVersion: unchanged.requestUpdatedAt!.getTime(), projectId: "q",
  }, another.id);
  assert.deepEqual(moved.tags, []);
  const returned = await saveRequest(db, owner, {
    requestVersion: moved.requestUpdatedAt!.getTime(), projectId: "p", tagIds: [second.id],
  }, another.id);
  assert.deepEqual(returned.tags, [second]);
  await assert.rejects(saveRequest(db, owner, {
    requestVersion: moved.requestUpdatedAt!.getTime(), projectId: null,
  }, another.id), { status: 409 });
  assert.deepEqual((await detail(db, owner, another.id)).tags, [second]);
  await saveRequest(db, owner, {
    requestVersion: returned.requestUpdatedAt!.getTime(), projectId: null,
  }, another.id);
  const generated = await writeTask(db, ai, { title: "AI", projectId: "p" });
  await updateTaskTags(db, owner, generated.id, { tagIds: [second.id] });
  await writeTask(db, ai, { projectId: "p" }, generated.id);
  assert.deepEqual((await detail(db, owner, generated.id)).tags, [second]);
  await writeTask(db, ai, { projectId: "q" }, generated.id);
  assert.deepEqual((await detail(db, owner, generated.id)).tags, []);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM task_tag").get()?.n, 0);
  const project = (await listProjects(db, owner))[0];
  assert.ok("tags" in project);
  assert.deepEqual(project.tags, [second]);
});

test("名前と色、重複、別プロジェクト・別ボードの指定を拒否し、不正な紐付けを残さない", async t => {
  const { db, sqlite } = fixture(t);
  const name = "a".repeat(48);
  const tag = await saveProjectTag(db, owner, "p", { ...attrs, name });
  const other = await saveProjectTag(db, owner, "q", { ...attrs, name });
  const foreign = await saveProjectTag(db, member, "r", attrs);
  for (const input of [{ name: "　" }, { name: name + "a" }, { color: "#fff" }, { color: "#gg2233" }, { id: "fake" }])
    await assert.rejects(saveProjectTag(db, owner, "p", { ...attrs, ...input }), { status: 400 });
  await assert.rejects(saveProjectTag(db, owner, "p", { ...attrs, name: name.toUpperCase() }), { status: 409 });
  await assert.rejects(saveProjectTag(db, owner, "q", attrs, tag.id), { status: 404 });
  await assert.rejects(deleteProjectTag(db, owner, "q", tag.id), { status: 404 });
  await assert.rejects(saveProjectTag(db, member, "p", attrs), { status: 404 });
  await assert.rejects(saveProjectTag(db, ai, "p", attrs), { status: 403 });
  const base = { requestId: randomUUID(), title: "資料" };
  await assert.rejects(saveRequest(db, owner, { ...base, tagIds: [tag.id] }), { status: 400 });
  await assert.rejects(saveRequest(db, owner, { ...base, projectId: "p", tagIds: [tag.id, tag.id] }),
    { status: 400, message: "タグが重複しています。" });
  for (const tagIds of [null, "x", [other.id], [foreign.id], [tag.id, "unknown"]])
    await assert.rejects(saveRequest(db, owner, { ...base, projectId: "p", tagIds }), { status: 400 });
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM task").get()?.n, 0);
  const task = await saveRequest(db, owner, { ...base, projectId: "p" });
  const link = sqlite.prepare("INSERT INTO task_tag VALUES (?,?,?)");
  assert.throws(() => link.run(task.id, "q", other.id), /FOREIGN KEY/);
  assert.throws(() => link.run(task.id, "p", other.id), /FOREIGN KEY/);
  assert.throws(() => sqlite.prepare("UPDATE project_tag SET color='red' WHERE id=?").run(tag.id), /CHECK/);
  assert.throws(() => sqlite.prepare("UPDATE project_tag SET name='  ' WHERE id=?").run(tag.id), /CHECK/);
});

test("検証後、保存直前にタグが削除されたら競合を返し、依頼や他のタグを変更しない", async t => {
  const { db, sqlite } = fixture(t);
  const kept = await saveProjectTag(db, owner, "p", attrs);
  const task = await saveRequest(db, owner, {
    requestId: randomUUID(), title: "元の依頼", projectId: "p", tagIds: [kept.id],
  });
  const batch = db.batch.bind(db);
  db.batch = queries => {
    sqlite.exec("DELETE FROM project_tag WHERE name = '削除予定'");
    return batch(queries);
  };
  const removed = async () => (await saveProjectTag(db, owner, "p", { ...attrs, name: "削除予定" })).id;
  await assert.rejects(updateTaskTags(db, owner, task.id, { tagIds: [await removed()] }), { status: 409 });
  await assert.rejects(saveRequest(db, owner, {
    requestVersion: task.requestUpdatedAt!.getTime(), title: "変更", tagIds: [await removed()],
  }, task.id), { status: 409 });
  await assert.rejects(saveRequest(db, owner, {
    requestId: randomUUID(), title: "新規", projectId: "p", tagIds: [await removed()],
  }), { status: 409 });
  const current = await detail(db, owner, task.id);
  assert.equal(current.title, task.title);
  assert.deepEqual(current.tags, [kept]);
  assert.equal(current.tagRevision, task.tagRevision);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM task").get()?.n, 1);
});

test("管理者は作成・編集・削除、編集者は着手済みのタスクにも付け外し、閲覧者は参照のみ", async t => {
  const { db, sqlite } = fixture(t);
  sqlite.exec("INSERT INTO project_member VALUES ('p','b','v','admin','u',0,0)");
  const tag = await saveProjectTag(db, member, "p", attrs);
  const task = await writeTask(db, ai, { title: "AI作成", projectId: "p" });
  await recordEvent(db, ai, task.id, "claim", { assignedOnly: false });
  sqlite.exec("UPDATE project_member SET role='editor'");
  await assert.rejects(saveProjectTag(db, member, "p", attrs, tag.id), { status: 403 });
  await assert.rejects(deleteProjectTag(db, member, "p", tag.id), { status: 403 });
  const saved = await updateTaskTags(db, member, task.id, { tagIds: [tag.id], tagRevision: null });
  await assert.rejects(updateTaskTags(db, owner, task.id, { tagIds: [], tagRevision: null }), { status: 409 });
  assert.deepEqual((await detail(db, owner, task.id)).tags, [tag]);
  assert.deepEqual((await boardSnapshot(db, member)).projects.find(p => p.id === "p")?.tags, [tag]);
  const shared = await saveRequest(db, member, { requestId: randomUUID(), title: "共有", projectId: "p", tagIds: [tag.id] });
  assert.deepEqual(shared.tags, [tag]);
  await updateTaskTags(db, member, task.id, { tagIds: [], tagRevision: saved.tagRevision });
  assert.deepEqual((await detail(db, owner, task.id)).tags, []);
  sqlite.exec("UPDATE project_member SET role='viewer'");
  assert.deepEqual((await detail(db, member, shared.id)).tags, [tag]);
  await assert.rejects(updateTaskTags(db, member, shared.id, { tagIds: [] }), { status: 403 });
  await assert.rejects(updateTaskTags(db, ai, shared.id, { tagIds: [] }), { status: 403 });
  sqlite.exec("DELETE FROM project_member");
  await assert.rejects(updateTaskTags(db, member, shared.id, { tagIds: [] }), { status: 404 });
  await recordEvent(db, ai, task.id, "complete", { version: 1, message: "完了" });
  await assert.rejects(updateTaskTags(db, owner, task.id, { tagIds: [tag.id] }), { status: 409 });
});
