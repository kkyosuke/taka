import { health } from "../../src/server/health.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  unansweredQuestions,
  claimableTasks,
} from "../../src/server/db/queries.ts";
import { agentInbox } from "../../src/server/tasks/inbox.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";
import {
  assignTask,
  boardSnapshot,
  controlTask,
  detail,
  isStalled,
  listTasks,
  recordEvent,
  saveRequest,
  writeTask,
} from "../../src/server/tasks/service.ts";

const ai = { boardId: "b", agentId: "a" },
  human = { boardId: "b", userId: "u" };
const other = { boardId: "other", userId: "v" };
function setup(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES('u','u@example.test'),('v','v@example.test')",
  );
  migrateDomain(sqlite);
  sqlite.exec(
    "INSERT INTO board VALUES ('b','u',0),('other','v',0); INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','AI',0)",
  );
  const db = localDatabase(sqlite);
  const create = (input: Record<string, unknown> = {}) =>
    writeTask(db, ai, { title: "作業", ...input });
  const claim = (id: string) =>
    recordEvent(db, ai, id, "claim", { assignedOnly: false });
  const finish = (id: string) =>
    recordEvent(db, ai, id, "complete", { version: 1, message: "完了" });
  const ready = async () =>
    (await listTasks(db, ai, new URLSearchParams("claimable_only=true"))).map(
      (t) => t.id,
    );
  return { db, sqlite, create, claim, finish, ready };
}
const invalid = (e: unknown) => taskErrorStatus(e) === 400;
const conflict = (e: unknown) => taskErrorStatus(e) === 409;

test("未割当の受付依頼は着手候補から外し、担当の指定と解除を一覧と件数に反映する", async (t) => {
  const { db, sqlite, ready, claim } = setup(t);
  sqlite.exec("INSERT INTO agent(id,board_id,name,created_at) VALUES('peer','b','別担当',0),('foreign','other','別ボード',0)");
  const request = (intake: boolean) => saveRequest(db, human, {
    requestId: crypto.randomUUID(), title: "検証", description: "依頼内容", intake,
  });
  const normal = await request(false);
  const intake = await request(true);
  const check = async (assigned: boolean) => {
    const expected = assigned ? [normal.id, intake.id] : [normal.id];
    const candidates = async (agentId: string) =>
      (await claimableTasks(db, agentId, new Date())).map(row => row.taskId).sort();
    assert.deepEqual(await candidates(ai.agentId), expected.sort());
    assert.deepEqual((await ready()).sort(), expected);
    assert.deepEqual(await candidates("peer"), [normal.id]);
    assert.deepEqual(await candidates("foreign"), []);
    const mine = await listTasks(db, ai, new URLSearchParams("assigned_only=true"));
    assert.deepEqual(mine.map(row => row.id), assigned ? [intake.id] : []);
    const inbox = await agentInbox(db, ai);
    assert.equal("assigned_ready" in inbox ? inbox.assigned_ready : 0, mine.length);
  };
  await check(false);
  await assert.rejects(claim(intake.id), conflict);
  const assigned = await assignTask(db, human, intake.id, {
    agentId: ai.agentId, assignmentVersion: intake.assignmentVersion,
  });
  await check(true);
  await assignTask(db, human, intake.id, {
    agentId: null, assignmentVersion: assigned.assignmentVersion,
  });
  await check(false);
  await assert.rejects(claim(intake.id), conflict);
  await claim(normal.id);
  assert.deepEqual(await ready(), []);
});

