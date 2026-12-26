import { listIntake, routeIntake } from "../../src/server/tasks/intake.ts";
import { duplicateGroup, saveDuplicate } from "../../src/server/tasks/duplicates.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import { changeWork } from "../../src/server/tasks/collaboration.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  assignTask,
  completeOwnTask,
  controlTask,
  detail,
  listTasks,
  recordEvent,
  writeTask,
  saveRequest,
  boardSnapshot,
  snoozeQuestion,
} from "../../src/server/tasks/service.ts";
import {
  artifact,
  value,
  parseBody,
  taskErrorStatus,
} from "../../src/server/tasks/validation.ts";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'), ('v','v@example.test')",
  );
  migrateDomain(sqlite);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = (id: string) => resolveActor(db, null, async () => id);
  const login = (token: string) =>
    resolveActor(db, "Bearer " + token, async () => "v");
  return { sqlite, db, owner, login };
}

test("入力値の境界と成果物リンク", async () => {
  assert.doesNotThrow(() => value("12345", 5));
  assert.equal(value("  確認  ", 6), "確認");
  for (const raw of [" ", "　\n", 5, null, "\0"])
    assert.throws(() => value(raw, 5));
  assert.throws(() => value("123456", 5));
  assert.equal(artifact("https://example.org"), "https://example.org/");
  for (const url of [
    "file:///tmp",
    "https://a:b@example.org",
    "http://example.org",
    "https://example.org/a b",
    "https://example.org/a\\b",
    "https://example.org/a\nb",
    "https://example.org/a\tb",
    "https://example.org/a\x1fb",
    "invalid",
  ])
    assert.throws(() => artifact(url));
  await assert.rejects(
    parseBody(
      new Request("https://example.test", { method: "POST", body: "{}" }),
    ),
    { status: 400 },
  );
});

test("ローカル DB で鍵の交換と失効・他の所有者の参照・更新を検査する", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const outsider = await owner("v");
  const ai = await manage(db, human, ["agents"], "POST", { name: "調査" });
  assert.ok("id" in ai);
  const key = ["agents", ai.id, "key"];
  const issued = await manage(db, human, key, "POST", {});
  assert.ok("token" in issued && issued.token);
  const actor = await login(issued.token);
  await assert.rejects(manage(db, actor, key, "POST", {}), { status: 403 });
  await assert.rejects(manage(db, outsider, key, "POST", {}), { status: 404 });
  await assert.rejects(writeTask(db, human, { title: "代理" }), {
    status: 403,
  });
  const attrs = { name: "営業", color: "#205bda" };
  const tag = await manage(db, outsider, ["projects"], "POST", attrs);
  assert.ok("id" in tag);
  await assert.rejects(
    writeTask(db, actor, { title: "調査", projectId: tag.id }),
    { status: 404 },
  );
  await assert.rejects(
    manage(db, human, ["projects", tag.id], "PATCH", attrs),
    { status: 404 },
  );
  assert.deepEqual((await boardSnapshot(db, human)).projects, []);
  const task = await writeTask(db, actor, { title: "調査" });
  assert.equal(task.status, "pending");
  await assert.rejects(detail(db, outsider, task.id), { status: 404 });
  await assert.rejects(writeTask(db, human, { title: "改変" }, task.id), {
    status: 403,
  });
  assert.deepEqual(await listTasks(db, outsider, new URLSearchParams()), []);
  const newKey = await manage(db, human, key, "POST", {});
  assert.ok("token" in newKey && newKey.token);
  await assert.rejects(login(issued.token), { status: 401 });
  assert.deepEqual(await login(newKey.token), actor);
  assert.ok(
    !JSON.stringify(await boardSnapshot(db, human)).includes(newKey.token),
  );
  await manage(db, human, key, "DELETE", {});
  await assert.rejects(login(newKey.token), { status: 401 });
});
test("複数の AI が依頼を共有し、人の判断を待ってから作業を完了する", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  async function connect() {
    const agent = await manage(db, human, ["agents"], "POST", { name: "AI" });
    assert.ok("id" in agent);
    const issued = await manage(
      db,
      human,
      ["agents", agent.id, "key"],
      "POST",
      {},
    );
    assert.ok("token" in issued && issued.token);
    return login(issued.token);
  }
  const creator = await connect(),
    worker = await connect();
  const { id } = await writeTask(db, creator, {
    title: "テスト",
    description: "範囲を確認",
  });
  await recordEvent(db, worker, id, "claim", { assignedOnly: false });
  await assert.rejects(
    recordEvent(db, creator, id, "claim", { assignedOnly: false }),
    {
      status: 409,
    },
  );
  await assert.rejects(
    recordEvent(db, creator, id, "progress", { version: 1, message: "別AI" }),
    { status: 403 },
  );
  await assert.rejects(writeTask(db, creator, { title: "改変" }, id), {
    status: 403,
  });
  const q = await recordEvent(db, worker, id, "questions", {
    version: 1,
    message: "全件？",
  });
  const later = { questionId: q.latestEventId, until: Date.now() + 60000 };
  await assert.rejects(snoozeQuestion(db, worker, later), { status: 403 });
  await assert.rejects(snoozeQuestion(db, await owner("v"), later), { status: 409 });
  await assert.rejects(snoozeQuestion(db, human, { ...later, until: 0 }), { status: 400 });
  await snoozeQuestion(db, human, later);
  assert.equal((await boardSnapshot(db, human)).snoozed.length, 1);
  const answer = { questionId: q.latestEventId, version: 2, message: "はい" };
  await assert.rejects(recordEvent(db, worker, id, "replies", answer), {
    status: 403,
  });
  await assert.rejects(
    recordEvent(db, human, id, "replies", { ...answer, message: "　" }),
    { status: 400 },
  );
  const answered = await recordEvent(db, human, id, "replies", answer);
  assert.deepEqual((await boardSnapshot(db, human)).snoozed, []);
  assert.equal(answered.status, "waiting_for_input");
  await assert.rejects(recordEvent(db, human, id, "replies", answer), {
    status: 409,
  });
  assert.equal((await boardSnapshot(db, human)).replies.length, 1);
  await recordEvent(db, worker, id, "resume", {
    version: 3,
    message: "全件実行",
  });
  const result = await recordEvent(db, worker, id, "complete", {
    version: 4,
    message: "完了",
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(
    result.events.map((e) => e.kind),
    ["claim", "question", "reply", "resume", "complete"],
  );
  await assert.rejects(writeTask(db, worker, { title: "改変" }, id), {
    status: 409,
  });
  assert.equal(
    (await listTasks(db, worker, new URLSearchParams("claimable_only=true")))
      .length,
    0,
  );
});

test("有効期限・無効な担当・利用停止で鍵の使用を拒否する", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const agent = await manage(db, human, ["agents"], "POST", { name: "担当" });
  assert.ok("id" in agent);
  const path = ["agents", agent.id, "key"];
  const first = await manage(db, human, path, "POST", {});
  assert.ok("token" in first && first.token);
  sqlite.exec("UPDATE agent_credential SET created_at=1,expires_at=2");
  await assert.rejects(login(first.token), { status: 401 });
  const key = await manage(db, human, path, "POST", {});
  assert.ok("token" in key && key.token);
  sqlite.exec("UPDATE agent SET disabled_at=1");
  await assert.rejects(login(key.token), { status: 401 });
  sqlite.exec(
    "UPDATE agent SET disabled_at=NULL; INSERT INTO user_restriction(user_id,kind,since) VALUES ('u','suspended',1)",
  );
  await assert.rejects(login(key.token), { status: 401 });
  await assert.rejects(owner("u"), { status: 403 });
});

test("所有者だけが対象の AI を削除でき、未着手の担当だけ解除して履歴と同名の AI を残す", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const other = await owner("v");
  async function connect() {
    const ai = await manage(db, human, ["agents"], "POST", { name: "調査" });
    assert.ok("id" in ai);
    const key = await manage(db, human, ["agents", ai.id, "key"], "POST", {});
    assert.ok("token" in key && key.token);
    return { id: ai.id, token: key.token, actor: await login(key.token) };
  }
  const a = await connect(), b = await connect();
  const path = ["agents", a.id];
  const remove = () => manage(db, human, path, "DELETE", {});
  await assert.rejects(manage(db, b.actor, path, "DELETE", {}), { status: 403 });
  await assert.rejects(manage(db, other, path, "DELETE", {}), { status: 404 });
  await assert.rejects(manage(db, { boardId: human.boardId, userId: "v" }, path, "DELETE", {}), { status: 404 });
  await assert.rejects(manage(db, human, path, "DELETE", { name: "調査" }), { status: 400 });
  await assert.rejects(manage(db, human, [...path, "unknown"], "DELETE", {}), { status: 404 });
  const restricted = await manage(db, other, ["agents"], "POST", { name: "他ボード" });
  assert.ok("id" in restricted);
  sqlite.exec("INSERT INTO user_restriction(user_id,kind,since) VALUES ('v','suspended',1)");
  await assert.rejects(manage(db, other, ["agents", restricted.id], "DELETE", {}), { status: 404 });
  const request = (assignedAgentId: string) => saveRequest(db, human, {
    title: "依頼", requestId: crypto.randomUUID(), assignedAgentId,
  });
  const waiting = await request(a.id);
  const untouched = await request(b.id);
  const started = await request(a.id);
  const defaults = { agentId: a.id, instructions: "指示を保持", icon: null };
  await saveProject(db, human, { name: "開発", color: "#205bda", defaults });
  await recordEvent(db, a.actor, started.id, "claim", {});
  await assert.rejects(remove(), { status: 409 });
  const question = await recordEvent(db, a.actor, started.id, "questions", { version: 1, message: "確認" });
  await assert.rejects(remove(), { status: 409 });
  await recordEvent(db, human, started.id, "replies", { version: 2, questionId: question.latestEventId, message: "続行" });
  await assert.rejects(remove(), { status: 409 });
  assert.deepEqual(await login(a.token), a.actor);
  assert.equal((await detail(db, human, waiting.id)).assignedAgentId, a.id);
  assert.deepEqual((await boardSnapshot(db, human)).projects[0].defaults, defaults);
  await changeWork(db, human, started.id, { version: 3, kind: "handoff", targetId: b.id, note: "交代" });
  assert.deepEqual(await remove(), { deleted: true });
  await assert.rejects(remove(), { status: 404 });
  await assert.rejects(login(a.token), { status: 401 });
  assert.ok(sqlite.prepare("SELECT revoked_at FROM agent_credential WHERE agent_id=?").get(a.id)?.revoked_at);
  await assert.rejects(manage(db, human, [...path, "key"], "POST", {}), { status: 404 });
  await assert.rejects(manage(db, human, path, "PATCH", { routeIntake: true }), { status: 404 });
  await assert.rejects(request(a.id), { status: 400 });
  assert.deepEqual(await login(b.token), b.actor);
  const snapshot = await boardSnapshot(db, human);
  assert.deepEqual(snapshot.agents.map(x => x.id), [b.id]);
  assert.deepEqual(snapshot.projects[0].defaults, { ...defaults, agentId: null });
  const released = await detail(db, human, waiting.id);
  assert.equal(released.assignedAgentId, null);
  assert.equal(released.assignmentVersion, waiting.assignmentVersion + 1);
  await assert.rejects(assignTask(db, human, waiting.id, { agentId: b.id, assignmentVersion: 0 }), { status: 409 });
  await assert.rejects(assignTask(db, human, waiting.id, { agentId: a.id, assignmentVersion: 1 }), { status: 404 });
  assert.equal((await detail(db, human, untouched.id)).assignedAgentId, b.id);
  const transferred = await detail(db, human, started.id);
  assert.equal(transferred.agentId, b.id);
  assert.equal(transferred.events[1].formerAgentName, "調査");
  assert.equal(transferred.events[1].body, "確認");
  assert.equal(sqlite.prepare("SELECT assigned_agent_id FROM task WHERE id=?").get(started.id)?.assigned_agent_id, a.id);
  await recordEvent(db, b.actor, waiting.id, "claim", { assignedOnly: false });
});

