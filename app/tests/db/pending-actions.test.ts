import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { saveSchedule } from "../../src/server/schedules/service.ts";
import { changeWork, proposeWork } from "../../src/server/tasks/collaboration.ts";
import { agentInbox, getPendingActions } from "../../src/server/tasks/inbox.ts";
import { assignTask, controlTask, recordEvent, saveRequest } from "../../src/server/tasks/service.ts";

const hour = 3_600_000;
const slot = Date.parse("2025-02-03T23:00:00+09:00");
const owner = { boardId: "b", userId: "u" };
const ai = { boardId: "b", agentId: "a" };
const peer = { boardId: "b", agentId: "peer" };
const page = { limit: 20, offset: 0 };
const empty = { has_pending_replies: false, has_pending_actions: false };
const daily = {
  title: "定期点検", time_zone: "Asia/Tokyo",
  brief: { goal: "目的", work: "作業", done: "報告" },
  rule: { frequency: "daily" as const, hour: 23, minute: 0 },
};

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES('u','u@example.test'),('v','v@example.test')");
  migrateDomain(sqlite);
  sqlite.exec(`INSERT INTO board VALUES('b','u',0),('other','v',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','AI',0),('peer','b','別担当',0),('foreign','other','他ボード',0)`);
  const db = localDatabase(sqlite);
  const create = (id: string, assigned: string | null = "a", at = slot, priority = "normal") =>
    sqlite.prepare(`INSERT INTO task(id,board_id,title,description,created_at,created_by,assigned_agent_id,priority)
      VALUES(?,'b',?,'非公開の依頼本文',?,'a',?,?)`).run(id, id, at, assigned, priority);
  const read = async (time: number, who = ai, options = page) => {
    const now = new Date(time);
    const result = await getPendingActions(db, who, options, now);
    assert.deepEqual(result.agent_inbox, await agentInbox(db, who, now));
    return result;
  };
  return { db, sqlite, create, read };
}

test("担当変更からちょうど1時間。本文編集や同じ担当の保存では起算し直さず、解除・中止・別担当を除外", async t => {
  const { db, sqlite, create, read } = fixture(t);
  create("old");
  create("free", null);
  const atCreation = await read(slot + hour - 1);
  assert.deepEqual(atCreation.agent_inbox, { ...empty, has_pending_actions: true, assigned_ready: 1 });
  assert.equal(atCreation.actions[0].reason, "assigned_ready");
  assert.equal((await read(slot + hour)).actions[0].reason, "assigned_overdue");
  const set = (agentId: string | null, assignmentVersion: number) =>
    assignTask(db, owner, "old", { agentId, assignmentVersion });
  await set("peer", 0);
  const start = sqlite.prepare("SELECT assigned_at FROM task WHERE id='old'").get()!.assigned_at as number;
  assert.ok(start > slot);
  assert.deepEqual((await read(start + hour)).agent_inbox, empty);
  assert.deepEqual((await read(start + hour, { boardId: "other", agentId: "peer" })).agent_inbox, empty);
  await assert.rejects(getPendingActions(db, owner, page), { status: 403 });
  assert.equal((await read(start + hour - 1, peer)).actions[0].reason, "assigned_ready");
  sqlite.exec("UPDATE task SET description='編集' WHERE id='old'");
  await set("peer", 1);
  const late = await read(start + hour, peer);
  assert.equal(late.actions[0].since.getTime(), start);
  assert.deepEqual(late.agent_inbox, { ...empty, has_pending_actions: true, assigned_ready: 1, assigned_overdue: 1 });
  await set(null, 2);
  assert.deepEqual((await read(start + hour, peer)).actions, []);
  assert.equal(sqlite.prepare("SELECT assigned_at FROM task WHERE id='old'").get()!.assigned_at, null);
  await set("a", 3);
  await controlTask(db, owner, "old", "cancel", { version: 0 });
  assert.deepEqual((await read(start + hour)).agent_inbox, empty);
});

