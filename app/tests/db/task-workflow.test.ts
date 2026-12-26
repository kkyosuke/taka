import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
import { validateStepStarts } from "@taka/mcp/schedule-values";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { overdueOccurrences } from "../../src/server/notifications/schedule-push.ts";
import { HOUR, dayStart } from "../../src/server/schedules/clock.ts";
import { saveSchedule } from "../../src/server/schedules/service.ts";
import { sanitizeWorkflowForHayate } from "../../src/server/tasks/hayate-tools.ts";
import { getPendingActions } from "../../src/server/tasks/inbox.ts";
import { manage } from "../../src/server/tasks/identity.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";
import {
  assignTask,
  boardSnapshot,
  controlTask,
  listTasks,
  ownerTaskDetail,
  recordEvent,
  saveRequest,
  writeTask,
} from "../../src/server/tasks/service.ts";

const day = "2027-02-10";
const start = dayStart(day);
const at = (hours: number) => new Date(start + hours * HOUR);

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    `CREATE TABLE session(userId TEXT);
     CREATE TABLE user(id TEXT PRIMARY KEY, email TEXT, name TEXT, emailVerified INTEGER DEFAULT 1);
     INSERT INTO user VALUES
       ('u', 'u@example.test', '所有者U', 1),
       ('v', 'v@example.test', 'メンバーV', 1);`,
  );
  migrateDomain(sqlite);
  sqlite.exec(
    `INSERT INTO board VALUES ('b','u',0),('other','v',0);
     INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES
       ('b','pro','premium',0),('other','pro','premium',0);
     INSERT INTO agent(id,board_id,name,created_at) VALUES
       ('a','b','AI-A',0),('c','b','AI-C',0),('d','other','AI-D',0);
     INSERT INTO legal_acceptance SELECT 'u',kind,max(version),1 FROM legal_document GROUP BY kind;
     INSERT INTO legal_acceptance SELECT 'v',kind,max(version),1 FROM legal_document GROUP BY kind;`,
  );
  const db = localDatabase(sqlite);
  const owner = { boardId: "b", userId: "u" };
  const member = { boardId: "other", userId: "v" };
  const agentA = { boardId: "b", agentId: "a" };
  const agentC = { boardId: "b", agentId: "c" };
  const agentD = { boardId: "other", agentId: "d" };
  return { sqlite, db, owner, member, agentA, agentC, agentD };
}

async function setupSharedProject(
  db: ReturnType<typeof localDatabase>,
  owner: { boardId: string; userId: string },
  member: { boardId: string; userId: string },
  role: "admin" | "editor" | "viewer" = "editor",
) {
  const proj = await saveProject(db, owner, { name: `共有WF-${role}`, color: "#2563eb" });
  const invite = await createInviteLink(
    db,
    owner,
    proj.id,
    { role, expiresInDays: 7, maxUses: 1 },
    { origin: "https://taka.example.test", now: at(9) },
  );
  const token = invite.url.split("/invite/")[1]!;
  await acceptInviteToken(
    db,
    member,
    { token },
    { email: "v@example.test", emailVerified: true },
    at(9.1),
  );
  return proj;
}