test("新規依頼の担当確認直後に AI が削除されても、依頼を担当未定で保存する", async (t) => {
  const { sqlite, db, owner } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const ai = await manage(db, human, ["agents"], "POST", { name: "調査" });
  assert.ok("id" in ai);
  const racing = new Proxy(db, {
    get(target, key, receiver) {
      if (key === "insert") sqlite.prepare("UPDATE agent SET disabled_at=1 WHERE id=?").run(ai.id);
      return Reflect.get(target, key, receiver);
    },
  });
  const saved = await saveRequest(racing, human, {
    title: "競合した依頼", requestId: crypto.randomUUID(), assignedAgentId: ai.id,
  });
  assert.equal(saved.assignedAgentId, null);
  assert.equal(saved.status, "pending");
});

test("削除が途中で失敗したらキーと担当の解除もロールバックする", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const ai = await manage(db, human, ["agents"], "POST", { name: "調査" });
  assert.ok("id" in ai);
  const path = ["agents", ai.id];
  const key = await manage(db, human, [...path, "key"], "POST", {});
  assert.ok("token" in key && key.token);
  const pending = await saveRequest(db, human, { requestId: crypto.randomUUID(), title: "未着手", assignedAgentId: ai.id });
  sqlite.exec(`CREATE TRIGGER simulate_failure BEFORE UPDATE OF disabled_at ON agent
    BEGIN SELECT RAISE(ABORT, 'test failure'); END`);
  await assert.rejects(manage(db, human, path, "DELETE", {}));
  assert.equal((await login(key.token)).agentId, ai.id);
  assert.equal((await detail(db, human, pending.id)).assignedAgentId, ai.id);
  sqlite.exec("DROP TRIGGER simulate_failure");
  await manage(db, human, path, "DELETE", {});
  assert.deepEqual((await boardSnapshot(db, human)).agents, []);
});

test("Web 依頼の入力、ボードの分離、再送と同時編集を検証する", async (t) => {
  const { sqlite, db, owner } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const other = await owner("v");
  const request = {
    requestId: crypto.randomUUID(),
    title: "確認",
    description: "手順",
  };
  const tag = await manage(db, human, ["projects"], "POST", {
    name: "開発",
    color: "#205bda",
  });
  assert.ok("id" in tag);
  for (const invalid of [
    { title: " " },
    { title: "x".repeat(161) },
    { description: "x".repeat(10001) },
    { requestId: "invalid" },
    { agentId: "abc" },
    { boardId: other.boardId },
    { status: "completed" },
  ])
    await assert.rejects(saveRequest(db, human, { ...request, ...invalid }), {
      status: 400,
    });
  await assert.rejects(
    saveRequest(db, other, { ...request, projectId: tag.id }),
    { status: 404 },
  );
  const [one, two] = await Promise.all([
    saveRequest(db, human, request),
    saveRequest(db, human, request),
  ]);
  assert.equal(one.id, two.id);
  assert.equal(one.createdBy, null);
  assert.equal(one.status, "pending");
  assert.ok(one.requestUpdatedAt);
  assert.equal(one.version, 0);
  assert.equal((await boardSnapshot(db, human)).tasks.length, 1);
  for (const changed of [
    { title: "変更" },
    { description: "別の内容" },
    { projectId: tag.id },
  ])
    await assert.rejects(saveRequest(db, human, { ...request, ...changed }), {
      status: 409,
    });
  sqlite.prepare("UPDATE project SET archived_at=1 WHERE id=?").run(tag.id!);
  await assert.rejects(
    saveRequest(db, human, {
      ...request,
      requestId: crypto.randomUUID(),
      projectId: tag.id,
    }),
    { status: 404 },
  );
  sqlite.exec("UPDATE project SET archived_at=NULL");
  const outside = await saveRequest(db, other, request);
  assert.notEqual(one.id, outside.id);
  const version = one.requestUpdatedAt.getTime();
  const update = {
    requestVersion: version,
    title: "修正版",
    projectId: tag.id,
  };
  // No projectId here: a foreign tag would fail before reaching the board guard.
  await assert.rejects(
    saveRequest(
      db,
      other,
      { requestVersion: version, title: "別ボード" },
      one.id,
    ),
    { status: 404 },
  );
  assert.deepEqual(await detail(db, human, one.id), one);
  for (const invalid of [
    { requestVersion: version },
    { ...update, requestVersion: -1 },
    { ...update, requestVersion: 1.1 },
    { ...update, requestVersion: 8640000000000000 },
    { title: "版なし" },
    { ...update, requestId: request.requestId },
  ])
    await assert.rejects(saveRequest(db, human, invalid, one.id), {
      status: 400,
    });
  const results = await Promise.allSettled([
    saveRequest(db, human, update, one.id),
    saveRequest(db, human, update, one.id),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    results.find((r) => r.status === "rejected")?.reason.status,
    409,
  );
  const edited = await detail(db, human, one.id);
  assert.ok(edited.requestUpdatedAt!.getTime() > version);
  assert.equal(edited.updatedAt.getTime(), edited.requestUpdatedAt!.getTime());
  assert.equal(edited.projectName, "開発");
  assert.equal(edited.description, "手順");
  const restored = await saveRequest(
    db,
    human,
    { requestVersion: edited.requestUpdatedAt!.getTime(), projectId: null },
    one.id,
  );
  assert.equal(restored.projectId, null);
  assert.equal(restored.title, "修正版");
  assert.deepEqual(restored.events, []);
  assert.throws(
    () => sqlite.exec("UPDATE task SET request_id='modified'"),
    /immutable task origin/,
  );
});

test("人からの依頼は着手前は本人、着手後は担当 AI だけが編集できる", async (t) => {
  const { sqlite, db, owner } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const agent = await manage(db, human, ["agents"], "POST", { name: "AI" });
  assert.ok("id" in agent);
  const ai = { boardId: human.boardId, agentId: agent.id };
  const request = {
    requestId: crypto.randomUUID(),
    title: "a".repeat(160),
    description: "b".repeat(10000),
  };
  await assert.rejects(saveRequest(db, ai, request), { status: 403 });
  const item = await saveRequest(db, human, request);
  assert.equal(item.title, request.title);
  assert.equal(item.description, request.description);
  assert.throws(
    () =>
      sqlite
        .prepare(
          "INSERT INTO task(id,board_id,title,description,created_at,created_by,request_id,request_updated_at) VALUES('invalid',?,'x','',1,?,'web',1)",
        )
        .run(human.boardId, agent.id!),
    /task_source/,
  );
  assert.throws(
    () =>
      sqlite
        .prepare("UPDATE task SET request_updated_at=created_at-1 WHERE id=?")
        .run(item.id),
    /task_source/,
  );
  const edit = {
    title: "変更",
    requestVersion: item.requestUpdatedAt!.getTime(),
  };
  const aiTask = await writeTask(db, ai, { title: "AI登録" });
  await assert.rejects(saveRequest(db, human, edit, aiTask.id), {
    status: 403,
  });
  await assert.rejects(writeTask(db, ai, { title: "代理" }, item.id), {
    status: 403,
  });
  await assert.rejects(recordEvent(db, human, item.id, "claim", {}), {
    status: 403,
  });
  const claim = await recordEvent(db, ai, item.id, "claim", {
    assignedOnly: false,
  });
  assert.equal(claim.version, 1);
  await assert.rejects(saveRequest(db, human, edit, item.id), { status: 409 });
  assert.equal((await detail(db, human, item.id)).title, request.title);
  const result = await writeTask(db, ai, { title: "AIによる更新" }, item.id);
  assert.equal(result.agentId, agent.id);
  assert.equal(result.title, "AIによる更新");
  await recordEvent(db, ai, item.id, "complete", {
    version: 1,
    message: "実施済み",
  });
  await assert.rejects(saveRequest(db, human, edit, item.id), { status: 409 });
  assert.equal((await detail(db, human, item.id)).events.length, 2);
});

test("所有者の明示許可だけで同じボードのタグを保存できる", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const outsider = await owner("v");
  const ai = await manage(db, human, ["agents"], "POST", { name: "開発AI" });
  assert.ok("id" in ai);
  const path = ["agents", ai.id];
  const issued = await manage(db, human, [...path, "key"], "POST", {});
  assert.ok("token" in issued && issued.token);
  const actor = await login(issued.token);
  const attrs = { name: "営業", color: "#205bda" };
  const foreign = await saveProject(db, outsider, attrs);
  await assert.rejects(saveProject(db, actor, attrs), { status: 403 });
  await assert.rejects(saveProject(db, actor, { name: "修正" }, foreign.id), { status: 403 });
  const grant = { manageProjects: true };
  await assert.rejects(manage(db, actor, path, "PATCH", grant), { status: 403 });
  await assert.rejects(manage(db, outsider, path, "PATCH", grant), { status: 404 });
  assert.deepEqual(await manage(db, human, path, "PATCH", grant), grant);
  const local = await saveProject(db, actor, attrs);
  assert.equal(local.boardId, human.boardId);
  assert.equal((await saveProject(db, actor, { color: "#123abc" }, local.id)).name, attrs.name);
  await assert.rejects(saveProject(db, actor, { name: "修正" }, foreign.id), { status: 404 });
  await assert.rejects(saveProject(db, actor, attrs), (error) => taskErrorStatus(error) === 409);
  sqlite.prepare("UPDATE project SET archived_at=1 WHERE id=?").run(local.id);
  await assert.rejects(saveProject(db, actor, { name: "修正" }, local.id), { status: 404 });
  await manage(db, human, path, "PATCH", { manageProjects: false });
  await assert.rejects(saveProject(db, actor, attrs), { status: 403 });
  await assert.rejects(saveProject(db, actor, { name: "修正" }, local.id), { status: 403 });
  await manage(db, human, path, "PATCH", grant);
  sqlite.prepare("UPDATE agent SET disabled_at=1 WHERE id=?").run(ai.id);
  await assert.rejects(saveProject(db, actor, attrs), { status: 403 });
});