test("定期は予定時刻基準で翌0時に遅延。未来・先行待ち・前回待ち・停止中・未割当を含めない", async t => {
  const { db, read } = fixture(t);
  const plan = await saveSchedule(db, ai, daily, new Date(slot - 12 * hour));
  const before = await saveRequest(db, owner, { title: "先行", requestId: crypto.randomUUID() });
  await saveSchedule(db, ai, {
    ...daily, title: "先行あり", workflow: { overlap: "parallel", depends_on: [before.id], steps: [] },
  }, new Date(slot - 60_000));
  assert.deepEqual((await read(slot - 1)).agent_inbox, empty);
  const early = await read(slot + hour - 1);
  assert.deepEqual(early.agent_inbox, { ...empty, has_pending_actions: true, assigned_ready: 1 });
  assert.equal(early.actions[0].reason, "assigned_ready");
  const due = await read(slot + hour);
  assert.deepEqual(due.agent_inbox, { ...empty, has_pending_actions: true, assigned_ready: 1, scheduled_overdue: 1 });
  assert.equal(due.actions[0].since.getTime(), slot);
  assert.equal(due.actions[0].scheduleId, plan.id);
  await assignTask(db, owner, due.actions[0].id, { agentId: null, assignmentVersion: 0 });
  assert.deepEqual((await read(slot + hour)).actions, []);
  const serial = await saveSchedule(db, ai, {
    ...daily, title: "直列", rule: { frequency: "hourly", minute: 0 },
    workflow: { overlap: "serial", depends_on: [], steps: [] },
  }, new Date(slot - hour));
  const serialPage = await read(slot + hour);
  assert.deepEqual(serialPage.actions.map(a => a.since.getTime()), [slot - hour]);
  await saveSchedule(db, ai, { schedule_id: serial.id, version: serial.version, enabled: false }, new Date(slot + hour));
  assert.deepEqual((await read(slot + hour)).actions, []);
});

test("報告予告の境界、進捗の更新、停止中・承認待ち・人への質問と2時間停滞を区別する", async t => {
  const { db, read, create } = fixture(t);
  for (const id of ["late", "paused", "approval", "question"]) {
    create(id);
    await recordEvent(db, ai, id, "claim", {});
  }
  await changeWork(db, owner, "paused", { kind: "pause", version: 1 });
  await proposeWork(db, ai, "approval", { targetId: "peer", reason: "相談", version: 1 });
  await recordEvent(db, ai, "question", "questions", { version: 1, message: "確認" });
  const progress = await recordEvent(db, ai, "late", "progress", { version: 1, message: "確認中", nextUpdateMinutes: 5 });
  const deadline = progress.updatedAt.getTime() + 300_000;
  assert.deepEqual((await read(deadline - 1)).agent_inbox, { ...empty, paused: 1, in_progress: 2 });
  const late = await read(deadline);
  assert.deepEqual(late.agent_inbox, { ...empty, has_pending_actions: true, paused: 1, in_progress: 2, stalled_tasks: 1 });
  assert.deepEqual(late.actions.map(a => [a.id, a.since.getTime()]), [["late", deadline]]);
  assert.deepEqual((await read(deadline + 2 * hour)).actions, late.actions);
  await recordEvent(db, ai, "late", "progress", { version: 2, message: "更新" });
  assert.deepEqual((await read(deadline)).actions, []);
});

test("返信、停滞、定期遅延、単発遅延、新規を重複なく並べ、ページ間で総件数を維持する", async t => {
  const { db, create, read, sqlite } = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: slot + 60_000 });
  await saveSchedule(db, ai, daily, new Date(slot));
  create("reserved");
  create("later", "a", slot + 10_000);
  create("urgent", "a", slot + 20_000, "urgent");
  for (const id of ["late", "answer"]) {
    create(id);
    sqlite.prepare("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES (?,?,1,'claim',?,'a')")
      .run("claim-" + id, id, slot);
  }
  const q = await recordEvent(db, ai, "answer", "questions", { version: 1, message: "質問" });
  await recordEvent(db, owner, "answer", "replies", { version: 2, questionId: q.latestEventId, message: "返信の秘密" });
  const now = slot + hour;
  const all = await read(now);
  assert.deepEqual(all.actions.map(a => [a.title, a.reason]), [
    ["answer", "pending_reply"], ["late", "stalled"], ["定期点検", "scheduled_overdue"],
    ["reserved", "assigned_overdue"], ["urgent", "assigned_ready"], ["later", "assigned_ready"],
  ]);
  assert.doesNotMatch(JSON.stringify(all), /返信の秘密|非公開の依頼本文/);
  assert.deepEqual(all.agent_inbox, {
    has_pending_actions: true, has_pending_replies: true, pending_replies: 1,
    in_progress: 1, stalled_tasks: 1, scheduled_overdue: 1, assigned_overdue: 1, assigned_ready: 4,
  });
  const first = await read(now, ai, { limit: 3, offset: 0 });
  const second = await read(now, ai, { limit: 3, offset: 3 });
  assert.equal(first.nextOffset, 3);
  assert.equal(second.nextOffset, null);
  assert.deepEqual([...first.actions, ...second.actions], all.actions);
  assert.deepEqual(second.agent_inbox, all.agent_inbox);
  assert.deepEqual((await read(now, peer)).actions, []);
});