test("シナリオ1: Webから作成した単発ワークフロー親の編集・順次子タスク生成・別AI委任・翌日09:00待機・停滞抑止・超過通知・完了を通しで検証する", async (t) => {
  const { db, owner, agentA, agentC } = fixture(t);
  const reqId = randomUUID();
  const initialWorkflow = {
    steps: ["データ収集", "レビュー依頼", "翌朝配信"],
    step_agent_ids: [null, "c", null],
    step_starts: [null, null, { day_offset: 1, hour: 9, minute: 0 }],
  };

  // 1. Create via Web saveRequest
  const created = await saveRequest(db, owner, {
    requestId: reqId,
    title: "新機能リリース対応",
    description: "リリース手順に沿って実施",
    assignedAgentId: "a",
    workflow: initialWorkflow,
  });
  assert.deepEqual(created.workflow, initialWorkflow);
  assert.deepEqual(created.runWorkflow, initialWorkflow);
  assert.equal(created.flowStep, null);

  // Idempotent retry with identical payload returns same task; mismatched workflow throws 409
  const sameRetry = await saveRequest(db, owner, {
    requestId: reqId,
    title: "新機能リリース対応",
    description: "リリース手順に沿って実施",
    assignedAgentId: "a",
    workflow: initialWorkflow,
  });
  assert.equal(sameRetry.id, created.id);
  await assert.rejects(
    saveRequest(db, owner, {
      requestId: reqId,
      title: "新機能リリース対応",
      description: "リリース手順に沿って実施",
      assignedAgentId: "a",
      workflow: { steps: ["別手順"] },
    }),
    { status: 409 },
  );

  // 2. Edit workflow while pending
  const editedWorkflow = {
    steps: ["データ収集", "コードレビュー", "翌朝リリース配信"],
    step_agent_ids: [null, "c", null],
    step_starts: [null, null, { day_offset: 1, hour: 9, minute: 0 }],
  };
  const edited = await saveRequest(
    db,
    owner,
    {
      requestVersion: created.requestUpdatedAt!.getTime(),
      workflow: editedWorkflow,
    },
    created.id,
  );
  assert.deepEqual(edited.workflow, editedWorkflow);
  assert.deepEqual(edited.runWorkflow, editedWorkflow);

  // Board snapshot, ownerTaskDetail, MCP list_tasks/get_task, and Hayate sanitize all expose workflow consistently
  const snap = await boardSnapshot(db, owner, at(18));
  const snapParent = snap.tasks.find((item) => item.id === created.id)!;
  assert.deepEqual(snapParent.runWorkflow, editedWorkflow);
  const ownerDet = await ownerTaskDetail(db, owner, created.id);
  assert.deepEqual(ownerDet.runWorkflow, editedWorkflow);
  const mcpListed = await listTasks(db, agentA, new URLSearchParams());
  assert.deepEqual(mcpListed.find((item) => item.id === created.id)?.workflow, editedWorkflow);
  const hayateWf = sanitizeWorkflowForHayate(snapParent.runWorkflow);
  assert.deepEqual(hayateWf, {
    steps: editedWorkflow.steps,
    stepStarts: editedWorkflow.step_starts,
  });
  assert.equal("overlap" in (hayateWf ?? {}), false);
  assert.equal(JSON.stringify(hayateWf).includes("step_agent_ids"), false);

  // 3. Agent A claims parent at 19:00 JST -> Step 0 spawned immediately for Agent A
  await recordEvent(db, agentA, created.id, "claim", {}, undefined, at(19));

  // Editing workflow after claim is rejected (409) for both Web and MCP
  await assert.rejects(
    saveRequest(
      db,
      owner,
      { requestVersion: edited.requestUpdatedAt!.getTime(), workflow: null },
      created.id,
    ),
    { status: 409 },
  );
  await assert.rejects(
    writeTask(db, agentA, { workflow: null }, created.id),
    { status: 409 },
  );
  // Parent cannot complete while Step 0 is open
  await assert.rejects(
    recordEvent(db, agentA, created.id, "complete", { version: 1, message: "完了" }, undefined, at(19.05)),
    (e) => taskErrorStatus(e) === 409,
  );

  const afterClaim = await boardSnapshot(db, owner, at(19.05));
  const step0 = afterClaim.tasks.find((item) => item.parentId === created.id && item.flowStep === 0)!;
  assert.ok(step0);
  assert.equal(step0.title, "データ収集");
  assert.equal(step0.description, "リリース手順に沿って実施");
  assert.equal(step0.assignedAgentId, "a");
  assert.equal(step0.stepStartAt, null);

  // 4. Agent A claims & completes Step 0 -> Step 1 spawned for delegated Agent C
  await recordEvent(db, agentA, step0.id, "claim", {}, undefined, at(19.1));
  await recordEvent(db, agentA, step0.id, "complete", { version: 1, message: "収集完了" }, undefined, at(19.2));

  const afterStep0 = await boardSnapshot(db, owner, at(19.25));
  const step1 = afterStep0.tasks.find((item) => item.parentId === created.id && item.flowStep === 1)!;
  assert.ok(step1);
  assert.equal(step1.title, "コードレビュー");
  assert.equal(step1.assignedAgentId, "c");
  assert.equal(step1.stepStartAt, null);
  // Agent A cannot claim Step 1 assigned to Agent C
  await assert.rejects(recordEvent(db, agentA, step1.id, "claim", {}, undefined, at(19.3)), { status: 409 });

  // 5. Agent C claims & completes Step 1 -> Step 2 spawned for Agent A with next-day 09:00 JST stepStartAt
  await recordEvent(db, agentC, step1.id, "claim", {}, undefined, at(19.3));
  await recordEvent(db, agentC, step1.id, "complete", { version: 1, message: "レビューOK" }, undefined, at(19.5));

  const afterStep1 = await boardSnapshot(db, owner, at(21));
  const step2 = afterStep1.tasks.find((item) => item.parentId === created.id && item.flowStep === 2)!;
  assert.ok(step2);
  assert.equal(step2.title, "翌朝リリース配信");
  assert.equal(step2.assignedAgentId, "a");
  const nextMorning9 = dayStart("2027-02-11") + 9 * HOUR;
  assert.equal(step2.stepStartAt?.getTime(), nextMorning9);

  // Before 09:00 next morning: Step 2 excluded from claimable/assigned/pendingActions, claim returns 409, parent NOT stalled
  const parentAt21 = afterStep1.tasks.find((item) => item.id === created.id)!;
  assert.equal(parentAt21.stalled, false);
  const readyBefore = await listTasks(db, agentA, new URLSearchParams("assigned_only=true"), undefined, false, at(21));
  assert.equal(readyBefore.some((item) => item.id === step2.id), false);
  const actionsBefore = await getPendingActions(db, agentA, { limit: 20, offset: 0 }, at(21));
  assert.equal(actionsBefore.actions.some((item) => item.id === step2.id), false);
  assert.equal(actionsBefore.actions.some((item) => item.id === created.id && item.reason === "stalled"), false);
  await assert.rejects(
    recordEvent(db, agentA, step2.id, "claim", {}, undefined, new Date(nextMorning9 - 1000)),
    { status: 409 },
  );

  // If unclaimed 1h after stepStartAt, overdueOccurrences picks up Step 2 for push notification
  const overdue = await db.select().from(overdueOccurrences(db, nextMorning9 + HOUR + 60_000));
  assert.equal(overdue.some((row) => row.taskId === step2.id), true);

  // At 09:00 next morning: Step 2 is ready, Agent A claims & completes Step 2, then completes Parent
  const readyAt9 = await listTasks(db, agentA, new URLSearchParams("assigned_only=true"), undefined, false, new Date(nextMorning9));
  assert.equal(readyAt9.some((item) => item.id === step2.id), true);
  await recordEvent(db, agentA, step2.id, "claim", {}, undefined, new Date(nextMorning9));
  await recordEvent(db, agentA, step2.id, "complete", { version: 1, message: "配信完了" }, undefined, new Date(nextMorning9 + 600_000));

  const parentDone = await recordEvent(
    db,
    agentA,
    created.id,
    "complete",
    { version: 1, message: "全工程完了" },
    undefined,
    new Date(nextMorning9 + 900_000),
  );
  assert.equal(parentDone.status, "completed");
});