test("担当の予約は未着手を維持し、所有者と同じボードの担当だけを許す", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const other = await owner("v");
  async function make(who: typeof human, name: string) {
    const item = await manage(db, who, ["agents"], "POST", { name });
    assert.ok("id" in item);
    const key = await manage(db, who, ["agents", item.id, "key"], "POST", {});
    assert.ok("token" in key && key.token);
    return { id: item.id, actor: await login(key.token) };
  }
  const a = await make(human, "A");
  const b = await make(human, "B");
  const alien = await make(other, "異なるボード");
  const item = await saveRequest(db, human, { requestId: crypto.randomUUID(), title: "割当対象" });
  const change = { assignmentVersion: 0, agentId: a.id };
  await assert.rejects(assignTask(db, a.actor, item.id, change), { status: 403 });
  await assert.rejects(assignTask(db, other, item.id, change), { status: 404 });
  await assert.rejects(assignTask(db, human, item.id, { ...change, agentId: alien.id }), { status: 404 });
  const reserved = await assignTask(db, human, item.id, change);
  assert.equal(reserved.assignedAgentId, a.id);
  assert.equal(reserved.status, "pending");
  assert.equal(reserved.version, 0);
  assert.equal(reserved.agentId, null);
  assert.equal(reserved.events.length, 0);
  await assert.rejects(assignTask(db, human, item.id, change), { status: 409 });
  const filter = new URLSearchParams({ claimable_only: "true" });
  assert.equal((await listTasks(db, a.actor, filter))[0].id, item.id);
  const polling = new URLSearchParams({ assigned_only: "true" });
  assert.equal((await listTasks(db, a.actor, polling))[0].isAssignedToMe, true);
  assert.deepEqual(await listTasks(db, b.actor, polling), []);
  await assert.rejects(recordEvent(db, a.actor, item.id, "claim", { assignedOnly: "true" }), { status: 400 });
  assert.deepEqual(await listTasks(db, b.actor, filter), []);
  await assert.rejects(recordEvent(db, b.actor, item.id, "claim", {}), { status: 409 });
  // Enforce the invariant even when a claim was prepared before reservation.
  assert.throws(
    () => sqlite.prepare(
      "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES(?,?,1,'claim',?,?)",
    ).run(crypto.randomUUID(), item.id, Date.now(), b.id),
    /invalid task transition/,
  );
  const reassigned = await assignTask(db, human, item.id, { assignmentVersion: 1, agentId: b.id });
  assert.equal(reassigned.assignmentVersion, 2);
  const results = await Promise.allSettled([
    recordEvent(db, b.actor, item.id, "claim", { assignedOnly: true }),
    assignTask(db, human, item.id, { assignmentVersion: 2, agentId: a.id }),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  let current = await detail(db, human, item.id);
  if (current.status === "pending")
    current = await recordEvent(db, a.actor, item.id, "claim", {});
  assert.equal(current.status, "in_progress");
  await assert.rejects(assignTask(db, human, item.id, { assignmentVersion: current.assignmentVersion, agentId: null }), { status: 409 });
});

test("重複グループは所有者だけが変更し、履歴を保ち、別ボード・連鎖・競合を拒否する", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const other = await owner("v");
  const ai = await manage(db, human, ["agents"], "POST", { name: "AI" });
  assert.ok("id" in ai);
  const key = await manage(db, human, ["agents", ai.id, "key"], "POST", {});
  assert.ok("token" in key && key.token);
  const actor = await login(key.token);
  const make = (who: typeof human, title: string) => saveRequest(db, who, { requestId: crypto.randomUUID(), title });
  const [a, b, c, foreign] = await Promise.all([
    make(human, "代表A"), make(human, "対応中B"), make(human, "代表C"), make(other, "別ボード"),
  ]);
  await recordEvent(db, actor, b.id, "claim", { assignedOnly: false });
  const before = await detail(db, human, b.id);
  const groupInput = { representativeId: a.id, version: 0 };
  await assert.rejects(saveDuplicate(db, actor, b.id, groupInput), { status: 403 });
  await assert.rejects(duplicateGroup(db, actor, b.id), { status: 403 });
  await assert.rejects(saveDuplicate(db, other, b.id, groupInput), { status: 404 });
  await assert.rejects(saveDuplicate(db, human, b.id, { ...groupInput, representativeId: foreign.id }), { status: 404 });
  await assert.rejects(saveDuplicate(db, human, b.id, { ...groupInput, representativeId: b.id }), { status: 400 });

  assert.equal((await saveDuplicate(db, human, b.id, groupInput)).representativeId, a.id);
  assert.deepEqual(await detail(db, human, b.id), before);
  const parent = await duplicateGroup(db, human, a.id);
  assert.deepEqual(parent.members.map((m) => [m.id, m.status]), [[b.id, "in_progress"]]);
  await assert.rejects(saveDuplicate(db, human, c.id, { representativeId: b.id, version: 0 }), { status: 409 });
  await assert.rejects(saveDuplicate(db, human, a.id, { representativeId: c.id, version: 0 }), { status: 409 });
  await assert.rejects(saveDuplicate(db, human, b.id, groupInput), { status: 409 });
  assert.throws(
    () => sqlite.prepare("UPDATE task SET duplicate_of=? WHERE id=?").run(foreign.id, c.id),
    /invalid duplicate group/,
  );
  const result = await Promise.allSettled([
    saveDuplicate(db, human, b.id, { representativeId: null, version: 1 }),
    saveDuplicate(db, human, b.id, { representativeId: c.id, version: 1 }),
  ]);
  assert.equal(result.filter((item) => item.status === "fulfilled").length, 1);
  const after = await duplicateGroup(db, human, b.id);
  assert.equal(after.version, 2);
  if (after.representativeId)
    await saveDuplicate(db, human, b.id, { representativeId: null, version: 2 });
  assert.deepEqual((await duplicateGroup(db, human, a.id)).members, []);
  assert.deepEqual((await duplicateGroup(db, human, c.id)).members, []);
  assert.deepEqual(await detail(db, human, b.id), before);
});

