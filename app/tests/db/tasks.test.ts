import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import {
  detail,
  listTasks,
  recordEvent,
  writeTask,
  boardSnapshot,
} from "../../src/server/tasks/service.ts";
import {
  artifact,
  value,
  parseBody,
} from "../../src/server/tasks/validation.ts";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES ('u'), ('v')",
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
  await recordEvent(db, worker, id, "claim", {});
  await assert.rejects(recordEvent(db, creator, id, "claim", {}), {
    status: 409,
  });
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
  const answer = { questionId: q.latestEventId, version: 2, message: "はい" };
  await assert.rejects(recordEvent(db, worker, id, "replies", answer), {
    status: 403,
  });
  await assert.rejects(
    recordEvent(db, human, id, "replies", { ...answer, message: "　" }),
    { status: 400 },
  );
  const answered = await recordEvent(db, human, id, "replies", answer);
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