test("シナリオ2: 先行タスク待ちの単発ワークフローは親の着手日（日本時間）を基準に stepStartAt を計算する", async (t) => {
  const { db, owner, agentA, agentC } = fixture(t);
  const prereq = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "前提作業",
    description: "",
    assignedAgentId: "a",
  });
  const wfTask = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "依存ありフロー",
    description: "前提完了後に開始",
    assignedAgentId: "a",
    dependencyIds: [prereq.id],
    workflow: {
      steps: ["初期処理", "翌朝チェック"],
      step_agent_ids: ["c", null],
      step_starts: [{ day_offset: 0, hour: 20, minute: 0 }, { day_offset: 1, hour: 9, minute: 0 }],
    },
  });

  // Blocked while prereq incomplete
  await assert.rejects(recordEvent(db, agentA, wfTask.id, "claim", {}, undefined, at(10)), { status: 409 });

  // Complete prereq 2 days later (Feb 12)
  const feb12At19 = new Date(dayStart("2027-02-12") + 19 * HOUR);
  await recordEvent(db, agentA, prereq.id, "claim", {}, undefined, new Date(feb12At19.getTime() - 600_000));
  await recordEvent(db, agentA, prereq.id, "complete", { version: 1, message: "前提完了" }, undefined, new Date(feb12At19.getTime() - 300_000));

  // Claim wfTask on Feb 12 at 19:00 JST -> Step 0 immediately receives delegated agentC + Feb 12 20:00 JST stepStartAt
  await recordEvent(db, agentA, wfTask.id, "claim", {}, undefined, feb12At19);
  const snap1 = await boardSnapshot(db, owner, feb12At19);
  const step0 = snap1.tasks.find((item) => item.parentId === wfTask.id && item.flowStep === 0)!;
  assert.equal(step0.assignedAgentId, "c");
  const feb12At20 = new Date(dayStart("2027-02-12") + 20 * HOUR);
  assert.equal(step0.stepStartAt?.getTime(), feb12At20.getTime());
  await assert.rejects(recordEvent(db, agentC, step0.id, "claim", {}, undefined, new Date(feb12At20.getTime() - 60_000)), { status: 409 });
  await recordEvent(db, agentC, step0.id, "claim", {}, undefined, feb12At20);
  await recordEvent(db, agentC, step0.id, "complete", { version: 1, message: "初期完了" }, undefined, new Date(feb12At20.getTime() + 120_000));

  const snap2 = await boardSnapshot(db, owner, new Date(feb12At20.getTime() + 180_000));
  const step1 = snap2.tasks.find((item) => item.parentId === wfTask.id && item.flowStep === 1)!;
  // Anchored to parent claim date (Feb 12) + 1 day = Feb 13 09:00 JST (not stale creation date)
  assert.equal(step1.stepStartAt?.getTime(), dayStart("2027-02-13") + 9 * HOUR);
  assert.equal(step1.assignedAgentId, "a");
});