test("受付の振り分けは専用権限、ボード、最新版、未割当を要求し、引き受けは別操作", async (t) => {
  const { db, sqlite, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const outsider = await owner("v");
  sqlite.prepare("INSERT INTO board_plan(board_id, plan_id, updated_at) VALUES (?, 'pro', 0)").run(human.boardId);
  const addAgent = async (name: string, who = human) => {
    const created = await manage(db, who, ["agents"], "POST", { name });
    assert.ok("id" in created);
    const issued = await manage(db, who, ["agents", created.id, "key"], "POST", {});
    assert.ok("token" in issued && typeof issued.token === "string");
    return { id: created.id, actor: await login(issued.token) };
  };
  const triage = await addAgent("振り分け");
  const runner = await addAgent("担当");
  const second = await addAgent("別の担当");
  const foreign = await addAgent("別ボード", outsider);
  const create = (intake: boolean, who = human, dependencyIds: string[] = []) =>
    saveRequest(db, who, { requestId: crypto.randomUUID(), title: "ざっくり", description: "元の依頼", intake, dependencyIds });
  const intake = await create(true);
  const normal = await create(false);
  const outside = await create(true, outsider);
  const blocked = await create(true, human, [normal.id]);
  const args = {
    agentId: runner.id,
    reason: "直近の類似実績を確認",
    assignmentVersion: 0,
    requestVersion: intake.requestUpdatedAt!.getTime(),
  };

  await manage(db, human, ["agents", triage.id], "PATCH", { manageProjects: true });
  await assert.rejects(listIntake(db, triage.actor), { status: 403 });
  await assert.rejects(routeIntake(db, human, intake.id, args), { status: 403 });
  await assert.rejects(routeIntake(db, triage.actor, intake.id, args), { status: 403 });
  await assert.rejects(manage(db, runner.actor, ["agents", runner.id], "PATCH", { routeIntake: true }), { status: 403 });
  await assert.rejects(manage(db, outsider, ["agents", triage.id], "PATCH", { routeIntake: true }), { status: 404 });
  await manage(db, human, ["agents", triage.id], "PATCH", { routeIntake: true });
  await manage(db, outsider, ["agents", foreign.id], "PATCH", { routeIntake: true });
  const inbox = await listIntake(db, triage.actor);
  assert.deepEqual(new Set(inbox.requests.map((r) => r.id)), new Set([intake.id, blocked.id]));
  assert.deepEqual(new Set(inbox.candidates.map((a) => a.id)), new Set([runner.id, second.id]));
  assert.equal(inbox.requests.find((r) => r.id === intake.id)?.requestVersion, args.requestVersion);
  await assert.rejects(listIntake(db, triage.actor, outside.id), { status: 404 });
  await assert.rejects(routeIntake(db, foreign.actor, intake.id, { ...args, agentId: runner.id }), { status: 404 });
  await assert.rejects(routeIntake(db, triage.actor, outside.id, args), { status: 404 });
  await assert.rejects(routeIntake(db, triage.actor, intake.id, { ...args, agentId: foreign.id }), { status: 404 });
  await assert.rejects(routeIntake(db, triage.actor, intake.id, { ...args, agentId: triage.id }), { status: 400 });
  await assert.rejects(routeIntake(db, triage.actor, intake.id, { ...args, reason: " " }), { status: 400 });
  await assert.rejects(routeIntake(db, triage.actor, normal.id, args), { status: 409 });
  const claimable = (who: typeof runner.actor) => listTasks(db, who, new URLSearchParams({ claimable_only: "true" }));
  assert.ok(!(await claimable(runner.actor)).some((r) => r.id === intake.id));
  await assert.rejects(recordEvent(db, runner.actor, intake.id, "claim", {}), { status: 409 });
  assert.throws(() => sqlite.prepare(
    "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES (?,?,1,'claim',?,?)",
  ).run(crypto.randomUUID(), intake.id, Date.now(), runner.id), /invalid task transition/);

  const edited = await saveRequest(db, human, { title: "最新版", requestVersion: args.requestVersion }, intake.id);
  await assert.rejects(routeIntake(db, triage.actor, intake.id, args), { status: 409 });
  args.requestVersion = edited.requestUpdatedAt!.getTime();
  const race = await Promise.allSettled([
    routeIntake(db, triage.actor, intake.id, args),
    routeIntake(db, triage.actor, intake.id, { ...args, agentId: second.id }),
    recordEvent(db, second.actor, intake.id, "claim", {}),
  ]);
  assert.equal(race.slice(0, 2).filter((x) => x.status === "fulfilled").length, 1);
  const reserved = await detail(db, human, intake.id);
  assert.equal(reserved.intakeRoutingReason, args.reason);
  const winner = reserved.assignedAgentId === runner.id ? runner : second;
  const loser = winner === runner ? second : runner;
  assert.ok(!(await claimable(loser.actor)).some((r) => r.id === intake.id));
  await assert.rejects(recordEvent(db, loser.actor, intake.id, "claim", {}), { status: 409 });
  if (reserved.status === "pending") {
    assert.deepEqual(reserved.events, []);
    assert.ok((await claimable(winner.actor)).some((r) => r.id === intake.id));
    await recordEvent(db, winner.actor, intake.id, "claim", {});
  }
  await assert.rejects(writeTask(db, winner.actor, { description: "履歴を上書き" }, intake.id), { status: 403 });
  assert.equal((await detail(db, human, intake.id)).description, "元の依頼");

  const blockedRouted = await routeIntake(db, triage.actor, blocked.id, {
    ...args, requestVersion: blocked.requestUpdatedAt!.getTime(),
  });
  assert.equal(blockedRouted.status, "pending");
  assert.ok(!(await claimable(runner.actor)).some((r) => r.id === blocked.id));
  await assert.rejects(recordEvent(db, runner.actor, blocked.id, "claim", {}), { status: 409 });
  const cleared = await assignTask(db, human, blocked.id, { assignmentVersion: 1, agentId: null });
  assert.equal(cleared.intakeRoutingReason, null);
  assert.ok((await listIntake(db, triage.actor)).requests.some((r) => r.id === blocked.id));
  await manage(db, human, ["agents", triage.id], "PATCH", { routeIntake: false });
  await assert.rejects(listIntake(db, triage.actor), { status: 403 });
  await assert.rejects(routeIntake(db, triage.actor, blocked.id, args), { status: 403 });
});

test("QUICK project routing preserves a human choice, rejects foreign or incomplete evidence and never claims", async (t) => {
  const { db, sqlite, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const abroad = await owner("v");
  const mkAgent = async (who: typeof human, name: string) => {
    const created = await manage(db, who, ["agents"], "POST", { name });
    assert.ok("id" in created && created.id);
    const issued = await manage(db, who, ["agents", created.id, "key"], "POST", {});
    assert.ok("token" in issued && typeof issued.token === "string");
    return { id: created.id, actor: await login(issued.token) };
  };
  const triager = await mkAgent(human, "窓口");
  const execution = await mkAgent(human, "担当");
  const foreign = await mkAgent(abroad, "他所");
  await manage(db, human, ["agents", triager.id], "PATCH", { routeIntake: true });
  const primary = await saveProject(db, human, { name: "正しい分類", color: "#122233" });
  const ownerTag = await saveProject(db, human, { name: "人が選択", color: "#229944" });
  const foreignTag = await saveProject(db, abroad, { name: "他所", color: "#220000" });
  const pending = await writeTask(db, execution.actor, { title: "関連しているが未着手", projectId: primary.id });
  const done = await writeTask(db, execution.actor, { title: "関連の完了", projectId: primary.id });
  const outside = await writeTask(db, foreign.actor, { title: "他所の完了", projectId: foreignTag.id });
  for (const [who, id] of [[execution, done.id], [foreign, outside.id]] as const) {
    await recordEvent(db, who.actor, id, "claim", { assignedOnly: false });
    await recordEvent(db, who.actor, id, "complete", { version: 1, message: "完了" });
  }
  const create = () => saveRequest(db, human, { quickText: "検索を調整\nスマホで確認する", requestId: crypto.randomUUID() });
  const quick = await create();
  const args = { assignmentVersion: 0, requestVersion: quick.requestUpdatedAt!.getTime(), reason: "関連実績",
    projectId: primary.id, projectEvidenceTaskId: done.id, projectConfidence: "high" };
  await assert.rejects(routeIntake(db, triager.actor, quick.id, { ...args, projectId: foreignTag.id, projectEvidenceTaskId: outside.id }), { status: 404 });
  await assert.rejects(routeIntake(db, triager.actor, quick.id, { ...args, projectEvidenceTaskId: pending.id }), { status: 404 });
  await assert.rejects(routeIntake(db, triager.actor, quick.id, { ...args, projectEvidenceTaskId: outside.id }), { status: 404 });
  await assert.rejects(routeIntake(db, triager.actor, quick.id, { ...args, projectConfidence: "low" }), { status: 400 });
  const user = await saveRequest(db, human, { requestVersion: args.requestVersion, projectId: ownerTag.id }, quick.id);
  await assert.rejects(routeIntake(db, triager.actor, quick.id, args), { status: 409 });
  await assert.rejects(routeIntake(db, triager.actor, quick.id, { ...args, requestVersion: user.requestUpdatedAt!.getTime() }), { status: 409 });
  assert.equal((await detail(db, human, quick.id)).projectId, ownerTag.id);

  const none = await create();
  const unclassified = await saveRequest(db, human, { requestVersion: none.requestUpdatedAt!.getTime(), keepUnclassified: true }, none.id);
  assert.equal(unclassified.projectId, null);
  assert.equal(unclassified.quickProjectLocked, true);
  await assert.rejects(routeIntake(db, triager.actor, none.id, { ...args, requestVersion: unclassified.requestUpdatedAt!.getTime() }), { status: 409 });

  const separate = await create();
  const tagged = await routeIntake(db, triager.actor, separate.id, { ...args, requestVersion: separate.requestUpdatedAt!.getTime() });
  assert.equal(tagged.assignedAgentId, null);
  assert.deepEqual(tagged.events, []);
  assert.equal(tagged.status, "pending");
  assert.equal(tagged.projectId, primary.id);
  assert.equal(tagged.quickProjectReason, "関連実績");
  const found = (await listIntake(db, triager.actor)).requests.find(({ id }) => id === separate.id);
  assert.ok(found);
  assert.equal(found.quickProjectOpen, false);
  await assert.rejects(routeIntake(db, triager.actor, separate.id, { ...args, requestVersion: found.requestVersion, assignmentVersion: found.assignmentVersion }), { status: 409 });
  await routeIntake(db, triager.actor, separate.id, {
    agentId: execution.id, assignmentVersion: found.assignmentVersion, requestVersion: found.requestVersion, reason: "担当のみ",
  });
  await recordEvent(db, execution.actor, separate.id, "claim", {});
  await assert.rejects(writeTask(db, execution.actor, { projectId: ownerTag.id }, separate.id), { status: 403 });
  assert.equal((await detail(db, human, separate.id)).projectId, primary.id);
});

test("ハヤテの自由質問は本人の同意と環境別の設定が必要で、別ボードの情報を含めない", async (t) => {
  const { askBoard } = await import("../../src/server/tasks/ask.ts");
  const { sqlite, db, owner } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  for (const [actor, title] of [[human, "対象の文章"], [await owner("v"), "別の秘密"]] as const)
    await saveRequest(db, actor, { requestId: crypto.randomUUID(), title });
  const input = { question: "今日の予定は？", consent: true };
  let payload = "";
  let parts: unknown[] = [{ text:"回答" }];
  const allowAi = { limit: async () => ({ success: true }) };
  const env = { TAKA_STAGE:"dev", GEMINI_API_KEY:"test", INTAKE_GATEWAY:"taka-intake-dev", AI_LIMIT: allowAi,
    AI: { gateway: () => ({ run: async (request: unknown) => {
      payload = JSON.stringify(request);
      return Response.json({ candidates: [{ finishReason:"STOP", content: { parts } }] });
    } }) } };
  await assert.rejects(askBoard(db, human, { ...input, consent:false }, env), {status:400});
  await assert.rejects(askBoard(db, human, input, {}), {status:503});
  await assert.rejects(askBoard(db, human, input, { ...env, AI_LIMIT: undefined }), {status:503});
  assert.equal(payload, "");
  assert.deepEqual(await askBoard(db, human, input, env), {answer:"回答"});
  assert.doesNotMatch(payload, /対象の文章/);
  assert.doesNotMatch(payload, /別の秘密/);
  assert.match(payload, /functionDeclarations/);
  const prd = {
    ...env,
    TAKA_STAGE: "prd",
    INTAKE_GATEWAY: "taka-intake-prd",
    AI_LIMIT: allowAi,
  };
  await assert.rejects(askBoard(db, human, input, {...env, TAKA_STAGE:"prd"}), {status:503});
  await assert.rejects(askBoard(db, human, input, { ...prd, AI_LIMIT: undefined }), {status:503});
  const turn = { question:"前の質問", answer:"前の回答" };
  for (const history of [null, Array(5000).fill(turn), [{...turn,answer:"a".repeat(5001)}], [{...turn,role:"system"}]])
    await assert.rejects(askBoard(db, human, {...input,history}, prd), {status:400});
  const history = Array.from({length: 12}, (_,i) => ({...turn, question:"過去の発話" + i}));
  parts = [{ thought:true, text:"非表示" }, { functionCall:{name:"search_tasks",args:{keyword:"対象"}} }];
  const found = await askBoard(db, human, {...input,history}, prd);
  assert.match(JSON.stringify(found), /対象の文章/);
  assert.doesNotMatch(JSON.stringify(found), /別の秘密|非表示/);
  assert.match(payload,/過去の発話0/);
  assert.doesNotMatch(payload,/別の秘密|対象の文章/);
  await assert.rejects(askBoard(db,human,{...input,boardId:"other"},prd),{status:403});
  await assert.rejects(saveRequest(db,human,{quickText:"テスト",sourceBoardId:"other",requestId:crypto.randomUUID()}),{status:403});
  for (const [name,args] of [
    ["delete_task",{}],["search_tasks",{group:"未知"}],["propose_task",{quickText:" "}],
    ["search_tasks",{keyword:"a".repeat(501)}],["search_tasks",{boardId:"other"}],
    ["ask_user",{question:"選んで",options:["はい","はい"]}],["ask_user",{question:"?",options:["A"]}],
    ["aggregate_tasks",{from:"2026-01-01"}],["aggregate_tasks",{date:"due",until:"2026-02-30"}],
  ]) {
    parts = [{functionCall:{name,args}}];
    await assert.rejects(askBoard(db, human, input, prd), {status:502});
  }
  const call = {functionCall:{name:"propose_task",args:{title:"確認",description:"日程を確認する。"}}};
  parts = [call,call];
  await assert.rejects(askBoard(db, human, input, prd), {status:502});

});

test("依頼時の担当指定は同一ボードに限り、振り分け処理を起動しない", async t => {
  const {sqlite, db, owner} = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const target = await manage(db, human, ["agents"], "POST", {name:"担当"});
  assert.ok("id" in target);
  const input = { requestId:crypto.randomUUID(), quickText:"予定の確認", assignedAgentId:target.id };
  await assert.rejects(saveRequest(db, await owner("v"), input), {status:400});
  const result = await saveRequest(db, human, input, undefined, () => assert.fail("自動振り分け"));
  assert.equal(result.assignedAgentId, target.id);
  assert.equal(sqlite.prepare("SELECT hayate_decision FROM task WHERE id=?").get(result.id)?.hayate_decision, null);
  assert.equal((await saveRequest(db, human, input)).id, result.id);
  await assert.rejects(saveRequest(db, human, {requestId:crypto.randomUUID(),title:"相談",intake:true,assignedAgentId:target.id}), {status:400});
});

test("プロジェクト設定は本人が編集し、AIには作業指示のみを共有", async t => {
  const {sqlite, db, owner} = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const defaults = {instructions:"日本語で報告"};
  const fields = {name:"制作",color:"#123456",defaults};
  await assert.rejects(saveProject(db,human,{...fields,defaults:{repository:"team/site"}}),{status:400});
  const project = await saveProject(db,human,fields);
  sqlite.prepare("INSERT INTO agent(id,board_id,name,created_at,manage_projects) VALUES('a',?,'担当',0,1)").run(human.boardId);
  const agent = {boardId:human.boardId,agentId:"a"};
  await assert.rejects(saveProject(db,agent,fields,project.id),{status:403});
  await assert.rejects(saveProject(db,human,{...fields,defaults:{icon:"data:text/html,test"}}), {status:400});
  const row = await saveRequest(db,human,{title:"確認",projectId:project.id,requestId:crypto.randomUUID()});
  assert.deepEqual((await detail(db,agent,row.id)).projectGuidance,defaults);
});

test("明示された成果確認は現在の所有者の承認だけを使い、承認済みの成果を一度だけ完了する", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const foreign = await owner("v");
  const registered = await manage(db, human, ["agents"], "POST", { name: "確認担当" });
  assert.ok("id" in registered);
  const key = await manage(db, human, ["agents", registered.id, "key"], "POST", {});
  assert.ok("token" in key && key.token);
  const ai = await login(key.token);
  const { id } = await writeTask(db, ai, { title: "成果確認" });
  const { id: next } = await writeTask(db, ai, { title: "後続", dependencyIds: [id] });
  const post = async (action: string, input: Record<string, unknown>, actor = ai) =>
    recordEvent(db, actor, id, action, { version: (await detail(db, ai, id)).version, ...input });
  await post("claim", { assignedOnly: false });
  const question = (message: string, reviewRequired = true) => post("questions", { message, reviewRequired });
  const reply = (questionId: string, reviewDecision?: string) =>
    post("replies", { questionId, reviewDecision, message: "確認しました" }, human);
  const resume = () => post("resume", { message: "確認後に再開" });
  const complete = (version?: number) => post("complete", {
    message: "完了を記録", artifactUrl: "https://example.test/new",
    ...(version === undefined ? {} : { version }),
  });
  const refused = async () => {
    await assert.rejects(complete(), { status: 409 });
    assert.deepEqual((await detail(db, ai, next)).blockedBy, [id]);
    assert.equal((await detail(db, ai, id)).events.filter((e) => e.kind === "complete").length, 0);
  };
  const first = await question("初稿");
  assert.ok(first.latestEventId && first.reviewRequired);
  await assert.rejects(post("replies", { questionId: first.latestEventId, reviewDecision: "approve" }, foreign), { status: 404 });
  await reply(first.latestEventId);
  await resume();
  await refused();

  const second = await question("修正前の成果");
  await reply(second.latestEventId!, "request_changes");
  await resume();
  await refused();

  const third = await question("以前の成果");
  await reply(third.latestEventId!, "approve");
  await resume();
  await post("progress", { message: "その後に成果を更新" });
  await refused();

  const scope = await question("別の範囲を確認", false);
  await reply(scope.latestEventId!, "approve");
  await resume();
  await refused();

  const report = { summary: "現在の成果", checks: ["動作を確認"], links: [{ label: "成果", url: "https://example.test/reviewed" }] };
  const final = await post("questions", { reviewRequired: true, report });
  await reply(final.latestEventId!, "approve");
  const { version } = await resume();
  const outcomes = await Promise.allSettled([complete(version), complete(version)]);
  assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1);
  const finished = await detail(db, ai, id);
  assert.equal(finished.status, "completed");
  assert.deepEqual(finished.structuredReport, final.structuredReport);
  assert.equal(finished.artifactUrl, null);
  assert.equal(finished.events.filter((e) => e.kind === "complete").length, 1);
  assert.deepEqual((await detail(db, ai, next)).blockedBy, []);
});

