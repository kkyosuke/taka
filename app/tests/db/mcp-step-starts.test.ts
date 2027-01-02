import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { handleMcp, type TaskOperations } from "@taka/mcp";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { changeWork } from "../../src/server/tasks/collaboration.ts";
import { manage } from "../../src/server/tasks/identity.ts";
import { agentInbox, getPendingActions, hasPendingReplies } from "../../src/server/tasks/inbox.ts";
import {
  generateDay,
  listSchedules,
  listScheduleStepCandidates,
  manageSchedule,
  saveSchedule,
} from "../../src/server/schedules/service.ts";
import { HOUR, dayStart } from "../../src/server/schedules/clock.ts";
import { assignTask, cancelScheduledRun, controlTask, detail, listTasks, recordEvent, saveRequest } from "../../src/server/tasks/service.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";

const day = "2025-06-10";
const baseStart = dayStart(day);
const at = (hours: number) => new Date(baseStart + hours * HOUR);

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES('u','u@example.test')",
  );
  migrateDomain(sqlite);
  sqlite.exec(
    "INSERT INTO board VALUES ('b','u',0); INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES ('b','pro','premium',0); INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','Codex',0),('c','b','Muse',0),('e','b','Helper',0)",
  );
  const db = localDatabase(sqlite);
  return { sqlite, db };
}

function mcpBackend(db: ReturnType<typeof localDatabase>, actor: { boardId: string; agentId: string }, getNow: () => Date): TaskOperations {
  return {
    getInstructions: async () => ({ version: 0, instructions: "", can_update: false }),
    updateInstructions: async () => ({ version: 0 }),
    updateInstructionsBatch: async () => ({ version: 0 }),
    instructionHistory: async () => ({ history: [] }),
    hasPendingReplies: () => hasPendingReplies(db, actor),
    inbox: () => agentInbox(db, actor, getNow()),
    pendingActions: (page) => getPendingActions(db, actor, page, getNow()),
    schedules: (enabled) => listSchedules(db, actor, enabled, getNow()),
    scheduleStepCandidates: () => listScheduleStepCandidates(db, actor),
    saveSchedule: (change) => saveSchedule(db, actor, change, getNow()),
    cancelScheduledRun: (id, version, assignmentVersion) => cancelScheduledRun(db, actor, id, version, assignmentVersion, getNow()),
    projects: async () => [],
    proposeWork: async () => ({}),
    attachments: async () => ({ attachments: [] }),
    attachment: async () => ({ media: "text/html", data: "" }),
    submitArtifact: async () => ({}),
    proposeFollowup: async () => ({}),
    saveProject: async () => ({}),
    listIntake: async () => ({ requests: [], candidates: [], projects: [], nextCursor: null }),
    routeIntake: async () => ({}),
    list: (params) => listTasks(db, actor, params, undefined, false, getNow()),
    get: (id) => detail(db, actor, id),
    write: async () => ({}),
    record: (id, action, body) => recordEvent(db, actor, id, action, body, undefined, getNow()),
    errorStatus: taskErrorStatus,
  };
}