test("シナリオ3: MCP create_task / update_task の権限境界（assignScheduleSteps 許可・取消・他AI維持の時刻変更・共有プロジェクト隔離）", async (t) => {
  const { db, owner, member, agentA, agentD } = fixture(t);

  // Without assignScheduleSteps: agentA can create workflow without foreign delegation
  const ownTask = await writeTask(db, agentA, {
    title: "AI作成フロー",
    description: "手順",
    workflow: {
      steps: ["調査", "報告"],
      step_agent_ids: [null, "a"],
      step_starts: [null, { day_offset: 1, hour: 10, minute: 0 }],
    },
  });
  assert.deepEqual(ownTask.workflow, {
    steps: ["調査", "報告"],
    step_agent_ids: [null, "a"],
    step_starts: [null, { day_offset: 1, hour: 10, minute: 0 }],
  });

  // Without assignScheduleSteps: delegating to agentC is 403
  await assert.rejects(
    writeTask(db, agentA, {
      title: "無権限委任",
      description: "",
      workflow: { steps: ["調査", "レビュー"], step_agent_ids: [null, "c"] },
    }),
    { status: 403 },
  );
  await assert.rejects(
    writeTask(
      db,
      agentA,
      { workflow: { steps: ["調査", "報告"], step_agent_ids: [null, "c"] } },
      ownTask.id,
    ),
    { status: 403 },
  );

  // Without foreign delegation, agentA can clear workflow to null
  const cleared = await writeTask(db, agentA, { workflow: null }, ownTask.id);
  assert.equal(cleared.workflow, null);
  assert.equal(cleared.runWorkflow, null);

  // Grant assignScheduleSteps -> agentA can delegate to agentC
  await manage(db, owner, ["agents", "a"], "PATCH", { assignScheduleSteps: true });
  const delegated = await writeTask(
    db,
    agentA,
    {
      workflow: {
        steps: ["調査", "レビュー"],
        step_agent_ids: [null, "c"],
        step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
      },
    },
    ownTask.id,
  );
  assert.deepEqual(delegated.workflow?.step_agent_ids, [null, "c"]);

  // Revoke assignScheduleSteps -> cannot change/add/remove/clear foreign delegation, CAN update step_starts when preserving steps & step_agent_ids
  await manage(db, owner, ["agents", "a"], "PATCH", { assignScheduleSteps: false });
  await assert.rejects(
    writeTask(db, agentA, { workflow: null }, ownTask.id),
    { status: 403 },
  );
  await assert.rejects(
    writeTask(
      db,
      agentA,
      {
        workflow: {
          steps: ["調査", "レビュー改"],
          step_agent_ids: [null, "c"],
          step_starts: [null, { day_offset: 1, hour: 10, minute: 0 }],
        },
      },
      ownTask.id,
    ),
    { status: 403 },
  );
  await assert.rejects(
    writeTask(
      db,
      agentA,
      { workflow: { steps: ["調査", "レビュー"], step_agent_ids: [null, null] } },
      ownTask.id,
    ),
    { status: 403 },
  );
  let timingOnly!: Awaited<ReturnType<typeof writeTask>>;
  await assert.doesNotReject(async () => {
    timingOnly = await writeTask(
      db,
      agentA,
      {
        workflow: {
          steps: ["調査", "レビュー"],
          step_agent_ids: [null, "c"],
          step_starts: [null, { day_offset: 2, hour: 11, minute: 30 }],
        },
      },
      ownTask.id,
    );
  });
  assert.deepEqual(timingOnly.workflow?.step_starts, [null, { day_offset: 2, hour: 11, minute: 30 }]);
  assert.deepEqual(timingOnly.workflow?.step_agent_ids, [null, "c"]);

  // Shared project: editor can create workflow; proxy agent can create inherited workflow, cannot delegate to board owner's agentC
  const sharedProj = await setupSharedProject(db, owner, member, "editor");
  const sharedWebTask = await saveRequest(db, member, {
    requestId: randomUUID(),
    projectId: sharedProj.id,
    title: "共有単発フロー",
    description: "共有作業",
    workflow: {
      steps: ["ドラフト", "確認"],
      step_agent_ids: [null, "c"],
      step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
    },
  });
  assert.deepEqual(sharedWebTask.workflow?.steps, ["ドラフト", "確認"]);

  const sharedAgentTask = await writeTask(db, agentD, {
    projectId: sharedProj.id,
    title: "プロキシ作成フロー",
    description: "共有MCP作業",
    workflow: {
      steps: ["準備", "公開"],
      step_starts: [null, { day_offset: 1, hour: 10, minute: 0 }],
    },
  });
  assert.deepEqual(sharedAgentTask.workflow?.steps, ["準備", "公開"]);
  await assert.rejects(
    writeTask(db, agentD, {
      projectId: sharedProj.id,
      title: "プロキシ無権限委任",
      description: "",
      workflow: { steps: ["準備"], step_agent_ids: ["c"] },
    }),
    { status: 403 },
  );

  // Claiming shared workflow task with proxy agentD spawns step 0 assigned to proxy agentD
  await recordEvent(db, agentD, sharedAgentTask.id, "claim", { assignedOnly: false }, undefined, at(19));
  const sharedSnap = await boardSnapshot(db, member, at(19.05));
  const sharedStep0 = sharedSnap.tasks.find((item) => item.parentId === sharedAgentTask.id && item.flowStep === 0);
  assert.ok(sharedStep0);
  assert.equal(sharedStep0.title, "準備");
});