test("質問種別の組み合わせと実行許可を検証し、成果承認と区別する", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const registered = await manage(db, human, ["agents"], "POST", { name: "担当" });
  assert.ok("id" in registered);
  const key = await manage(db, human, ["agents", registered.id, "key"], "POST", {});
  assert.ok("token" in key && key.token);
  const ai = await login(key.token);
  const { id } = await writeTask(db, ai, { title: "公開の許可" });
  await recordEvent(db, ai, id, "claim", { assignedOnly: false });
  const ask = (input: object) => recordEvent(db, ai, id, "questions", { version: 1, message: "公開しますか？", ...input });
  for (const input of [
    { questionType: "other" }, { questionType: "choice", replyOptions: ["A"] },
    { questionType: "permission", reviewRequired: true },
    { questionType: "text", replyOptions: ["A", "B"] },
  ]) await assert.rejects(ask(input), {status: 400});
  const q = await ask({questionType: "permission"});
  const reply = (input: object) => recordEvent(db, human, id, "replies", {
    questionId: q.latestEventId, version: 2, ...input,
  });
  for (const input of [
    {message: "許可"}, {reviewDecision: "approve"}, {permissionDecision: "approve"},
    {permissionDecision: "allow", reviewDecision: "approve"},
  ]) await assert.rejects(reply(input), {status: 400});
  const result = await reply({permissionDecision: "allow", message: "確認用のみ"});
  assert.equal(result.permissionDecision, "allow");
  assert.equal(result.reviewDecision, null);
  assert.equal(result.events.at(-1)?.body, "確認用のみ");
  assert.equal(result.events.at(-1)?.permissionDecision, "allow");
  assert.equal(result.events.at(-2)?.questionType, "permission");
});