test("優先度、期限の昇順、未設定、日付検証、再送時の差分", async (t) => {
  const { db, create, ready } = setup(t);
  const low = await create({ priority: "low", dueOn: "2000-02-29" });
  const normal = await create();
  const early = await create({ dueOn: "2001-01-01" });
  const urgent = await create({ priority: "urgent" });
  const late = await create({ dueOn: "2001-02-01" });
  const high = await create({ priority: "high" });
  assert.deepEqual(
    await ready(),
    [urgent, high, early, late, normal, low].map((r) => r.id),
  );
  assert.equal(early.overdue, true);
  assert.equal(normal.overdue, false);
  for (const attrs of [
    { priority: "max" },
    { dueOn: "2001-02-29" },
    { dependencyIds: ["a", "a"] },
    { dependencyIds: null },
  ])
    await assert.rejects(create(attrs), invalid);
  const req = {
    title: "依頼",
    requestId: crypto.randomUUID(),
    dueOn: "2028-01-01",
    priority: "high",
    dependencyIds: [low.id],
  };
  const item = await saveRequest(db, human, req);
  assert.equal((await saveRequest(db, human, req)).id, item.id);
  await assert.rejects(
    saveRequest(db, human, { ...req, priority: "low" }),
    conflict,
  );
  const edited = await saveRequest(
    db,
    human,
    {
      requestVersion: item.requestUpdatedAt!.getTime(),
      dependencyIds: [],
      dueOn: null,
    },
    item.id,
  );
  assert.deepEqual(edited.blockedBy, []);
  assert.equal(edited.dueOn, null);
});
test("深い親子関係、循環、別ボード参照、先行タスクとの複合循環を拒否", async (t) => {
  const { db, create } = setup(t);
  const root = await create();
  let last = root;
  for (let i = 0; i < 120; i++) last = await create({ parentId: last.id });
  assert.equal((await detail(db, ai, root.id)).childIds.length, 1);
  const foreign = await saveRequest(db, other, {
    title: "別",
    requestId: crypto.randomUUID(),
  });
  for (const id of [foreign.id, "unknown"]) {
    await assert.rejects(create({ parentId: id }), invalid);
    await assert.rejects(create({ dependencyIds: [id] }), invalid);
  }
  const edit = (id: string, input: Record<string, unknown>) =>
    writeTask(db, ai, input, id);
  await assert.rejects(edit(root.id, { parentId: last.id }), invalid);
  await assert.rejects(edit(root.id, { parentId: root.id }), invalid);
  await assert.rejects(edit(last.id, { dependencyIds: [root.id] }), invalid);
  await assert.rejects(
    create({ parentId: last.id, dependencyIds: [root.id] }),
    invalid,
  );
  const after = await create({ dependencyIds: [root.id] });
  await assert.rejects(edit(last.id, { dependencyIds: [after.id] }), invalid);
  assert.equal((await detail(db, ai, root.id)).parentId, null);
  assert.equal((await edit(last.id, { parentId: null })).parentId, null);
});
test("全先行の完了まで候補・直接引き受け・DB書き込みを拒否し、親の完了も保護", async (t) => {
  const { db, sqlite, create, claim, finish, ready } = setup(t);
  const parent = await create(),
    first = await create(),
    second = await create();
  const child = await create({
    parentId: parent.id,
    dependencyIds: [first.id, second.id],
  });
  await claim(parent.id);
  await assert.rejects(finish(parent.id), conflict);
  await assert.rejects(
    controlTask(db, human, parent.id, "cancel", { version: 1 }),
    conflict,
  );
  await claim(first.id);
  await finish(first.id);
  assert.deepEqual((await detail(db, ai, child.id)).blockedBy, [second.id]);
  assert.deepEqual(await ready(), [second.id]);
  assert.deepEqual(
    (await claimableTasks(db, "a", new Date())).map((t) => t.taskId),
    [second.id],
  );
  await assert.rejects(claim(child.id), conflict);
  assert.throws(
    () =>
      sqlite
        .prepare(
          "INSERT INTO task_event(id,task_id,kind,sequence,occurred_at,agent_id) VALUES ('bad',?,'claim',1,?,'a')",
        )
        .run(child.id, Date.now()),
    /invalid task transition/,
  );
  await claim(second.id);
  await finish(second.id);
  assert.deepEqual(await ready(), [child.id]);
  await claim(child.id);
  await assert.rejects(
    writeTask(db, ai, { dependencyIds: [] }, child.id),
    conflict,
  );
  await finish(child.id);
  await finish(parent.id);
  await assert.rejects(create({ parentId: parent.id }), invalid);
  assert.equal(
    (await controlTask(db, human, parent.id, "retry", { version: 2 })).retryOf,
    parent.id,
  );
});
test("中止は本人のみ。質問、進捗、再実行の重複と履歴の改変を防ぐ", async (t) => {
  const { db, create, claim, ready, sqlite } = setup(t);
  const { id } = await create({ priority: "high" });
  await claim(id);
  const question = await recordEvent(db, ai, id, "questions", {
    version: 1,
    message: "確認",
  });
  const v = { version: 2 };
  await assert.rejects(controlTask(db, ai, id, "cancel", v), { status: 403 });
  await assert.rejects(controlTask(db, other, id, "cancel", v), {
    status: 404,
  });
  await assert.rejects(
    controlTask(db, human, id, "cancel", { version: 1 }),
    conflict,
  );
  await assert.rejects(controlTask(db, human, id, "retry", v), conflict);
  const stopped = await controlTask(db, human, id, "cancel", v);
  assert.equal(stopped.status, "cancelled");
  assert.deepEqual(stopped.events, question.events);
  assert.deepEqual(await unansweredQuestions(db, "u"), []);
  await assert.rejects(
    recordEvent(db, human, id, "replies", {
      ...v,
      questionId: question.latestEventId,
      message: "回答",
    }),
    conflict,
  );
  assert.throws(
    () =>
      sqlite
        .prepare(
          "INSERT INTO task_event(id,task_id,kind,sequence,occurred_at,user_id,question_id,body) VALUES ('late',?,'reply',3,?,'u',?,'遅延')",
        )
        .run(id, Date.now(), question.latestEventId),
    /invalid task transition/,
  );
  const retry = () => controlTask(db, human, id, "retry", v);
  const [one, two] = await Promise.all([retry(), retry()]);
  assert.equal(one.id, two.id);
  assert.equal(one.priority, "high");
  assert.equal(one.agentId, null);
  assert.deepEqual(await ready(), [one.id]);
  assert.equal((await detail(db, human, id)).retryId, one.id);
  await controlTask(db, human, one.id, "cancel", { version: 0 });
  await assert.rejects(claim(one.id), conflict);
  assert.deepEqual(await ready(), []);
});
test("停滞は1時間以上進行中の場合のみ。質問、再開待ち、終了済みは除外", () => {
  const check = (status: string, latestKind: string, ms = 3600000) =>
    isStalled({ status, latestKind, updatedAt: new Date(0) }, new Date(ms));
  assert.ok(check("in_progress", "claim"));
  assert.ok(!check("in_progress", "claim", 3599999));
  assert.ok(!check("waiting_for_input", "reply"));
  assert.ok(!check("waiting_for_input", "question"));
  assert.ok(!check("cancelled", "reply"));
  assert.ok(!check("completed", "complete"));
});