test("シナリオ4: 境界条件・無効入力・人担当排他・工程中止の連鎖停止・親再実行でのworkflow引継ぎを検証する", async (t) => {
  const { db, owner, agentA } = fixture(t);

  // Invalid workflow inputs -> 400
  for (const badWorkflow of [
    { steps: [] },
    { steps: Array.from({ length: 21 }, (_, i) => `工程${i + 1}`) },
    { steps: ["A", "B"], step_agent_ids: [null] },
    { steps: ["A", "B"], step_starts: [null] },
    { steps: ["A", "B"], step_starts: [{ day_offset: 1, hour: 10, minute: 0 }, { day_offset: 1, hour: 9, minute: 0 }] },
    { steps: ["A"], step_starts: [{ day_offset: 31 }] },
    { steps: ["A"], step_starts: [{ day_offset: 1, hour: 9 }] },
    { steps: ["A"], step_agent_ids: ["d"] }, // foreign board agent
  ]) {
    await assert.rejects(
      saveRequest(db, owner, {
        requestId: randomUUID(),
        title: "不正入力",
        description: "",
        workflow: badWorkflow,
      }),
      { status: 400 },
    );
  }

  // Cannot attach workflow to human-assigned task, subtask, or quick request
  const parentNormal = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "通常親",
    description: "",
    assignedAgentId: "a",
  });
  await assert.rejects(
    saveRequest(db, owner, {
      requestId: randomUUID(),
      title: "人担当フロー不可",
      description: "",
      assignedToOwner: true,
      workflow: { steps: ["A"] },
    }),
    { status: 400 },
  );
  await assert.rejects(
    saveRequest(db, owner, {
      requestId: randomUUID(),
      title: "サブタスクフロー不可",
      description: "",
      parentId: parentNormal.id,
      workflow: { steps: ["A"] },
    }),
    { status: 400 },
  );
  await assert.rejects(
    writeTask(db, agentA, {
      title: "MCPサブタスク不可",
      description: "",
      parentId: parentNormal.id,
      workflow: { steps: ["A"] },
    }),
    { status: 400 },
  );
  const quickTask = await saveRequest(db, owner, {
    requestId: randomUUID(),
    quickText: "ざっくりタスク",
  });
  await assert.rejects(
    saveRequest(
      db,
      owner,
      { requestVersion: quickTask.requestUpdatedAt!.getTime(), workflow: { steps: ["A"] } },
      quickTask.id,
    ),
    { status: 400 },
  );

  // Workflow task cannot be assigned to human owner (409) or turned into a subtask (400)
  const wfParent = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "中止・再実行テスト親",
    description: "手順",
    assignedAgentId: "a",
    workflow: {
      steps: ["工程1", "工程2"],
      step_starts: [null, { day_offset: 1, hour: 8, minute: 0 }],
    },
  });
  await assert.rejects(
    assignTask(db, owner, wfParent.id, { assignedToOwner: true, assignmentVersion: wfParent.assignmentVersion }),
    { status: 409, message: /子タスクの実行順が設定されているため、人担当に変更できません/ },
  );
  await assert.rejects(
    saveRequest(
      db,
      owner,
      { requestVersion: wfParent.requestUpdatedAt!.getTime(), parentId: parentNormal.id },
      wfParent.id,
    ),
    { status: 400 },
  );
  // Same guard for MCP update_task turning workflow task into a subtask
  const mcpWfParent = await writeTask(db, agentA, {
    title: "MCP単発フロー親",
    description: "",
    workflow: { steps: ["工程1"] },
  });
  await assert.rejects(
    writeTask(db, agentA, { parentId: parentNormal.id }, mcpWfParent.id),
    { status: 400 },
  );

  // Schedule occurrence rejects workflow edit via MCP (403)
  const sched = await saveSchedule(db, agentA, {
    title: "定期予定",
    brief: { goal: "目標", work: "作業", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
  }, at(8));
  const schedTasks = await listTasks(db, agentA, new URLSearchParams());
  const schedRun = schedTasks.find((item) => item.scheduleId === sched.id)!;
  await assert.rejects(
    writeTask(db, agentA, { workflow: { steps: ["乗っ取り"] } }, schedRun.id),
    { status: 403 },
  );

  // Step cancellation halts subsequent steps, step child rejects workflow edits (403) and direct retry (409), parent retry preserves workflow
  await recordEvent(db, agentA, wfParent.id, "claim", {}, undefined, at(19));
  const snapAfterClaim = await boardSnapshot(db, owner, at(19.05));
  const step0 = snapAfterClaim.tasks.find((item) => item.parentId === wfParent.id && item.flowStep === 0)!;
  await assert.rejects(
    writeTask(db, agentA, { workflow: null }, step0.id),
    { status: 403 },
  );
  await assert.rejects(
    writeTask(db, agentA, { workflow: { steps: ["入れ子不可"] } }, step0.id),
    { status: 403 },
  );
  await controlTask(db, owner, step0.id, "cancel", { version: 0 });
  const snapAfterCancel = await boardSnapshot(db, owner, at(19.1));
  assert.equal(snapAfterCancel.tasks.some((item) => item.parentId === wfParent.id && item.flowStep === 1), false);
  await assert.rejects(controlTask(db, owner, step0.id, "retry", { version: 0 }), { status: 409 });

  await controlTask(db, owner, wfParent.id, "cancel", { version: 1 });
  const retried = await controlTask(db, owner, wfParent.id, "retry", { version: 1 });
  assert.equal(retried.status, "pending");
  assert.deepEqual(retried.workflow, {
    steps: ["工程1", "工程2"],
    step_starts: [null, { day_offset: 1, hour: 8, minute: 0 }],
  });
  assert.deepEqual(retried.runWorkflow, retried.workflow);

  // Retrying the new workflow parent runs the steps fresh
  await assignTask(db, owner, retried.id, { agentId: "a", assignmentVersion: retried.assignmentVersion });
  await recordEvent(db, agentA, retried.id, "claim", {}, undefined, at(20));
  const snapRetry = await boardSnapshot(db, owner, at(20.05));
  assert.equal(snapRetry.tasks.filter((item) => item.parentId === retried.id && item.flowStep === 0).length, 1);
});