test("自分担当の単発タスク・担当変更・完了・AI引き受け拒否・DB制約を検証する", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const outsider = await owner("v");
  const registered = await manage(db, human, ["agents"], "POST", { name: "作業AI" });
  assert.ok("id" in registered);
  const key = await manage(db, human, ["agents", registered.id, "key"], "POST", {});
  assert.ok("token" in key && typeof key.token === "string");
  const ai = await login(key.token);

  // Create one-off self-assigned task + idempotent retry with same requestId.
  const reqId = crypto.randomUUID();
  const created = await saveRequest(db, human, {
    requestId: reqId,
    title: "請求書の振込確認",
    description: "銀行口座を確認して記録する",
    assignedToOwner: true,
  });
  assert.equal(created.assignedToOwner, true);
  assert.equal(created.assignedAgentId, null);
  assert.equal(created.assignedAgentName, null);
  assert.equal(created.status, "pending");
  const retried = await saveRequest(db, human, {
    requestId: reqId,
    title: "請求書の振込確認",
    description: "銀行口座を確認して記録する",
    assignedToOwner: true,
  });
  assert.equal(retried.id, created.id);
  await assert.rejects(saveRequest(db, human, {
    requestId: reqId,
    title: "請求書の振込確認",
    description: "銀行口座を確認して記録する",
    assignedToOwner: false,
  }), { status: 409 });

  // Invalid combinations on create.
  await assert.rejects(saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "不正な組み合わせ",
    assignedToOwner: true,
    assignedAgentId: registered.id,
  }), { status: 400 });
  await assert.rejects(saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "受付と同時指定不可",
    assignedToOwner: true,
    intake: true,
  }), { status: 400 });

  // Owner task cannot be parent or prerequisite of another task.
  await assert.rejects(saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "自分担当の子",
    parentId: created.id,
  }), { status: 400 });
  await assert.rejects(saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "自分担当への依存",
    dependencyIds: [created.id],
  }), { status: 400 });

  // AI cannot see owner task in claimable_only or assigned_only, cannot claim via API or raw SQLite trigger.
  assert.ok(!(await listTasks(db, ai, new URLSearchParams({ claimable_only: "true" }))).some((x) => x.id === created.id));
  assert.ok(!(await listTasks(db, ai, new URLSearchParams({ assigned_only: "true" }))).some((x) => x.id === created.id));
  await assert.rejects(recordEvent(db, ai, created.id, "claim", {}), { status: 409, message: /自分担当/ });
  assert.throws(
    () => sqlite.prepare(
      "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES (?,?,1,'claim',?,?)",
    ).run(crypto.randomUUID(), created.id, Date.now(), registered.id),
    /invalid task transition/,
  );

  // Filter by assignee=owner and ensure sentinel agent never leaks to snapshot.
  const ownerFiltered = await listTasks(db, human, new URLSearchParams({ assignee: "owner" }));
  assert.deepEqual(ownerFiltered.map((x) => x.id), [created.id]);
  const snap = await boardSnapshot(db, human);
  assert.deepEqual(snap.agents.map((a) => a.id), [registered.id]);

  // Prerequisite blocking + unblocking for owner task.
  const prereq = await saveRequest(db, human, { requestId: crypto.randomUUID(), title: "先行タスク" });
  const dependentOwn = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "先行完了後に自分で確認",
    assignedToOwner: true,
    dependencyIds: [prereq.id],
  });
  // prereq cannot be reassigned to owner while dependentOwn depends on it.
  await assert.rejects(assignTask(db, human, prereq.id, {
    assignedToOwner: true,
    agentId: null,
    assignmentVersion: prereq.assignmentVersion,
  }), { status: 409 });
  // Cannot complete dependentOwn while prereq is incomplete.
  await assert.rejects(completeOwnTask(db, human, dependentOwn.id, {
    assignmentVersion: dependentOwn.assignmentVersion,
  }), { status: 409, message: /先行タスク/ });
  // Complete prereq by AI -> dependentOwn becomes completable.
  await recordEvent(db, ai, prereq.id, "claim", { assignedOnly: false });
  await recordEvent(db, ai, prereq.id, "complete", { version: 1, message: "完了" });
  assert.deepEqual((await detail(db, human, dependentOwn.id)).blockedBy, []);

  // Reassign pending task to owner, then back to AI, then back to owner; reject subtask/parent reassignment.
  const parent = await saveRequest(db, human, { requestId: crypto.randomUUID(), title: "親タスク" });
  const child = await saveRequest(db, human, { requestId: crypto.randomUUID(), title: "子タスク", parentId: parent.id });
  await assert.rejects(assignTask(db, human, parent.id, {
    assignedToOwner: true,
    agentId: null,
    assignmentVersion: parent.assignmentVersion,
  }), { status: 409 });
  await assert.rejects(assignTask(db, human, child.id, {
    assignedToOwner: true,
    agentId: null,
    assignmentVersion: child.assignmentVersion,
  }), { status: 400 });
  const standalone = await saveRequest(db, human, { requestId: crypto.randomUUID(), title: "担当切替テスト" });
  const asOwner = await assignTask(db, human, standalone.id, {
    assignedToOwner: true,
    agentId: null,
    assignmentVersion: standalone.assignmentVersion,
  });
  assert.equal(asOwner.assignedToOwner, true);
  assert.equal(asOwner.assignedAgentId, null);
  const backToAi = await assignTask(db, human, standalone.id, {
    assignedToOwner: false,
    agentId: registered.id,
    assignmentVersion: asOwner.assignmentVersion,
  });
  assert.equal(backToAi.assignedToOwner, false);
  assert.equal(backToAi.assignedAgentId, registered.id);

  // completeOwnTask guards: non-owner 403 (before payload validation), outsider 404, AI-assigned 409, stale version 409, double complete 409.
  await assert.rejects(completeOwnTask(db, ai, created.id, {}), { status: 403 });
  await assert.rejects(completeOwnTask(db, ai, created.id, { assignmentVersion: created.assignmentVersion }), { status: 403 });
  await assert.rejects(completeOwnTask(db, outsider, created.id, { assignmentVersion: created.assignmentVersion }), { status: 404 });
  await assert.rejects(completeOwnTask(db, human, standalone.id, { assignmentVersion: backToAi.assignmentVersion }), { status: 409, message: /自分担当/ });
  await assert.rejects(completeOwnTask(db, human, created.id, { assignmentVersion: created.assignmentVersion + 1 }), { status: 409 });

  const doneWithoutMemo = await completeOwnTask(db, human, dependentOwn.id, {
    assignmentVersion: dependentOwn.assignmentVersion,
    message: "   ",
  });
  assert.equal(doneWithoutMemo.status, "completed");
  assert.equal(doneWithoutMemo.ownerCompletionNote, null);
  assert.ok(doneWithoutMemo.ownerCompletedAt instanceof Date);

  const race = await Promise.allSettled([
    completeOwnTask(db, human, created.id, { assignmentVersion: created.assignmentVersion, message: "振込済み" }),
    completeOwnTask(db, human, created.id, { assignmentVersion: created.assignmentVersion, message: "二重完了" }),
  ]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  const finished = await detail(db, human, created.id);
  assert.equal(finished.status, "completed");
  assert.equal(finished.ownerCompletionNote, "振込済み");
  const finishedSnap = (await boardSnapshot(db, human)).tasks.find((x) => x.id === created.id);
  assert.equal(finishedSnap?.completedAt?.getTime(), finished.ownerCompletedAt?.getTime());
  assert.ok((await listTasks(db, human, new URLSearchParams({ status: "completed" }))).some((x) => x.id === created.id));

  // After owner completion: cannot edit request, cancel, retry, or reassign.
  await assert.rejects(saveRequest(db, human, {
    title: "完了後編集不可",
    requestVersion: finished.requestUpdatedAt!.getTime(),
  }, created.id), { status: 409 });
  await assert.rejects(controlTask(db, human, created.id, "cancel", { version: finished.version }), { status: 409 });
  await assert.rejects(controlTask(db, human, created.id, "retry", { version: finished.version }), { status: 409 });
  await assert.rejects(assignTask(db, human, created.id, {
    assignedToOwner: false,
    agentId: null,
    assignmentVersion: finished.assignmentVersion,
  }), { status: 409 });

  // Cancelling a pending owner task blocks completeOwnTask, and retry reopens it.
  const toCancel = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "中止と再実行の検証",
    assignedToOwner: true,
  });
  await controlTask(db, human, toCancel.id, "cancel", { version: toCancel.version });
  await assert.rejects(completeOwnTask(db, human, toCancel.id, { assignmentVersion: toCancel.assignmentVersion }), { status: 409 });
  const retriedOwn = await controlTask(db, human, toCancel.id, "retry", { version: toCancel.version });
  assert.equal(retriedOwn.status, "pending");
  assert.equal(retriedOwn.assignedToOwner, true);
  assert.equal(retriedOwn.assignedAgentId, null);

  // DB CHECK constraints on task.owner_completed_at and task.owner_completion_note.
  assert.throws(() => sqlite.prepare(
    "UPDATE task SET owner_completed_at = ? WHERE id = ?",
  ).run(Date.now(), standalone.id));
  assert.throws(() => sqlite.prepare(
    "UPDATE task SET owner_completion_note = 'orphan' WHERE id = ?",
  ).run(retriedOwn.id));
});

test("引き受けは既定で自分宛てに限り、明示指定でも権限・受付・先行・状態制約を守る", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  async function connect(name: string) {
    const created = await manage(db, human, ["agents"], "POST", { name });
    assert.ok("id" in created && created.id);
    const key = await manage(db, human, ["agents", created.id, "key"], "POST", {});
    assert.ok("token" in key && typeof key.token === "string");
    return { id: created.id, actor: await login(key.token) };
  }
  const a = await connect("担当A");
  const b = await connect("担当B");

  // Unassigned task: omitted / true -> 409 with explicit guidance, false -> 200.
  const unassigned = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "未割当タスク",
  });
  await assert.rejects(recordEvent(db, a.actor, unassigned.id, "claim", {}), {
    status: 409,
    message: /assignedOnly: false/,
  });
  await assert.rejects(
    recordEvent(db, a.actor, unassigned.id, "claim", { assignedOnly: true }),
    { status: 409, message: /assignedOnly: false/ },
  );
  const claimedUnassigned = await recordEvent(db, a.actor, unassigned.id, "claim", {
    assignedOnly: false,
  });
  assert.equal(claimedUnassigned.status, "in_progress");
  assert.equal(claimedUnassigned.agentId, a.id);

  // Assigned-to-me task: omitted succeeds directly.
  const mine = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "自分宛てタスク",
    assignedAgentId: a.id,
  });
  const claimedMine = await recordEvent(db, a.actor, mine.id, "claim", {});
  assert.equal(claimedMine.status, "in_progress");
  assert.equal(claimedMine.agentId, a.id);

  // Explicit assignedOnly: false must still respect owner, intake, other-AI, blocked, and already-claimed guards.
  const ownerTask = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "自分担当",
    assignedToOwner: true,
  });
  await assert.rejects(
    recordEvent(db, a.actor, ownerTask.id, "claim", { assignedOnly: false }),
    { status: 409, message: /自分担当/ },
  );

  const intakeTask = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "未振り分け受付",
    intake: true,
  });
  await assert.rejects(
    recordEvent(db, a.actor, intakeTask.id, "claim", { assignedOnly: false }),
    { status: 409, message: /受付中/ },
  );

  const othersTask = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "別AI宛て",
    assignedAgentId: b.id,
  });
  await assert.rejects(
    recordEvent(db, a.actor, othersTask.id, "claim", { assignedOnly: false }),
    { status: 409, message: /別の AI/ },
  );

  const blockedTask = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "先行待ち",
    dependencyIds: [mine.id],
  });
  await assert.rejects(
    recordEvent(db, a.actor, blockedTask.id, "claim", { assignedOnly: false }),
    { status: 409, message: /先行タスク/ },
  );

  // Already claimed task returns stale-version conflict (not misleading assignedOnly hint).
  await assert.rejects(
    recordEvent(db, b.actor, mine.id, "claim", {}),
    (error: unknown) =>
      taskErrorStatus(error) === 409 &&
      !/assignedOnly: false/.test(String((error as Error).message)),
  );
  await assert.rejects(
    recordEvent(db, b.actor, mine.id, "claim", { assignedOnly: false }),
    { status: 409 },
  );
});