test("接続の有効性と直近5分の通信を区別し、失効後は稼働とみなさない", async (t) => {
  const { db, sqlite } = setup(t);
  const lastSeen = Date.now() - 6 * 60_000;
  sqlite
    .prepare(
      "INSERT INTO agent_credential(id,agent_id,token_hash,created_at,expires_at,last_used_at) VALUES('a','a',?,0,?,?)",
    )
    .run("a".repeat(64), Date.now() + 86400000, lastSeen);
  const read = async () => (await boardSnapshot(db, human)).agents[0];
  assert.equal((await read()).recentlyActive, false);
  assert.equal((await read()).lastSeenAt?.getTime(), lastSeen);
  sqlite.prepare("UPDATE agent_credential SET last_used_at=?").run(Date.now());
  assert.equal((await read()).recentlyActive, true);
  sqlite.prepare("UPDATE agent_credential SET revoked_at=?").run(Date.now());
  assert.equal((await read()).recentlyActive, false);
});

test("先行タスクも中止された依頼を再実行しても、依存関係を勝手に解除しない", async (t) => {
  const { db, create, ready } = setup(t);
  const before = await create();
  const after = await create({ dependencyIds: [before.id] });
  await controlTask(db, human, before.id, "cancel", { version: 0 });
  await controlTask(db, human, after.id, "cancel", { version: 0 });
  await assert.doesNotReject(
    controlTask(db, human, after.id, "retry", { version: 0 }),
    "中止された先行タスクも保持したまま再実行できる",
  );
  // A repeated request must resolve to the same blocked task.
  const retry = await controlTask(db, human, after.id, "retry", { version: 0 });
  assert.deepEqual(retry.blockedBy, [before.id]);
  assert.deepEqual(await ready(), []);
  await saveRequest(
    db,
    human,
    { requestVersion: retry.requestUpdatedAt!.getTime(), dependencyIds: [] },
    retry.id,
  );
  assert.deepEqual(await ready(), [retry.id]);
});

