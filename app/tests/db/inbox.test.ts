import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import { recordPatrol, agentInbox, hasPendingReplies } from "../../src/server/tasks/inbox.ts";
import { searchHistory, controlTask, listTasks, recordEvent, saveRequest } from "../../src/server/tasks/service.ts";

test("自分宛ての未再開返信だけを読み出し、同じボードや他ボードへ漏らさない", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'), ('v','v@example.test')");
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = (id: string) => resolveActor(db, null, async () => id);
  const human = await owner("u");
  const other = await owner("v");
  async function connect(who: typeof human, name: string) {
    const ai = await manage(db, who, ["agents"], "POST", { name });
    assert.ok("id" in ai);
    const key = await manage(db, who, ["agents", ai.id, "key"], "POST", {});
    assert.ok("token" in key && key.token);
    return resolveActor(db, "Bearer " + key.token, async () => undefined);
  }
  const assignee = await connect(human, "担当");
  const last = () => sqlite.prepare("select last_patrol_at as at from agent where id=?").get(assignee.agentId!)?.at;
  await recordPatrol(db,assignee,new URLSearchParams("assigned_only=false"));
  assert.equal(last(),null);
  await recordPatrol(db,assignee,new URLSearchParams("assigned_only=true"));
  assert.equal(typeof last(),"number");
  const peer = await connect(human, "別担当");
  const foreign = await connect(other, "別ボード");
  const note = await saveRequest(db, human, { requestId: crypto.randomUUID(), title: "回答待ち" });
  await recordEvent(db, assignee, note.id, "claim", { assignedOnly: false });
  const question = await recordEvent(db, assignee, note.id, "questions", { version: 1, message: "対象は？" });
  assert.equal(await hasPendingReplies(db, assignee), false);
  const reply = await recordEvent(db, human, note.id, "replies", {
    version: 2,
    questionId: question.latestEventId,
    message: "ここだけの返答",
  });
  const snapshots = () => [
    sqlite.prepare("SELECT * FROM task_event ORDER BY id").all(),
    sqlite.prepare("SELECT agent_id, last_used_at FROM agent_credential ORDER BY agent_id").all(),
  ];
  const before = snapshots();
  assert.deepEqual(await agentInbox(db, assignee), {has_pending_replies:true,has_pending_actions:true,pending_replies:1});
  assert.deepEqual(await agentInbox(db, peer), {has_pending_replies:false,has_pending_actions:false});
  assert.equal(await hasPendingReplies(db, assignee), true);
  assert.equal(await hasPendingReplies(db, peer), false);
  assert.equal(await hasPendingReplies(db, foreign), false);
  // Independently prove both predicates; route-authenticated actors never mismatch these.
  assert.equal(await hasPendingReplies(db, { boardId: other.boardId, agentId: assignee.agentId! }), false);
  assert.equal(await hasPendingReplies(db, human), false);
  const filter = new URLSearchParams({ awaiting_agent_only: "true" });
  assert.deepEqual((await listTasks(db, assignee, filter)).map(t => t.id), [note.id]);
  assert.deepEqual(await listTasks(db, peer, new URLSearchParams({ awaiting_agent_only: "true", agentId: assignee.agentId! })), []);
  assert.deepEqual(await listTasks(db, foreign, filter), []);
  assert.deepEqual(await listTasks(db, assignee, new URLSearchParams({ awaiting_agent_only: "true", agentId: peer.agentId! })), []);
  await assert.rejects(listTasks(db, human, filter), { status: 403 });
  assert.deepEqual(snapshots(), before);
  await recordEvent(db, assignee, note.id, "resume", { version: reply.version, message: "再開" });
  assert.equal(await hasPendingReplies(db, assignee), false);
  assert.deepEqual(await listTasks(db, assignee, filter), []);
  await recordEvent(db, assignee, note.id, "complete", { version: 4, message: "完了" });
  assert.equal(await hasPendingReplies(db, assignee), false);
  assert.deepEqual(await listTasks(db, assignee, filter), []);

  // Cancellation preserves the reply as the latest historical event, but
  // neither indicates actionable work nor returns an inbox task.
  assert.deepEqual(await searchHistory(db,human,{q:"ここだけの返答"}),[note.id]);
  assert.deepEqual(await searchHistory(db,other,{q:"ここだけの返答"}),[]);
  await assert.rejects(searchHistory(db,peer,{q:"対象"}),{status:403});
  const reserved = await saveRequest(db,human,{title:"指定",assignedAgentId:assignee.agentId,requestId:crypto.randomUUID()});
  assert.deepEqual(await agentInbox(db, assignee), {has_pending_replies:false,has_pending_actions:true,assigned_ready:1});
  const assigned = new URLSearchParams("assigned_only=true");
  for (const who of [assignee, peer, foreign]) {
    const ready = await listTasks(db, who, assigned);
    const counts = await agentInbox(db, who);
    assert.equal(ready.length, "assigned_ready" in counts ? counts.assigned_ready : 0);
    assert.deepEqual(ready.map(item => item.id), who === assignee ? [reserved.id] : []);
  }
  await recordEvent(db,assignee,reserved.id,"claim",{});
  assert.deepEqual(await listTasks(db, assignee, assigned), []);
  assert.deepEqual(await agentInbox(db, assignee), {has_pending_replies:false,has_pending_actions:false,in_progress:1});
  const cancelled = await saveRequest(db, human, { requestId: crypto.randomUUID(), title: "中止" });
  await recordEvent(db, assignee, cancelled.id, "claim", { assignedOnly: false });
  const q = await recordEvent(db, assignee, cancelled.id, "questions", { version: 1, message: "対象は？" });
  const r = await recordEvent(db, human, cancelled.id, "replies", {
    version: 2, questionId: q.latestEventId, message: "全件",
  });
  assert.equal(await hasPendingReplies(db, assignee), true);
  const closed = await controlTask(db, human, cancelled.id, "cancel", { version: r.version });
  assert.equal(closed.status, "cancelled");
  assert.equal(closed.latestKind, "reply");
  assert.equal(await hasPendingReplies(db, assignee), false);
  assert.deepEqual(await listTasks(db, assignee, filter), []);
});