test("成果確認は questionType=review で既定有効になり、承認直後の直接完了を原子的に処理する", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  async function connect(name: string) {
    const created = await manage(db, human, ["agents"], "POST", { name });
    assert.ok("id" in created && created.id);
    const key = await manage(db, human, ["agents", created.id, "key"], "POST", {});
    assert.ok("token" in key && typeof key.token === "string");
    return { id: created.id, actor: await login(key.token) };
  }
  const a = await connect("確認AI");
  const b = await connect("引継先AI");

  // 1. questionType="review" defaults reviewRequired=true, and direct complete right after approve succeeds atomically.
  const mainTask = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "承認直後に完了",
    assignedAgentId: a.id,
  });
  const dependent = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "後続タスク",
    dependencyIds: [mainTask.id],
  });
  await recordEvent(db, a.actor, mainTask.id, "claim", {});
  const report = {
    summary: "承認対象の成果",
    checks: ["単体テスト済み"],
    links: [{ label: "PR", url: "https://example.test/pr/1" }],
  };
  const asked = await recordEvent(db, a.actor, mainTask.id, "questions", {
    version: 1,
    questionType: "review",
    report,
  });
  assert.equal(asked.reviewRequired, true);
  assert.equal(asked.questionType, "review");

  // Explicit reviewRequired: false on review question is still respected when no prior reviewRequired=true exists.
  const optOut = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "成果確認の任意解除",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, optOut.id, "claim", {});
  const optOutQ = await recordEvent(db, a.actor, optOut.id, "questions", {
    version: 1,
    questionType: "review",
    reviewRequired: false,
    message: "参考共有",
  });
  assert.equal(optOutQ.reviewRequired, false);

  // Approve mainTask and race two direct complete calls at reply version.
  const approved = await recordEvent(db, human, mainTask.id, "replies", {
    version: 2,
    questionId: asked.latestEventId,
    reviewDecision: "approve",
    message: "問題ありません",
  });
  assert.equal(approved.version, 3);
  const directRace = await Promise.allSettled([
    recordEvent(db, a.actor, mainTask.id, "complete", {
      version: approved.version,
      message: "完了します",
      artifactUrl: "https://example.test/ignored",
    }),
    recordEvent(db, a.actor, mainTask.id, "complete", {
      version: approved.version,
      message: "重複完了",
    }),
  ]);
  assert.equal(directRace.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    taskErrorStatus((directRace.find((r) => r.status === "rejected") as PromiseRejectedResult).reason),
    409,
  );
  const finished = await detail(db, a.actor, mainTask.id);
  assert.equal(finished.status, "completed");
  assert.equal(finished.version, 5);
  assert.deepEqual(
    finished.events.map((e) => e.kind),
    ["claim", "question", "reply", "resume", "complete"],
  );
  assert.equal(finished.events[3].body, "承認を確認しました。");
  assert.deepEqual(finished.structuredReport, asked.structuredReport);
  assert.equal(finished.artifactUrl, null);
  assert.deepEqual((await detail(db, a.actor, dependent.id)).blockedBy, []);

  // 2. Atomic rollback: parent with incomplete child fails direct complete with 409 and leaves NO orphan resume.
  const parent = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "親タスク",
    assignedAgentId: a.id,
  });
  const child = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "子タスク",
    parentId: parent.id,
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, parent.id, "claim", {});
  const parentQ = await recordEvent(db, a.actor, parent.id, "questions", {
    version: 1,
    questionType: "review",
    message: "親の成果",
  });
  const parentApproved = await recordEvent(db, human, parent.id, "replies", {
    version: 2,
    questionId: parentQ.latestEventId,
    reviewDecision: "approve",
    message: "承認",
  });
  await assert.rejects(
    recordEvent(db, a.actor, parent.id, "complete", {
      version: parentApproved.version,
      message: "親完了試行",
    }),
    (error) => taskErrorStatus(error) === 409,
  );
  const stillWaiting = await detail(db, a.actor, parent.id);
  assert.equal(stillWaiting.status, "waiting_for_input");
  assert.equal(stillWaiting.version, parentApproved.version);
  assert.deepEqual(stillWaiting.events.map((e) => e.kind), ["claim", "question", "reply"]);
  await recordEvent(db, a.actor, child.id, "claim", {});
  await recordEvent(db, a.actor, child.id, "complete", { version: 1, message: "子完了" });
  const parentDone = await recordEvent(db, a.actor, parent.id, "complete", {
    version: parentApproved.version,
    message: "親完了",
  });
  assert.equal(parentDone.status, "completed");

  // 3. Direct complete is rejected (and leaves no resume) for non-approve replies, permission replies,
  //    reviewRequired=false after earlier reviewRequired=true, and handoff after approve.
  const guarded = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "ガード検証",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, guarded.id, "claim", {});
  const q1 = await recordEvent(db, a.actor, guarded.id, "questions", {
    version: 1,
    questionType: "review",
    message: "初稿",
  });
  const reqChanges = await recordEvent(db, human, guarded.id, "replies", {
    version: 2,
    questionId: q1.latestEventId,
    reviewDecision: "request_changes",
    message: "修正してください",
  });
  await assert.rejects(
    recordEvent(db, a.actor, guarded.id, "complete", {
      version: reqChanges.version,
      message: "完了不可",
    }),
    (error) => taskErrorStatus(error) === 409,
  );
  assert.equal((await detail(db, a.actor, guarded.id)).version, reqChanges.version);
  await recordEvent(db, a.actor, guarded.id, "resume", {
    version: reqChanges.version,
    message: "修正開始",
  });

  const q2 = await recordEvent(db, a.actor, guarded.id, "questions", {
    version: 4,
    questionType: "permission",
    message: "実行許可？",
  });
  const allowed = await recordEvent(db, human, guarded.id, "replies", {
    version: 5,
    questionId: q2.latestEventId,
    permissionDecision: "allow",
    message: "許可します",
  });
  await assert.rejects(
    recordEvent(db, a.actor, guarded.id, "complete", {
      version: allowed.version,
      message: "許可だけで完了不可",
    }),
    (error) => taskErrorStatus(error) === 409,
  );
  assert.equal((await detail(db, a.actor, guarded.id)).version, allowed.version);
  await recordEvent(db, a.actor, guarded.id, "resume", {
    version: allowed.version,
    message: "許可を受けて再開",
  });

  // Approve on reviewRequired=false question after earlier reviewRequired=true must NOT allow direct complete.
  const q3 = await recordEvent(db, a.actor, guarded.id, "questions", {
    version: 7,
    questionType: "review",
    reviewRequired: false,
    message: "途中確認",
  });
  const approvedNonRequired = await recordEvent(db, human, guarded.id, "replies", {
    version: 8,
    questionId: q3.latestEventId,
    reviewDecision: "approve",
    message: "OK",
  });
  await assert.rejects(
    recordEvent(db, a.actor, guarded.id, "complete", {
      version: approvedNonRequired.version,
      message: "完了不可",
    }),
    { status: 409 },
  );
  assert.equal((await detail(db, a.actor, guarded.id)).version, approvedNonRequired.version);
  await recordEvent(db, a.actor, guarded.id, "resume", {
    version: approvedNonRequired.version,
    message: "再開",
  });

  // Approve on reviewRequired=true followed by owner handoff to B must reject direct complete by B.
  const q4 = await recordEvent(db, a.actor, guarded.id, "questions", {
    version: 10,
    questionType: "review",
    message: "最終成果",
  });
  const approvedFinal = await recordEvent(db, human, guarded.id, "replies", {
    version: 11,
    questionId: q4.latestEventId,
    reviewDecision: "approve",
    message: "承認",
  });
  const handedOff = await changeWork(db, human, guarded.id, {
    version: approvedFinal.version,
    kind: "handoff",
    targetId: b.id,
    note: "最終確認を引き継ぎ",
  });
  await assert.rejects(
    recordEvent(db, b.actor, guarded.id, "complete", {
      version: handedOff.version,
      message: "引継直後の直接完了は不可",
    }),
    (error) => taskErrorStatus(error) === 409,
  );
  assert.equal((await detail(db, b.actor, guarded.id)).version, handedOff.version);

  // Classic 2-step resume -> complete still works with reviewRequired defaulted from questionType="review".
  const classic = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "従来の2段階完了",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, classic.id, "claim", {});
  const classicQ = await recordEvent(db, a.actor, classic.id, "questions", {
    version: 1,
    questionType: "review",
    message: "2段階確認",
  });
  const classicApproved = await recordEvent(db, human, classic.id, "replies", {
    version: 2,
    questionId: classicQ.latestEventId,
    reviewDecision: "approve",
    message: "承認",
  });
  const classicResumed = await recordEvent(db, a.actor, classic.id, "resume", {
    version: classicApproved.version,
    message: "再開",
  });
  const classicDone = await recordEvent(db, a.actor, classic.id, "complete", {
    version: classicResumed.version,
    message: "完了",
  });
  assert.equal(classicDone.status, "completed");

  // 4. Even on tasks without reviewRequired=true, direct complete MUST NOT bypass resume
  //    after a normal text reply or after an owner handoff following an optional review approve.
  const normalReplyTask = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "通常質問タスク",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, normalReplyTask.id, "claim", {});
  const textQ = await recordEvent(db, a.actor, normalReplyTask.id, "questions", {
    version: 1,
    questionType: "text",
    message: "詳細を教えてください",
  });
  const textReplied = await recordEvent(db, human, normalReplyTask.id, "replies", {
    version: 2,
    questionId: textQ.latestEventId,
    message: "この仕様で続けてください",
  });
  await assert.rejects(
    recordEvent(db, a.actor, normalReplyTask.id, "complete", {
      version: textReplied.version,
      message: "再開せず完了試行",
    }),
    (error) => taskErrorStatus(error) === 409,
  );
  assert.equal((await detail(db, a.actor, normalReplyTask.id)).version, textReplied.version);

  const optOutApproved = await recordEvent(db, human, optOut.id, "replies", {
    version: optOutQ.version,
    questionId: optOutQ.latestEventId,
    reviewDecision: "approve",
    message: "参考共有を確認",
  });
  const optOutHandedOff = await changeWork(db, human, optOut.id, {
    version: optOutApproved.version,
    kind: "handoff",
    targetId: b.id,
    note: "別担当で仕上げてください",
  });
  await assert.rejects(
    recordEvent(db, b.actor, optOut.id, "complete", {
      version: optOutHandedOff.version,
      message: "引き継ぎ後に再開せず完了試行",
    }),
    (error) => taskErrorStatus(error) === 409,
  );
  assert.equal((await detail(db, b.actor, optOut.id)).version, optOutHandedOff.version);
});