test("担当 AI の返信候補は質問に紐付き、次の質問や自由回答には混入しない", async (t) => {
  const { db, sqlite, create, claim } = setup(t);
  const { id } = await create();
  await claim(id);
  const ask = { version: 1, message: "確認してください。" };
  const replyOptions = ["マージしました。", "却下しました。"];
  for (const invalidValue of [
    null,
    [],
    [""],
    ["あ", " あ "],
    ["1", "2", "3", "4", "5"],
  ]) {
    await assert.rejects(
      recordEvent(db, ai, id, "questions", {
        ...ask,
        replyOptions: invalidValue,
      }),
      invalid,
    );
  }
  await assert.rejects(
    recordEvent(db, ai, id, "progress", { ...ask, replyOptions }),
    invalid,
  );
  await assert.rejects(
    recordEvent(db, { ...ai, agentId: "not-assigned" }, id, "questions", {
      ...ask,
      replyOptions,
    }),
    (e: unknown) => taskErrorStatus(e) === 403,
  );
  const raw = sqlite.prepare(
    "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id,body,reply_options) VALUES('ev',?,2,?,?,'a','確認',?)",
  );
  assert.throws(
    () => raw.run(id, "progress", Date.now(), '["はい"]'),
    /invalid reply options/,
  );
  assert.throws(
    () => raw.run(id, "question", Date.now(), "[3]"),
    /invalid reply options/,
  );
  const question = await recordEvent(db, ai, id, "questions", {
    ...ask,
    replyOptions,
  });
  assert.deepEqual(question.events.at(-1)?.replyOptions, replyOptions);
  assert.deepEqual(
    (await boardSnapshot(db, human)).tasks[0].replyOptions,
    replyOptions,
  );
  const answer = {
    version: 2,
    questionId: question.latestEventId,
    message: "保留します。",
  };
  await assert.rejects(
    recordEvent(db, human, id, "replies", { ...answer, replyOptions }),
    invalid,
  );
  const sent = await recordEvent(db, human, id, "replies", answer);
  assert.equal(sent.replyOptions, null);
  t.mock.timers.enable({ apis: ["Date"], now: sent.updatedAt.getTime() + 3_599_999 });
  assert.equal((await detail(db, ai, id)).resumeOverdue, false);
  assert.equal((await health(db)).waiting, 0);
  t.mock.timers.tick(1);
  assert.equal((await detail(db, ai, id)).resumeOverdue, true);
  assert.equal((await health(db)).waiting, 1);
  t.mock.timers.reset();
  await recordEvent(db, ai, id, "resume", {
    version: 3,
    message: "了解しました。",
  });
  const next = await recordEvent(db, ai, id, "questions", {
    version: 4,
    message: "いつ再開しますか？",
  });
  assert.equal(next.replyOptions, null);
  assert.deepEqual(next.events[1].replyOptions, replyOptions);
});