test("UI ヘルパー単体検証: detail.js の実行フロー表示・taskLinks重複除外 と plan-editor.js の単発 step_starts 検証", () => {
  // 1. detail.js: taskWorkflowSection renders numbered steps, waiting badge, cancelled propagation, and taskLinks deduplicates flow children
  const detailSandbox = {
    rows: [
      { id: "c0", k: 3, title: "データ収集", raw: { id: "c0", parentId: "p1", flowStep: 0, status: "completed", agentName: "AI-A" } },
      { id: "c1", k: 0, title: "翌朝配信", raw: { id: "c1", parentId: "p1", flowStep: 1, status: "pending", assignedAgentName: "AI-C", stepStartAt: "2027-02-11T00:00:00.000Z" } },
      { id: "manual", k: 0, title: "手動サブタスク", raw: { id: "manual", parentId: "p1", flowStep: null, status: "pending" } },
    ],
    currentPage: "tasks",
    liveBoard: { overview: () => ({ agents: [{ id: "c", name: "AI-C" }], sharedAgents: [] }) },
    link: (row: { id: string }, page: string) => `#${page}/${row.id}`,
    statusTag: (k: number) => `<span class="tag">${k === 3 ? "完了" : "未着手"}</span>`,
    formatTime: (iso: string) => (iso.includes("2027-02-11") ? "2月11日 09:00" : iso),
    formatStepStart: (s?: { day_offset: number; hour?: number; minute?: number } | null) =>
      s ? `翌日 ${String(s.hour ?? 0).padStart(2, "0")}:${String(s.minute ?? 0).padStart(2, "0")}〜` : "",
    waitingReason: (raw: { stepStartAt?: string }) => (raw.stepStartAt ? ["開始時刻待ち", ""] : null),
    icon: () => "<svg></svg>",
    escapeHtml: (s: string) => String(s),
    document: { querySelector: () => ({ addEventListener() {} }) },
  };
  const { taskWorkflowSection, taskLinks } = runInNewContext(
    readFileSync("public/live/detail.js", "utf8") + "\n({ taskWorkflowSection, taskLinks })",
    detailSandbox,
  ) as {
    taskWorkflowSection: (task: Record<string, unknown>) => string;
    taskLinks: (task: Record<string, unknown>) => string;
  };

  const wfHtml = taskWorkflowSection({
    id: "p1",
    status: "in_progress",
    runWorkflow: {
      steps: ["データ収集", "翌朝配信", "最終確認"],
      step_agent_ids: [null, "c", "c"],
      step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }, { day_offset: 2, hour: 10, minute: 0 }],
    },
  });
  assert.match(wfHtml, /実行フロー/);
  assert.match(wfHtml, /1\/3工程/);
  assert.match(wfHtml, /#tasks\/c0/);
  assert.match(wfHtml, /#tasks\/c1/);
  assert.match(wfHtml, /開始時刻待ち/);
  assert.match(wfHtml, /2月11日 09:00〜/);
  assert.match(wfHtml, /担当 · AI-C/);
  assert.match(wfHtml, /最終確認[\s\S]*未生成/);

  // Cancelled parent marks unspawned steps as 中止
  const cancelledHtml = taskWorkflowSection({
    id: "p-cancel",
    status: "cancelled",
    runWorkflow: { steps: ["工程A"] },
  });
  assert.match(cancelledHtml, /detail-workflow-state is-cancelled">中止</);

  // taskLinks excludes flowStep children when runWorkflow is present, keeping manual subtasks
  const linksHtml = taskLinks({
    id: "p1",
    parentId: null,
    dependencyIds: [],
    childIds: ["c0", "c1", "manual"],
    retryOf: null,
    retryId: null,
    cancelledAt: null,
    runWorkflow: { steps: ["データ収集", "翌朝配信", "最終確認"] },
  });
  assert.match(linksHtml, /手動サブタスク/);
  assert.doesNotMatch(linksHtml, /データ収集/);
  assert.doesNotMatch(linksHtml, /翌朝配信/);

  // 2. plan-editor.js: collectAndValidateStepStarts works without scheduleRule (one-off monotonicity)
  const planSandbox = {
    window: { takaScheduleValidation: { validateStepStarts } },
    escapeHtml: (s: string) => String(s),
  };
  const { collectAndValidateStepStarts } = runInNewContext(
    readFileSync("public/live/plan-editor.js", "utf8") + "\n({ collectAndValidateStepStarts })",
    planSandbox,
  ) as {
    collectAndValidateStepStarts: (
      rows: Array<{ querySelector: (sel: string) => unknown }>,
      rule?: unknown,
    ) => { error: string | null; stepStarts: unknown[] };
  };
  const makeRow = (dayVal: string, clockVal: string) => ({
    querySelector: (sel: string) =>
      sel === "[name=stepDay]"
        ? { value: dayVal }
        : sel === "[name=stepClock]"
          ? { value: clockVal, hidden: !dayVal, validity: { badInput: false } }
          : null,
  });
  const okCheck = collectAndValidateStepStarts([makeRow("", ""), makeRow("0", "20:00"), makeRow("1", "09:00")]);
  assert.equal(okCheck.error, null);
  assert.deepEqual(
    JSON.parse(JSON.stringify(okCheck.stepStarts)),
    [null, { day_offset: 0, hour: 20, minute: 0 }, { day_offset: 1, hour: 9, minute: 0 }],
  );

  const badCheck = collectAndValidateStepStarts([makeRow("1", "10:00"), makeRow("1", "09:00")]);
  assert.match(badCheck.error ?? "", /子タスク 2 の開始時刻は子タスク 1 以降/);

  // timeline.js planPreview & attachRunSteps safely handle one-off workflows without depends_on / overlap
  const timelineSandbox = {
    escapeHtml: (s: string) => String(s),
    formatTime: (iso: string) => iso,
    waitingReason: () => null,
    link: (t: { id: string }) => `#tasks/${t.id}`,
    statusTag: () => "",
  };
  const { planPreview, attachRunSteps } = runInNewContext(
    readFileSync("public/live/timeline.js", "utf8") + "\n({ planPreview, attachRunSteps })",
    timelineSandbox,
  ) as {
    planPreview: (flow: unknown, agents?: unknown[]) => string;
    attachRunSteps: (rows: Array<Record<string, unknown>>) => void;
  };
  let previewHtml = "";
  assert.doesNotThrow(() => {
    previewHtml = planPreview({ steps: ["収集", "共有"], step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }] }, []);
  });
  assert.match(previewHtml, /実行フロー/);
  assert.match(previewHtml, /翌日 09:00〜/);
  assert.doesNotMatch(previewHtml, /開始条件/);
  const oneOffRows = [
    { id: "p1", k: 1, raw: { status: "in_progress", blockedBy: [], runWorkflow: { steps: ["収集"] } } },
  ];
  attachRunSteps(oneOffRows);
  assert.equal((oneOffRows[0] as { stops?: unknown[] }).stops?.length, 1);
});