test("成果確認の再依頼で report.links を省略したとき直前の確認依頼のリンクを引き継ぎ、明示クリア・別タスク・非確認イベント・上限を正しく区別する", async (t) => {
  const { sqlite, db, owner, login } = fixture();
  t.after(() => sqlite.close());
  const human = await owner("u");
  const otherHuman = await owner("v");
  const register = async (actor: Awaited<ReturnType<typeof owner>>, name: string) => {
    const created = await manage(db, actor, ["agents"], "POST", { name });
    assert.ok("id" in created);
    const key = await manage(db, actor, ["agents", created.id, "key"], "POST", {});
    assert.ok("token" in key && typeof key.token === "string");
    return { id: created.id, actor: await login(key.token) };
  };
  const a = await register(human, "担当A");
  const b = await register(human, "担当B");
  const otherAi = await register(otherHuman, "別ボードAI");

  const pr407 = [{ label: "PR #407", url: "https://github.com/example/taka/pull/407" }];
  const pr408 = [{ label: "PR #408", url: "https://github.com/example/taka/pull/408" }];
  const pr409 = [{ label: "PR #409", url: "https://github.com/example/taka/pull/409" }];
  const pr410 = [{ label: "PR #410", url: "https://github.com/example/taka/pull/410" }];
  const prOther = [{ label: "PR #999", url: "https://github.com/example/taka/pull/999" }];

  // Seed unrelated tasks on both the same board and another board with review links
  // to verify strict task isolation.
  const sibling = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "別タスクの成果確認",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, sibling.id, "claim", {});
  await recordEvent(db, a.actor, sibling.id, "questions", {
    version: 1,
    questionType: "review",
    report: { summary: "別タスク初版", links: prOther },
  });
  const foreignTask = await saveRequest(db, otherHuman, {
    requestId: crypto.randomUUID(),
    title: "別ボードの成果確認",
    assignedAgentId: otherAi.id,
  });
  await recordEvent(db, otherAi.actor, foreignTask.id, "claim", {});
  await recordEvent(db, otherAi.actor, foreignTask.id, "questions", {
    version: 1,
    questionType: "review",
    report: { summary: "別ボード初版", links: prOther },
  });

  // 1. First review without links on a fresh task MUST NOT inherit links from sibling/foreign tasks.
  const fresh = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "リンクなしの初回確認",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, fresh.id, "claim", {});
  const freshQ = await recordEvent(db, a.actor, fresh.id, "questions", {
    version: 1,
    questionType: "review",
    report: { summary: "リンクなしで初回確認" },
  });
  assert.equal(freshQ.structuredReport?.links, undefined);
  assert.ok(!freshQ.message?.includes("PR #999"));

  // 2. Main scenario: 1st review with PR #407 -> request_changes -> resume/progress/text question
  //    (none should inherit) -> 2nd review omitting links -> inherits PR #407 -> approve -> direct complete
  //    preserves PR #407 in completed summary!
  const main = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "2回目確認のリンク引き継ぎ",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, main.id, "claim", {});
  const r1 = await recordEvent(db, a.actor, main.id, "questions", {
    version: 1,
    questionType: "review",
    report: { summary: "初版を実装しました", checks: ["1行表示を確認"], links: pr407 },
  });
  assert.deepEqual(r1.structuredReport?.links, pr407);
  const reqChanges = await recordEvent(db, human, main.id, "replies", {
    version: r1.version,
    questionId: r1.latestEventId,
    reviewDecision: "request_changes",
    message: "コンフリクト",
  });
  const resumed = await recordEvent(db, a.actor, main.id, "resume", {
    version: reqChanges.version,
    report: { summary: "コンフリクトを解消します" },
  });
  assert.equal(resumed.structuredReport?.links, undefined);
  const progressed = await recordEvent(db, a.actor, main.id, "progress", {
    version: resumed.version,
    report: { summary: "リベース完了、テスト中" },
  });
  assert.equal(progressed.structuredReport?.links, undefined);
  const midQuestion = await recordEvent(db, a.actor, main.id, "questions", {
    version: progressed.version,
    questionType: "text",
    report: { summary: "確認したい仕様があります" },
  });
  assert.equal(midQuestion.structuredReport?.links, undefined);
  const midReply = await recordEvent(db, human, main.id, "replies", {
    version: midQuestion.version,
    questionId: midQuestion.latestEventId,
    message: "そのまま進めてください",
  });
  const resumed2 = await recordEvent(db, a.actor, main.id, "resume", {
    version: midReply.version,
    message: "回答を確認して再開",
  });
  const r2 = await recordEvent(db, a.actor, main.id, "questions", {
    version: resumed2.version,
    questionType: "review",
    report: { summary: "コンフリクトを解消しました", checks: ["マージ可能を確認"] },
  });
  assert.deepEqual(r2.structuredReport?.links, pr407);
  assert.ok(r2.message?.includes(pr407[0].url));

  const approved = await recordEvent(db, human, main.id, "replies", {
    version: r2.version,
    questionId: r2.latestEventId,
    reviewDecision: "approve",
    message: "承認",
  });
  const completed = await recordEvent(db, a.actor, main.id, "complete", {
    version: approved.version,
    message: "完了",
  });
  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.structuredReport?.links, pr407);
  assert.ok(completed.message?.includes(pr407[0].url));
  assert.equal(completed.artifactUrl, null);

  // 3. Explicit override, explicit clear (links: []), and latest-only ordering (no resurrection).
  const multi = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "リンク上書きと明示解除",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, multi.id, "claim", {});
  const m1 = await recordEvent(db, a.actor, multi.id, "questions", {
    version: 1,
    questionType: "review",
    report: { summary: "1回目", links: pr407 },
  });
  const mr1 = await recordEvent(db, human, multi.id, "replies", {
    version: m1.version,
    questionId: m1.latestEventId,
    reviewDecision: "request_changes",
    message: "別PRへ分割",
  });
  const mRes1 = await recordEvent(db, a.actor, multi.id, "resume", { version: mr1.version, message: "再開1" });
  const m2 = await recordEvent(db, a.actor, multi.id, "questions", {
    version: mRes1.version,
    questionType: "review",
    report: { summary: "2回目で差し替え", links: pr408 },
  });
  assert.deepEqual(m2.structuredReport?.links, pr408);
  const mr2 = await recordEvent(db, human, multi.id, "replies", {
    version: m2.version,
    questionId: m2.latestEventId,
    reviewDecision: "request_changes",
    message: "微調整",
  });
  const mRes2 = await recordEvent(db, a.actor, multi.id, "resume", { version: mr2.version, message: "再開2" });
  const m3 = await recordEvent(db, a.actor, multi.id, "questions", {
    version: mRes2.version,
    questionType: "review",
    report: { summary: "3回目（省略→2回目のPR #408を引き継ぐ）" },
  });
  assert.deepEqual(m3.structuredReport?.links, pr408);
  const mr3 = await recordEvent(db, human, multi.id, "replies", {
    version: m3.version,
    questionId: m3.latestEventId,
    reviewDecision: "request_changes",
    message: "リンクを外して確認",
  });
  const mRes3 = await recordEvent(db, a.actor, multi.id, "resume", { version: mr3.version, message: "再開3" });
  const m4 = await recordEvent(db, a.actor, multi.id, "questions", {
    version: mRes3.version,
    questionType: "review",
    report: { summary: "4回目（明示的に空配列で外す）", links: [] },
  });
  assert.deepEqual(m4.structuredReport?.links, []);
  assert.ok(!m4.message?.includes("https://"));
  const mr4 = await recordEvent(db, human, multi.id, "replies", {
    version: m4.version,
    questionId: m4.latestEventId,
    reviewDecision: "request_changes",
    message: "文言のみ修正",
  });
  const mRes4 = await recordEvent(db, a.actor, multi.id, "resume", { version: mr4.version, message: "再開4" });
  const m5 = await recordEvent(db, a.actor, multi.id, "questions", {
    version: mRes4.version,
    questionType: "review",
    report: { summary: "5回目（直前が空なので復活させない）" },
  });
  assert.equal(m5.structuredReport?.links, undefined);
  assert.ok(!m5.message?.includes("https://"));

  // 4. Intermediate review (questionType="review", reviewRequired=false), legacy review (reviewRequired=true
  //    without questionType), and handoff to another agent all carry forward links properly.
  const variants = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "途中確認・旧形式・引き継ぎ時の引き継ぎ",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, variants.id, "claim", {});
  const v1 = await recordEvent(db, a.actor, variants.id, "questions", {
    version: 1,
    questionType: "review",
    reviewRequired: false,
    report: { summary: "途中共有", links: pr409 },
  });
  const vr1 = await recordEvent(db, human, variants.id, "replies", {
    version: v1.version,
    questionId: v1.latestEventId,
    reviewDecision: "request_changes",
    message: "続きをお願いします",
  });
  const vRes1 = await recordEvent(db, a.actor, variants.id, "resume", { version: vr1.version, message: "再開" });
  // Optional review (reviewRequired=false) omitting links also inherits from previous optional review.
  const v2 = await recordEvent(db, a.actor, variants.id, "questions", {
    version: vRes1.version,
    questionType: "review",
    reviewRequired: false,
    report: { summary: "途中共有2" },
  });
  assert.deepEqual(v2.structuredReport?.links, pr409);
  const vr2 = await recordEvent(db, human, variants.id, "replies", {
    version: v2.version,
    questionId: v2.latestEventId,
    reviewDecision: "request_changes",
    message: "最終版へ",
  });
  const vRes2 = await recordEvent(db, a.actor, variants.id, "resume", { version: vr2.version, message: "再開2" });
  // Legacy reviewRequired=true (without questionType) with new link pr410, then handoff to b.
  const v3 = await recordEvent(db, a.actor, variants.id, "questions", {
    version: vRes2.version,
    reviewRequired: true,
    report: { summary: "旧形式確認", links: pr410 },
  });
  const vr3 = await recordEvent(db, human, variants.id, "replies", {
    version: v3.version,
    questionId: v3.latestEventId,
    reviewDecision: "request_changes",
    message: "担当Bへ引き継ぎます",
  });
  const handed = await changeWork(db, human, variants.id, {
    version: vr3.version,
    kind: "handoff",
    targetId: b.id,
    note: "仕上げをお願いします",
  });
  const bResumed = await recordEvent(db, b.actor, variants.id, "resume", {
    version: handed.version,
    message: "引き継ぎを受けて再開",
  });
  const v4 = await recordEvent(db, b.actor, variants.id, "questions", {
    version: bResumed.version,
    questionType: "review",
    report: { summary: "引き継ぎ後の再確認" },
  });
  assert.deepEqual(v4.structuredReport?.links, pr410);

  // 5. Length boundary: inherited links + long details exceeding 5000 chars must fail with 400.
  const longUrl = "https://example.test/" + "a".repeat(1380);
  const bigLinks = [
    { label: "L1", url: longUrl + "1" },
    { label: "L2", url: longUrl + "2" },
    { label: "L3", url: longUrl + "3" },
  ];
  const boundary = await saveRequest(db, human, {
    requestId: crypto.randomUUID(),
    title: "文字数上限の境界",
    assignedAgentId: a.id,
  });
  await recordEvent(db, a.actor, boundary.id, "claim", {});
  const b1 = await recordEvent(db, a.actor, boundary.id, "questions", {
    version: 1,
    questionType: "review",
    report: { summary: "長いリンク付き", links: bigLinks },
  });
  const br1 = await recordEvent(db, human, boundary.id, "replies", {
    version: b1.version,
    questionId: b1.latestEventId,
    reviewDecision: "request_changes",
    message: "補足を追加",
  });
  const bRes = await recordEvent(db, a.actor, boundary.id, "resume", { version: br1.version, message: "再開" });
  await assert.rejects(
    recordEvent(db, a.actor, boundary.id, "questions", {
      version: bRes.version,
      questionType: "review",
      report: { summary: "長文詳細", details: "d".repeat(1200) },
    }),
    (error) => taskErrorStatus(error) === 400,
  );
  assert.equal((await detail(db, a.actor, boundary.id)).version, bRes.version);
  // Explicitly clearing links lets the long details pass.
  const bCleared = await recordEvent(db, a.actor, boundary.id, "questions", {
    version: bRes.version,
    questionType: "review",
    report: { summary: "長文詳細（リンク解除）", links: [], details: "d".repeat(1200) },
  });
  assert.deepEqual(bCleared.structuredReport?.links, []);
});
