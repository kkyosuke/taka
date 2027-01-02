import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { handleMcp, type TaskOperations } from "@taka/mcp";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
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
import { assignTask, detail, listTasks, recordEvent, saveRequest, skipScheduledRun } from "../../src/server/tasks/service.ts";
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
    skipScheduledRun: (id, version, assignmentVersion) => skipScheduledRun(db, actor, id, version, assignmentVersion, getNow()),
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

test("MCP は未着手の定期実行回だけをスキップし、再生成せず翌週の工程を維持する", async (t) => {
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
  const skip = await callMcp(backend, "skip_scheduled_run", args);
  assert.equal(skip.isError, undefined, skip.content[0]?.text);
  assert.equal(skip.structuredContent!.status, "cancelled");
  assert.equal(skip.structuredContent!.id, run.id);
  assert.equal((await callMcp(backend, "skip_scheduled_run", args)).isError, true);
  assert.equal((await callMcp(backend, "claim_task", { task_id: run.id })).isError, true);
  assert.equal((await generateDay(db, day, now)).written, 0);
  const skipped = await detail(db, actor, run.id);
  assert.equal(skipped.status, "cancelled");
  assert.deepEqual(skipped.events, []);
  assert.deepEqual(skipped.childIds, []);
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
  assert.equal((await callMcp(backend, "skip_scheduled_run", { ...args, task_id: next.id })).isError, true);
  assert.equal((await detail(db, actor, next.id)).status, "in_progress");
});

test("定期実行回のスキップは単発・他の担当・未割当・古い版・停止した予定を拒否する", async (t) => {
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
  await assert.rejects(skipScheduledRun(db, actor, solo.id, 0, solo.assignmentVersion), { status: 409 });
  assert.equal((await detail(db, actor, solo.id)).status, "pending");
  await assert.rejects(skipScheduledRun(db, actor, plan.id, 0, 0), { status: 404 });
  await assert.rejects(skipScheduledRun(db, owner, run.id, 0, 0), { status: 403 });
  await assert.rejects(skipScheduledRun(db, other, run.id, 0, 0), { status: 409 });
  await assert.rejects(skipScheduledRun(db, actor, run.id, 1, 0), { status: 409 });
  await assignTask(db, owner, run.id, { agentId: null, assignmentVersion: 0 });
  await assert.rejects(skipScheduledRun(db, actor, run.id, 0, 1), { status: 409 });
  await assignTask(db, owner, run.id, { agentId: actor.agentId, assignmentVersion: 1 });
  await assert.rejects(skipScheduledRun(db, actor, run.id, 0, 0), { status: 409 });
  assert.equal((await detail(db, actor, run.id)).status, "pending");
  await saveSchedule(db, actor, { schedule_id: plan.id, version: plan.version, enabled: false }, at(9));
  await assert.rejects(skipScheduledRun(db, actor, run.id, 0, 2), { status: 409 });
});