async function callMcp(backend: TaskOperations, name: string, args: object) {
  const res = await handleMcp(
    new Request("https://example.test/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    backend,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  return body.result as { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
}

test("MCP update_schedule は他 AI 割り当て済みワークフローでも steps と step_agent_ids を維持すれば無権限で step_starts を設定でき、変更・改竄は 403 で拒否する", async (t) => {
  const { db } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const actorA = { boardId: "b", agentId: "a" };
  const actorC = { boardId: "b", agentId: "c" };
  let now = at(10);
  const mcpA = mcpBackend(db, actorA, () => now);
  const mcpC = mcpBackend(db, actorC, () => now);

  // Owner configures a multi-AI workflow where step 1 is delegated to agent "c" (Muse).
  // Agent "a" (Codex) does NOT have assignScheduleSteps permission.
  const baseWorkflow = {
    overlap: "parallel" as const,
    depends_on: [],
    steps: ["データ取得", "検算", "翌日最終報告"],
    step_agent_ids: [null, "c", null],
  };
  const created = await manageSchedule(
    db,
    owner,
    {
      title: "夜間バッチ連携",
      agentId: "a",
      brief: { goal: "翌朝までに確定する", work: "取得・検算・翌朝報告", done: "報告完了" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 19, minute: 0 },
      workflow: baseWorkflow,
    },
    now,
  );
  assert.deepEqual(created.workflow, baseWorkflow);

  // 1) MCP list_schedules exposes workflow.steps & workflow.step_agent_ids.
  const listed1 = await callMcp(mcpA, "list_schedules", {});
  assert.equal(listed1.isError, undefined);
  const schedules1 = listed1.structuredContent!.schedules as Array<{ id: string; version: number; workflow: typeof baseWorkflow }>;
  assert.equal(schedules1.length, 1);
  assert.deepEqual(schedules1[0].workflow, baseWorkflow);

  // 2) Agent "a" (without assignScheduleSteps) updates ONLY step_starts while preserving steps & step_agent_ids.
  now = at(11);
  const nextStepStarts = [null, null, { day_offset: 1, hour: 9, minute: 0 }];
  const updated = await callMcp(mcpA, "update_schedule", {
    schedule_id: created.id,
    version: created.version,
    workflow: { ...baseWorkflow, step_starts: nextStepStarts },
  });
  assert.equal(updated.isError, undefined, updated.content[0]?.text);
  const updatedWorkflow = updated.structuredContent!.workflow as Record<string, unknown>;
  assert.deepEqual(updatedWorkflow.step_agent_ids, [null, "c", null]);
  assert.deepEqual(updatedWorkflow.step_starts, nextStepStarts);
  const nextVersion = updated.structuredContent!.version as number;

  // 3) Security boundaries: ANY change to steps or step_agent_ids without assignScheduleSteps MUST still fail with 403!
  now = at(11.1);
  for (const forbiddenWorkflow of [
    // Removing delegation
    { ...baseWorkflow, step_agent_ids: [null, null, null], step_starts: nextStepStarts },
    // Omitting step_agent_ids
    { overlap: "parallel", depends_on: [], steps: baseWorkflow.steps, step_starts: nextStepStarts },
    // Reassigning delegated step to another agent
    { ...baseWorkflow, step_agent_ids: [null, "e", null], step_starts: nextStepStarts },
    // Moving delegation to a different step index
    { ...baseWorkflow, step_agent_ids: ["c", null, null], step_starts: nextStepStarts },
    // Renaming a step while keeping step_agent_ids (hijack attempt!)
    { ...baseWorkflow, steps: ["データ取得", "別の作業へすり替え", "翌日最終報告"], step_starts: nextStepStarts },
    // Changing step count (removing or appending steps) while keeping delegation
    { overlap: "parallel", depends_on: [], steps: ["データ取得", "検算"], step_agent_ids: [null, "c"], step_starts: [null, null] },
    { overlap: "parallel", depends_on: [], steps: [...baseWorkflow.steps, "追加工程"], step_agent_ids: [null, "c", null, null], step_starts: [...nextStepStarts, null] },
  ]) {
    const blocked = await callMcp(mcpA, "update_schedule", {
      schedule_id: created.id,
      version: nextVersion,
      workflow: forbiddenWorkflow,
    });
    assert.equal(blocked.isError, true, "delegation/step mutation must be rejected without permission");
    assert.match(blocked.content[0].text, /子タスクの担当変更を許可/);
  }

  // Creating a brand-new schedule with another AI in step_agent_ids + step_starts must still be 403.
  const blockedCreate = await callMcp(mcpA, "create_schedule", {
    title: "新規委任不可",
    brief: { goal: "確認", work: "作業", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 19, minute: 0 },
    workflow: { ...baseWorkflow, step_starts: nextStepStarts },
  });
  assert.equal(blockedCreate.isError, true);
  assert.match(blockedCreate.content[0].text, /子タスクの担当変更を許可/);

  // 4) Validation still runs: invalid step_starts (before parent 19:00) is rejected with 400 even when delegations are preserved.
  const badStart = await callMcp(mcpA, "update_schedule", {
    schedule_id: created.id,
    version: nextVersion,
    workflow: { ...baseWorkflow, step_starts: [null, null, { day_offset: 0, hour: 18, minute: 0 }] },
  });
  assert.equal(badStart.isError, true);
  assert.match(badStart.content[0].text, /step_starts/);

  // 5) Full end-to-end execution scenario on the upcoming 19:00 run using the MCP-updated step_starts + preserved delegation!
  now = at(19);
  const pendingAt19 = await callMcp(mcpA, "get_pending_actions", {});
  const actions19 = pendingAt19.structuredContent!.actions as Array<{ id: string; scheduleId: string | null }>;
  const runAction = actions19.find((a) => a.scheduleId === created.id);
  assert.ok(runAction, "upcoming 19:00 scheduled run should be ready");

  // Claim parent -> spawns step 0 (assigned to a, immediate)
  assert.equal((await callMcp(mcpA, "claim_task", { task_id: runAction.id })).isError, undefined);
  const runDetail = await callMcp(mcpA, "get_task", { task_id: runAction.id });
  const step0Id = (runDetail.structuredContent!.childIds as string[])[0];
  assert.ok(step0Id);

  // Complete step 0 -> spawns step 1 (delegated to c, immediate)
  assert.equal((await callMcp(mcpA, "claim_task", { task_id: step0Id })).isError, undefined);
  assert.equal(
    (await callMcp(mcpA, "complete_task", { task_id: step0Id, version: 1, summary: "取得完了" })).isError,
    undefined,
  );

  // Agent "c" claims & completes step 1 -> spawns step 2 (assigned to a, stepStartAt = 2025-06-11 09:00 JST!)
  const runDetail2 = await callMcp(mcpC, "get_task", { task_id: runAction.id });
  const step1Id = (runDetail2.structuredContent!.childIds as string[])[1];
  assert.ok(step1Id);
  assert.equal((await callMcp(mcpC, "claim_task", { task_id: step1Id })).isError, undefined);
  assert.equal(
    (await callMcp(mcpC, "complete_task", { task_id: step1Id, version: 1, summary: "検算完了" })).isError,
    undefined,
  );

  const runDetail3 = await callMcp(mcpA, "get_task", { task_id: runAction.id });
  const step2Id = (runDetail3.structuredContent!.childIds as string[])[2];
  assert.ok(step2Id);
  const step2Detail = await callMcp(mcpA, "get_task", { task_id: step2Id });
  const expectedStartMs = Date.parse("2025-06-11T09:00:00+09:00");
  assert.equal(Date.parse(step2Detail.structuredContent!.stepStartAt as string), expectedStartMs);

  // Before 09:00 next day: step 2 is excluded from get_pending_actions AND claim_task returns 409 with stepStartAt hint.
  now = new Date(expectedStartMs - 60_000);
  const pendingBefore = await callMcp(mcpA, "get_pending_actions", {});
  const beforeIds = (pendingBefore.structuredContent!.actions as Array<{ id: string }>).map((a) => a.id);
  assert.ok(!beforeIds.includes(step2Id), "step 2 must not appear in get_pending_actions before stepStartAt");
  const earlyClaim = await callMcp(mcpA, "claim_task", { task_id: step2Id });
  assert.equal(earlyClaim.isError, true);
  assert.match(earlyClaim.content[0].text, /stepStartAt/);

  // At 09:00 next day: step 2 appears in get_pending_actions with stepStartAt AND claim_task succeeds!
  now = new Date(expectedStartMs);
  const pendingAtStart = await callMcp(mcpA, "get_pending_actions", {});
  const step2Action = (pendingAtStart.structuredContent!.actions as Array<{ id: string; stepStartAt?: string }>).find(
    (a) => a.id === step2Id,
  );
  assert.ok(step2Action, "step 2 must appear in get_pending_actions once stepStartAt is reached");
  assert.equal(Date.parse(step2Action.stepStartAt!), expectedStartMs);
  const claimedStep2 = await callMcp(mcpA, "claim_task", { task_id: step2Id });
  assert.equal(claimedStep2.isError, undefined);
  assert.equal(claimedStep2.structuredContent!.status, "in_progress");

  // 6) Verify granting assignScheduleSteps still allows changing step_agent_ids together with step_starts.
  await manage(db, owner, ["agents", "a"], "PATCH", { assignScheduleSteps: true });
  now = new Date(expectedStartMs + 10_000);
  const delegatedEdit = await callMcp(mcpA, "update_schedule", {
    schedule_id: created.id,
    version: nextVersion,
    workflow: {
      ...baseWorkflow,
      step_agent_ids: [null, "e", null],
      step_starts: [null, { day_offset: 0, hour: 21, minute: 0 }, { day_offset: 1, hour: 10, minute: 0 }],
    },
  });
  assert.equal(delegatedEdit.isError, undefined);
  assert.deepEqual((delegatedEdit.structuredContent!.workflow as Record<string, unknown>).step_agent_ids, [null, "e", null]);
});

test("MCP は未着手の定期実行回を1件だけ中止し、再生成せず翌週の工程を維持する", async (t) => {
  const { db } = fixture(t);
  const actor = { boardId: "b", agentId: "a" };
  const workflow = { overlap: "serial" as const, depends_on: [], steps: ["素材作成", "投稿"] };
  const plan = await saveSchedule(db, actor, {
    title: "週次配信",
    brief: { goal: "週次配信", work: "準備して投稿", done: "投稿済み" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "weekly", iso_weekday: 2, hour: 10, minute: 0 },
    workflow,
  }, at(9));
  let now = at(12);
  const backend = mcpBackend(db, actor, () => now);
  const [run] = await listTasks(db, actor, new URLSearchParams("assigned_only=true"), undefined, false, now);
  assert.equal(run.scheduleId, plan.id);
  assert.equal((await agentInbox(db, actor, now)).scheduled_overdue, 1);
  const args = { task_id: run.id, version: run.version, assignment_version: run.assignmentVersion };
  const cancel = await callMcp(backend, "cancel_scheduled_run", args);
  assert.equal(cancel.isError, undefined, cancel.content[0]?.text);
  assert.equal(cancel.structuredContent!.status, "cancelled");
  assert.equal(cancel.structuredContent!.id, run.id);
  assert.equal(cancel.structuredContent!.cancelledSubtaskCount, 0);
  assert.equal((await callMcp(backend, "cancel_scheduled_run", args)).isError, true);
  assert.equal((await callMcp(backend, "claim_task", { task_id: run.id })).isError, true);
  assert.equal((await generateDay(db, day, now)).written, 0);
  const cancelled = await detail(db, actor, run.id);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.events, []);
  assert.deepEqual(cancelled.childIds, []);
  assert.deepEqual((await getPendingActions(db, actor, { limit: 20, offset: 0 }, now)).actions, []);
  assert.equal((await agentInbox(db, actor, now)).scheduled_overdue ?? 0, 0);
  assert.deepEqual(await listTasks(db, actor, new URLSearchParams("assigned_only=true"), undefined, false, now), []);
  const [unchanged] = await listSchedules(db, actor, true, now);
  assert.equal(unchanged.version, plan.version);
  assert.deepEqual(unchanged.workflow, workflow);

  now = at(7 * 24 + 10);
  assert.equal((await generateDay(db, "2025-06-17", now)).written, 1);
  const [next] = await listTasks(db, actor, new URLSearchParams("assigned_only=true"), undefined, false, now);
  assert.equal(next.scheduleId, plan.id);
  assert.deepEqual(next.scheduledAt, now);
  assert.equal((await callMcp(backend, "claim_task", { task_id: next.id })).isError, undefined);
  const started = await detail(db, actor, next.id);
  assert.equal(started.childIds.length, 1);
  assert.equal((await callMcp(backend, "cancel_scheduled_run", { ...args, task_id: next.id })).isError, true);
  assert.equal((await detail(db, actor, next.id)).status, "in_progress");
});

test("定期実行回の一括中止は単発・他の担当・未割当・古い版・停止した予定・完了済みを拒否する", async (t) => {
  const { db } = fixture(t);
  const actor = { boardId: "b", agentId: "a" };
  const other = { boardId: "b", agentId: "c" };
  const owner = { boardId: "b", userId: "u" };
  const plan = await saveSchedule(db, actor, {
    title: "週次配信",
    brief: { goal: "週次配信", work: "準備して投稿", done: "投稿済み" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 10, minute: 0 },
  }, at(8));
  const [run] = await listTasks(db, actor, new URLSearchParams());
  const solo = await saveRequest(db, owner, {
    title: "単発", requestId: crypto.randomUUID(), assignedAgentId: actor.agentId,
  });
  await assert.rejects(cancelScheduledRun(db, actor, solo.id, 0, solo.assignmentVersion), { status: 409 });
  assert.equal((await detail(db, actor, solo.id)).status, "pending");
  await assert.rejects(cancelScheduledRun(db, actor, plan.id, 0, 0), { status: 404 });
  await assert.rejects(cancelScheduledRun(db, owner, run.id, 0, 0), { status: 403 });
  await assert.rejects(cancelScheduledRun(db, other, run.id, 0, 0), { status: 409 });
  await assert.rejects(cancelScheduledRun(db, actor, run.id, 1, 0), { status: 409 });
  await assignTask(db, owner, run.id, { agentId: null, assignmentVersion: 0 });
  await assert.rejects(cancelScheduledRun(db, actor, run.id, 0, 1), { status: 409 });
  await assignTask(db, owner, run.id, { agentId: actor.agentId, assignmentVersion: 1 });
  await assert.rejects(cancelScheduledRun(db, actor, run.id, 0, 0), { status: 409 });
  assert.equal((await detail(db, actor, run.id)).status, "pending");
  await saveSchedule(db, actor, { schedule_id: plan.id, version: plan.version, enabled: false }, at(9));
  await assert.rejects(cancelScheduledRun(db, actor, run.id, 0, 2), { status: 409 });
  const now = at(12);
  await saveSchedule(db, actor, {
    title: "完了分", brief: { goal: "確認", work: "点検", done: "点検済み" },
    time_zone: "Asia/Tokyo", rule: { frequency: "daily", hour: 11, minute: 0 },
  }, at(8));
  const [finished] = await listTasks(db, actor, new URLSearchParams("assigned_only=true&q=完了分"), undefined, false, now);
  await recordEvent(db, actor, finished.id, "claim", {}, undefined, now);
  await recordEvent(db, actor, finished.id, "complete", { version: 1, message: "点検済み" }, undefined, now);
  await assert.rejects(cancelScheduledRun(db, actor, finished.id, 2, 0), { status: 409 });
  assert.equal((await detail(db, actor, finished.id)).status, "completed");
});

test("MCP は着手済みの定期実行回と未完了の子孫をまとめて中止し、完了実績を残す", async (t) => {
  const { db } = fixture(t);
  const actor = { boardId: "b", agentId: "a" };
  const owner = { boardId: "b", userId: "u" };
  const now = at(12);
  const backend = mcpBackend(db, actor, () => now);
  const plan = await saveSchedule(db, actor, {
    title: "週次配信",
    brief: { goal: "週次配信", work: "準備して投稿", done: "投稿済み" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "weekly", iso_weekday: 2, hour: 10, minute: 0 },
    workflow: { overlap: "serial", depends_on: [], steps: ["素材作成", "下書き", "投稿"] },
  }, at(9));
  const [run] = await listTasks(db, actor, new URLSearchParams());
  const claim = async (task_id: string) => {
    const result = await callMcp(backend, "claim_task", { task_id });
    assert.equal(result.isError, undefined, result.content[0]?.text);
  };
  await claim(run.id);
  const [done] = (await detail(db, actor, run.id)).childIds;
  await claim(done);
  assert.equal((await callMcp(backend, "complete_task", { task_id: done, version: 1, summary: "素材完成" })).isError, undefined);
  const parent = await detail(db, actor, run.id);
  const active = parent.childIds.find((id: string) => id !== done)!;
  await claim(active);
  const pending = await saveRequest(db, owner, {
    title: "下書きの確認", requestId: crypto.randomUUID(), assignedAgentId: actor.agentId, parentId: active,
  });
  const args = { task_id: run.id, version: parent.version, assignment_version: parent.assignmentVersion };
  const result = await callMcp(backend, "cancel_scheduled_run", args);
  assert.equal(result.isError, undefined, result.content[0]?.text);
  assert.equal(result.structuredContent!.status, "cancelled");
  assert.equal(result.structuredContent!.cancelledSubtaskCount, 2);
  for (const id of [run.id, active, pending.id]) {
    const item = await detail(db, actor, id);
    assert.equal(item.status, "cancelled");
    assert.deepEqual(item.cancelledAt, now);
    assert.equal(item.events.some(event => event.kind === "complete"), false);
  }
  assert.equal((await detail(db, actor, done)).status, "completed");
  assert.deepEqual((await detail(db, actor, run.id)).childIds, parent.childIds);
  assert.deepEqual((await getPendingActions(db, actor, { limit: 20, offset: 0 }, now)).actions, []);
  assert.equal((await generateDay(db, day, now)).written, 0);
  assert.equal((await listSchedules(db, actor, true, now))[0].version, plan.version);
});

test("確認待ちの定期実行回は担当だけが中止でき、保存失敗時に子だけ中止されない", async (t) => {
  const { db, sqlite } = fixture(t);
  const actor = { boardId: "b", agentId: "a" };
  const other = { boardId: "b", agentId: "c" };
  const owner = { boardId: "b", userId: "u" };
  const now = at(12);
  await manageSchedule(db, owner, {
    title: "定期配信", agentId: "a",
    brief: { goal: "告知", work: "投稿", done: "投稿済み" },
    time_zone: "Asia/Tokyo", rule: { frequency: "daily", hour: 10, minute: 0 },
    workflow: {
      overlap: "serial", depends_on: [], steps: ["投稿"], step_agent_ids: ["c"],
      step_starts: [{ day_offset: 1, hour: 7, minute: 30 }],
    },
  }, at(9));
  const [run] = await listTasks(db, actor, new URLSearchParams());
  await recordEvent(db, actor, run.id, "claim", {}, undefined, now);
  await recordEvent(db, actor, run.id, "questions", { version: 1, message: "投稿しますか" }, undefined, now);
  const parent = await detail(db, actor, run.id);
  assert.equal(parent.status, "waiting_for_input");
  const [post] = parent.childIds;
  const scheduled = await detail(db, other, post);
  const postTime = at(24 + 7.5);
  assert.equal(scheduled.isAssignedToMe, true);
  assert.deepEqual(scheduled.stepStartAt, postTime);
  const cancel = (ai: typeof actor) => cancelScheduledRun(db, ai, run.id, parent.version, parent.assignmentVersion, now);
  await assert.rejects(cancel(other), { status: 409 });
  await assert.rejects(cancelScheduledRun(db, other, post, 0, 0, now), { status: 409 });
  sqlite.exec(`CREATE TRIGGER fail_parent_cancel BEFORE UPDATE OF cancelled_at ON task
    WHEN NEW.schedule_id IS NOT NULL BEGIN SELECT RAISE(ABORT, 'parent write failure'); END`);
  await assert.rejects(cancel(actor), /parent write failure/);
  assert.equal((await detail(db, actor, run.id)).status, "waiting_for_input");
  assert.equal((await detail(db, other, post)).status, "pending");
  sqlite.exec("DROP TRIGGER fail_parent_cancel");
  assert.equal((await cancel(actor)).cancelledSubtaskCount, 1);
  assert.equal((await detail(db, other, post)).status, "cancelled");
  assert.deepEqual((await detail(db, actor, run.id)).events, parent.events);
  assert.deepEqual((await getPendingActions(db, other, { limit: 20, offset: 0 }, postTime)).actions, []);
  await assert.rejects(recordEvent(db, other, post, "claim", {}, undefined, postTime), { status: 409 });
});

test("引き継ぎ後の定期実行回は新担当が未完了の並列工程だけを中止できる", async (t) => {
  const { db } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const original = { boardId: "b", agentId: "a" };
  const current = { boardId: "b", agentId: "c" };
  const now = at(12);
  await manageSchedule(db, owner, {
    title: "毎朝の点検", agentId: "a",
    brief: { goal: "点検", work: "確認", done: "共有" },
    time_zone: "Asia/Tokyo", rule: { frequency: "daily", hour: 10, minute: 0 },
    workflow: {
      overlap: "serial", depends_on: [], steps: [],
      stages: [{ lanes: [{ title: "集計" }, { title: "検算" }, { title: "照合" }], merge: "all" }],
    },
  }, at(9));
  const [run] = await listTasks(db, original, new URLSearchParams());
  await recordEvent(db, original, run.id, "claim", {}, undefined, now);
  await changeWork(db, owner, run.id, { kind: "handoff", targetId: "c", version: 1, note: "交代" });
  const parent = await detail(db, current, run.id);
  const [closed, ...open] = parent.childIds;
  assert.equal(open.length, 2);
  const previous = await controlTask(db, owner, closed, "cancel", { version: 0 });
  const cancel = (actor: typeof current) =>
    cancelScheduledRun(db, actor, run.id, parent.version, parent.assignmentVersion, now);
  await assert.rejects(cancel(original), { status: 409 });
  assert.equal((await cancel(current)).cancelledSubtaskCount, 2);
  assert.deepEqual((await detail(db, owner, closed)).cancelledAt, previous.cancelledAt);
  for (const id of open) assert.deepEqual((await detail(db, owner, id)).cancelledAt, now);
});

test("定期実行回の引き受けと中止が競合したら片方だけが成功し、子タスクと履歴が一致する", async (t) => {
  const { db } = fixture(t);
  const actor = { boardId: "b", agentId: "a" };
  const now = at(12);
  await saveSchedule(db, actor, {
    title: "定期点検", time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 10, minute: 0 },
    brief: { goal: "点検", work: "確認", done: "共有" },
    workflow: { overlap: "serial", depends_on: [], steps: ["点検"] },
  }, at(9));
  const [run] = await listTasks(db, actor, new URLSearchParams());
  const [claim, cancel] = await Promise.allSettled([
    recordEvent(db, actor, run.id, "claim", {}, undefined, now),
    cancelScheduledRun(db, actor, run.id, run.version, run.assignmentVersion, now),
  ]);
  assert.notEqual(claim.status, cancel.status);
  const saved = await detail(db, actor, run.id);
  const claimed = claim.status === "fulfilled";
  const rejected = claimed ? cancel : claim;
  assert.ok(rejected.status === "rejected" && taskErrorStatus(rejected.reason) === 409);
  assert.equal(saved.status, claimed ? "in_progress" : "cancelled");
  assert.equal(saved.childIds.length, claimed ? 1 : 0);
  assert.deepEqual(saved.events.map(event => event.kind), claimed ? ["claim"] : []);
});