test("引き継ぎ直後と一時停止解除直後は1時間待たず即座に対応待ちに入り、進捗報告で解消する", async t => {
  const { db, create, read, sqlite } = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: slot + 60_000 });
  for (const id of ["handoff", "restarted", "stalled", "replied"]) {
    create(id);
    sqlite.prepare("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES (?,?,1,'claim',?,'a')")
      .run("claim-" + id, id, slot);
  }
  const q = await recordEvent(db, ai, "replied", "questions", { version: 1, message: "確認" });
  await recordEvent(db, owner, "replied", "replies", { version: 2, questionId: q.latestEventId, message: "了解" });

  // Owner hands off "handoff" to peer (unacknowledged), and pauses then restarts "restarted" for ai.
  t.mock.timers.setTime(slot + 120_000);
  await changeWork(db, owner, "handoff", { kind: "handoff", version: 1, targetId: "peer", note: "引き継ぎます" });
  await changeWork(db, owner, "restarted", { kind: "pause", version: 1 });
  assert.deepEqual((await read(slot + 120_000, ai)).actions.map(a => [a.id, a.reason]), [["replied", "pending_reply"]]);

  t.mock.timers.setTime(slot + 180_000);
  await changeWork(db, owner, "restarted", { kind: "restart", version: 2 });

  // Immediately (well before 1h), peer sees handoff and ai sees pending_reply > restarted.
  const peerImmediate = await read(slot + 180_000, peer);
  assert.deepEqual(peerImmediate.actions.map(a => [a.id, a.reason, a.since.getTime()]), [
    ["handoff", "handoff", slot + 120_000],
  ]);
  assert.deepEqual(peerImmediate.agent_inbox, {
    ...empty, has_pending_actions: true, handoffs: 1, in_progress: 1,
  });

  // Once peer submits a pending proposal on the handed-off task, it stops nagging until decided.
  await proposeWork(db, peer, "handoff", {
    version: 2, reason: "分解案",
    steps: [{ title: "A", description: "a" }, { title: "B", description: "b" }],
  });
  assert.deepEqual((await read(slot + 180_000, peer)).actions, []);
  assert.deepEqual((await read(slot + 180_000, peer)).agent_inbox, { ...empty, in_progress: 1 });

  // Hand off another task to ai directly to verify full priority ordering:
  // pending_reply > handoff > restarted > stalled.
  create("handoff-to-ai", "peer");
  sqlite.prepare("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES ('claim-h2a','handoff-to-ai',1,'claim',?,'peer')")
    .run(slot);
  t.mock.timers.setTime(slot + 240_000);
  await changeWork(db, owner, "handoff-to-ai", { kind: "handoff", version: 1, targetId: "a", note: "続きをお願いします" });

  const ordered = await read(slot + hour, ai);
  assert.deepEqual(ordered.actions.map(a => [a.id, a.reason]), [
    ["replied", "pending_reply"],
    ["handoff-to-ai", "handoff"],
    ["restarted", "restarted"],
    ["stalled", "stalled"],
  ]);
  assert.deepEqual(ordered.agent_inbox, {
    has_pending_actions: true,
    has_pending_replies: true,
    pending_replies: 1,
    handoffs: 1,
    restarted_tasks: 1,
    stalled_tasks: 1,
    in_progress: 3,
  });

  // Reporting progress acknowledges handoff and restart immediately.
  t.mock.timers.setTime(slot + hour + 10_000);
  await recordEvent(db, ai, "handoff-to-ai", "progress", { version: 2, message: "引き継ぎを確認して再開します" });
  await recordEvent(db, ai, "restarted", "progress", { version: 3, message: "再開しました" });
  const afterAck = await read(slot + hour + 10_000, ai);
  assert.deepEqual(afterAck.actions.map(a => [a.id, a.reason]), [
    ["replied", "pending_reply"],
    ["stalled", "stalled"],
  ]);
  assert.deepEqual(afterAck.agent_inbox, {
    has_pending_actions: true,
    has_pending_replies: true,
    pending_replies: 1,
    stalled_tasks: 1,
    in_progress: 3,
  });

  // Verify standalone restarted sets has_pending_actions=true and pending proposal suppresses it.
  create("restarted-only", "peer");
  sqlite.prepare("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES ('claim-ro','restarted-only',1,'claim',?,'peer')")
    .run(slot);
  t.mock.timers.setTime(slot + hour + 20_000);
  await changeWork(db, owner, "restarted-only", { kind: "pause", version: 1 });
  t.mock.timers.setTime(slot + hour + 30_000);
  await changeWork(db, owner, "restarted-only", { kind: "restart", version: 2 });
  const peerRestarted = await read(slot + hour + 30_000, peer);
  assert.deepEqual(peerRestarted.actions.map(a => [a.id, a.reason]), [["restarted-only", "restarted"]]);
  assert.deepEqual(peerRestarted.agent_inbox, {
    ...empty, has_pending_actions: true, restarted_tasks: 1, in_progress: 2,
  });
  await proposeWork(db, peer, "restarted-only", {
    version: 3, reason: "見直し案",
    steps: [{ title: "X", description: "x" }, { title: "Y", description: "y" }],
  });
  assert.deepEqual((await read(slot + hour + 30_000, peer)).actions, []);
});
