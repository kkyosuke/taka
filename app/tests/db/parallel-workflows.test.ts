import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
import {
  countWorkflowLanes,
  hasParallelStages,
  normalizeWorkflowStages,
  validateStageStarts,
  workflowLaneStepIndex,
} from "@taka/mcp/schedule-values";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { HOUR, dayStart } from "../../src/server/schedules/clock.ts";
import { generateDay, manageSchedule, saveSchedule } from "../../src/server/schedules/service.ts";
import { sanitizeWorkflowForHayate } from "../../src/server/tasks/hayate-tools.ts";
import { manage } from "../../src/server/tasks/identity.ts";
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
} from "../../src/server/tasks/service.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";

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
  return { sqlite, db, owner, member, agentA, agentC };
}

test("単発の並列分岐＆AND合流（Fan-out / Fan-in）: ステージ0一括生成→全レーン完了で次ステージ生成→再完了でも重複なし", async (t) => {
  const { db, owner, agentA, agentC } = fixture(t);

  const created = await saveRequest(
    db,
    owner,
    {
      title: "v3.0 リリース並列ワークフロー",
      description: "フロントとAPIを並列検証して統合判定へ進む",
      priority: "high",
      assignedAgentId: "a",
      workflow: {
        stages: [
          {
            lanes: [
              { title: "フロント検証", agent_id: "a" },
              { title: "API検証", agent_id: "c", start: { day_offset: 0, hour: 10, minute: 0 } },
            ],
            merge: "all",
          },
          {
            lanes: [
              { title: "統合テスト", agent_id: null },
              { title: "告知チェック", agent_id: "c" },
            ],
            merge: "all",
          },
          {
            lanes: [{ title: "本番リリース完了" }],
          },
        ],
      },
      requestId: randomUUID(),
    },
  );

  // Saved workflow stores empty steps[] + normalized stages
  assert.deepEqual(created.workflow?.steps, []);
  assert.equal(created.workflow?.stages?.length, 3);
  assert.equal(hasParallelStages(created.workflow), true);
  assert.equal(countWorkflowLanes(created.workflow), 5);
  assert.equal(workflowLaneStepIndex(created.workflow!.stages!, 1, 1), 3);

  // Human reassignment is rejected (409) for parallel workflows too
  await assert.rejects(
    () => assignTask(db, owner, created.id, { assignmentVersion: created.assignmentVersion, assignedToOwner: true }),
    (err: unknown) => taskErrorStatus(err) === 409,
  );

  // Claim parent at 09:00 -> Stage 0 (2 parallel lanes) spawns atomically
  await recordEvent(db, agentA, created.id, "claim", { version: 0, assignedOnly: true }, undefined, at(9));
  const afterClaim = (await listTasks(db, owner, new URLSearchParams())).filter(
    (row) => row.parentId === created.id,
  );
  assert.equal(afterClaim.length, 2);
  const lane00 = afterClaim.find((r) => r.flowStage === 0 && r.flowLane === 0)!;
  const lane01 = afterClaim.find((r) => r.flowStage === 0 && r.flowLane === 1)!;
  assert.equal(lane00.title, "フロント検証");
  assert.equal(lane00.flowStep, 0);
  assert.equal(lane00.assignedAgentId, "a");
  assert.equal(lane00.stepStartAt, null);
  assert.equal(lane01.title, "API検証");
  assert.equal(lane01.flowStep, 1);
  assert.equal(lane01.assignedAgentId, "c");
  assert.equal(lane01.stepStartAt?.getTime(), at(10).getTime());

  // Complete lane 0-0 ONLY -> Stage 1 MUST NOT spawn yet (AND merge!)
  await recordEvent(db, agentA, lane00.id, "claim", { version: 0, assignedOnly: true }, undefined, at(9.5));
  await recordEvent(db, agentA, lane00.id, "complete", { version: 1, message: "フロントOK" }, undefined, at(9.75));
  const afterHalfStage0 = (await listTasks(db, owner, new URLSearchParams())).filter(
    (row) => row.parentId === created.id,
  );
  assert.equal(afterHalfStage0.length, 2, "1レーン完了だけでは次ステージが生成されない");

  // Lane 0-1 cannot claim before 10:00, succeeds at 10:00 and completes -> Stage 1 (2 lanes) spawns atomically!
  await assert.rejects(
    () => recordEvent(db, agentC, lane01.id, "claim", { version: 0, assignedOnly: true }, undefined, at(9.9)),
    (err: unknown) => taskErrorStatus(err) === 409,
  );
  await recordEvent(db, agentC, lane01.id, "claim", { version: 0, assignedOnly: true }, undefined, at(10));
  await recordEvent(db, agentC, lane01.id, "complete", { version: 1, message: "API OK" }, undefined, at(10.5));

  const afterStage0Done = (await listTasks(db, owner, new URLSearchParams())).filter(
    (row) => row.parentId === created.id,
  );
  assert.equal(afterStage0Done.length, 4);
  const lane10 = afterStage0Done.find((r) => r.flowStage === 1 && r.flowLane === 0)!;
  const lane11 = afterStage0Done.find((r) => r.flowStage === 1 && r.flowLane === 1)!;
  assert.equal(lane10.title, "統合テスト");
  assert.equal(lane10.flowStep, 2);
  assert.equal(lane10.assignedAgentId, "a", "agent_id=null は親の初回担当AI(a)を継承");
  assert.equal(lane11.title, "告知チェック");
  assert.equal(lane11.flowStep, 3);
  assert.equal(lane11.assignedAgentId, "c");

  // Complete both lanes of Stage 1 -> Stage 2 (1 merge lane) spawns
  await recordEvent(db, agentA, lane10.id, "claim", { version: 0, assignedOnly: true }, undefined, at(11));
  await recordEvent(db, agentC, lane11.id, "claim", { version: 0, assignedOnly: true }, undefined, at(11));
  await recordEvent(db, agentA, lane10.id, "complete", { version: 1, message: "統合OK" }, undefined, at(11.5));
  assert.equal(
    (await listTasks(db, owner, new URLSearchParams())).filter((r) => r.parentId === created.id).length,
    4,
  );
  await recordEvent(db, agentC, lane11.id, "complete", { version: 1, message: "告知OK" }, undefined, at(11.6));
  const afterStage1Done = (await listTasks(db, owner, new URLSearchParams())).filter(
    (row) => row.parentId === created.id,
  );
  assert.equal(afterStage1Done.length, 5);
  const lane20 = afterStage1Done.find((r) => r.flowStage === 2 && r.flowLane === 0)!;
  assert.equal(lane20.title, "本番リリース完了");
  assert.equal(lane20.flowStep, 4);
  assert.equal(lane20.assignedAgentId, "a");

  // Direct retry on parallel child step is rejected (409)
  await recordEvent(db, agentA, lane20.id, "claim", { version: 0, assignedOnly: true }, undefined, at(12));
  await recordEvent(db, agentA, lane20.id, "complete", { version: 1, message: "完了" }, undefined, at(12.2));
  await assert.rejects(
    () => controlTask(db, owner, lane20.id, "retry", { version: 2 }),
    (err: unknown) => taskErrorStatus(err) === 409,
  );

  // Hayate sanitization strips agent_id while exposing stages
  const detail = await ownerTaskDetail(db, owner, created.id);
  const sanitized = sanitizeWorkflowForHayate(detail.runWorkflow);
  assert.equal(sanitized?.stages?.length, 3);
  assert.equal("agent_id" in (sanitized?.stages?.[0]?.lanes[0] ?? {}), false);
});

test("並列ステージで1レーンでも中止されると合流は成立せず後続ステージを生成しない", async (t) => {
  const { db, owner, agentA } = fixture(t);

  const created = await saveRequest(
    db,
    owner,
    {
      title: "中止テスト並列",
      description: "片方が中止されたら次へ進まない",
      assignedAgentId: "a",
      workflow: {
        stages: [
          {
            lanes: [
              { title: "調査A", agent_id: "a" },
              { title: "調査B", agent_id: "c" },
            ],
            merge: "all",
          },
          { lanes: [{ title: "合流まとめ" }] },
        ],
      },
      requestId: randomUUID(),
    },
  );
  await recordEvent(db, agentA, created.id, "claim", { version: 0, assignedOnly: true }, undefined, at(9));
  const children = (await listTasks(db, owner, new URLSearchParams())).filter((r) => r.parentId === created.id);
  const laneA = children.find((r) => r.flowLane === 0)!;
  const laneB = children.find((r) => r.flowLane === 1)!;

  // Cancel lane B, then complete lane A
  await controlTask(db, owner, laneB.id, "cancel", { version: 0 });
  await recordEvent(db, agentA, laneA.id, "claim", { version: 0, assignedOnly: true }, undefined, at(9.2));
  await recordEvent(db, agentA, laneA.id, "complete", { version: 1, message: "Aだけ完了" }, undefined, at(9.5));

  const finalChildren = (await listTasks(db, owner, new URLSearchParams())).filter(
    (r) => r.parentId === created.id,
  );
  assert.equal(finalChildren.length, 2, "片方が中止された場合は合流ステージを生成しない");
});

test("定期予定の並列ワークフロー: 0030トリガーと競合せず実行回からFan-out/Fan-inし、権限と委譲チェックも機能する", async (t) => {
  const { db, owner, member, agentA, agentC } = fixture(t);

  // Owner-assigned schedule cannot define parallel stages
  await assert.rejects(
    () =>
      manageSchedule(db, owner, {
        title: "人担当並列不可",
        assignee: "owner",
        brief: { goal: "g", work: "w", done: "d" },
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        workflow: {
          overlap: "parallel",
          depends_on: [],
          steps: [],
          stages: [{ lanes: [{ title: "並列1" }, { title: "並列2" }] }],
        },
      }),
    (err: unknown) => taskErrorStatus(err) === 400,
  );

  // Agent without assignScheduleSteps cannot assign another agent in stages
  await assert.rejects(
    () =>
      saveSchedule(db, agentA, {
        title: "権限なし委譲",
        brief: { goal: "g", work: "w", done: "d" },
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        workflow: {
          overlap: "parallel",
          depends_on: [],
          steps: [],
          stages: [
            { lanes: [{ title: "A作業" }, { title: "C作業", agent_id: "c" }] },
            { lanes: [{ title: "合流" }] },
          ],
        },
      }),
    (err: unknown) => taskErrorStatus(err) === 403,
  );

  // Owner creates parallel schedule with agent C on lane 2
  const sched = await manageSchedule(
    db,
    owner,
    {
      title: "毎朝並列チェック",
      agentId: "a",
      brief: { goal: "朝会準備", work: "並列確認", done: "合流完了" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: {
        overlap: "parallel",
        depends_on: [],
        steps: [],
        stages: [
          {
            lanes: [
              { title: "障害チェック", agent_id: "a" },
              { title: "KPI集計", agent_id: "c" },
            ],
            merge: "all",
          },
          { lanes: [{ title: "朝会サマリ" }] },
        ],
      },
    },
    at(7),
  );

  // Agent A can update start time on same stages/agents without assignScheduleSteps!
  const updatedSched = await saveSchedule(
    db,
    agentA,
    {
      schedule_id: sched.id,
      version: sched.version,
      workflow: {
        overlap: "parallel",
        depends_on: [],
        steps: [],
        stages: [
          {
            lanes: [
              { title: "障害チェック", agent_id: "a" },
              { title: "KPI集計", agent_id: "c", start: { day_offset: 0, hour: 9, minute: 15 } },
            ],
            merge: "all",
          },
          { lanes: [{ title: "朝会サマリ" }] },
        ],
      },
    },
    at(7.5),
  );
  assert.ok(updatedSched.version > sched.version);

  // Grant assignScheduleSteps -> agent A can change lane agents too
  await manage(db, owner, ["agents", "a"], "PATCH", { assignScheduleSteps: true });

  // Materialize schedule occurrence at 09:00 and run full Fan-out -> Fan-in
  await generateDay(db, day, at(8));
  const snap = await boardSnapshot(db, owner, at(9.5));
  const run = snap.tasks.find((taskRow) => taskRow.scheduleId === sched.id)!;
  assert.ok(run);
  assert.deepEqual(run.runWorkflow?.steps, []);
  assert.equal(run.runWorkflow?.stages?.length, 2);

  await recordEvent(db, agentA, run.id, "claim", { version: 0, assignedOnly: true }, undefined, at(9));
  const stage0 = (await listTasks(db, owner, new URLSearchParams())).filter((r) => r.parentId === run.id);
  assert.equal(stage0.length, 2, "0030トリガーと競合せずステージ0の2レーンのみ生成");
  const l0 = stage0.find((r) => r.flowLane === 0)!;
  const l1 = stage0.find((r) => r.flowLane === 1)!;
  assert.equal(l0.assignedAgentId, "a");
  assert.equal(l1.assignedAgentId, "c");
  assert.equal(l1.stepStartAt?.getTime(), at(9.25).getTime());

  await recordEvent(db, agentA, l0.id, "claim", { version: 0, assignedOnly: true }, undefined, at(9.1));
  await recordEvent(db, agentA, l0.id, "complete", { version: 1, message: "障害なし" }, undefined, at(9.2));
  assert.equal(
    (await listTasks(db, owner, new URLSearchParams())).filter((r) => r.parentId === run.id).length,
    2,
  );
  await recordEvent(db, agentC, l1.id, "claim", { version: 0, assignedOnly: true }, undefined, at(9.3));
  await recordEvent(db, agentC, l1.id, "complete", { version: 1, message: "集計完了" }, undefined, at(9.4));

  const allChildren = (await listTasks(db, owner, new URLSearchParams())).filter((r) => r.parentId === run.id);
  assert.equal(allChildren.length, 3);
  const mergeTask = allChildren.find((r) => r.flowStage === 1 && r.flowLane === 0)!;
  assert.equal(mergeTask.title, "朝会サマリ");
  assert.equal(mergeTask.assignedAgentId, "a");

  // Cross-board move rejects parallel workflow with board-local lane agent_id
  const sharedProj = await saveProject(db, member, { name: "共有移動先", color: "#2563eb" });
  const invite = await createInviteLink(
    db,
    member,
    sharedProj.id,
    { role: "editor", expiresInDays: 7, maxUses: 1 },
    { origin: "https://taka.example.test", now: at(9) },
  );
  await acceptInviteToken(
    db,
    owner,
    { token: invite.url.split("/invite/")[1]! },
    { email: "u@example.test", emailVerified: true },
    at(9),
  );
  const localParallel = await saveRequest(
    db,
    owner,
    {
      title: "ローカル並列",
      description: "他AIあり",
      assignedAgentId: "a",
      workflow: {
        stages: [
          { lanes: [{ title: "L1" }, { title: "L2", agent_id: "c" }] },
        ],
      },
      requestId: randomUUID(),
    },
  );
  await assert.rejects(
    () =>
      saveRequest(
        db,
        owner,
        {
          requestVersion: localParallel.requestUpdatedAt!.getTime(),
          title: "ローカル並列",
          description: "移動テスト",
          projectId: sharedProj.id,
        },
        localParallel.id,
      ),
    (err: unknown) =>
      taskErrorStatus(err) === 400 &&
      err instanceof Error &&
      /共有プロジェクトの AI に変更してから移動/.test(err.message),
  );
});

test("UI ヘルパー: detail.js の DAG 表示・timeline.js の並列表示・validateStageStarts の境界値", () => {
  const parallelStages = normalizeWorkflowStages({
    stages: [
      {
        lanes: [
          { title: "フロント調査", start: { day_offset: 0, hour: 12, minute: 0 } },
          { title: "バックエンド調査", start: { day_offset: 0, hour: 10, minute: 0 } },
        ],
        merge: "all",
      },
      { lanes: [{ title: "統合レビュー", start: { day_offset: 0, hour: 11, minute: 0 } }] },
    ],
  });
  assert.match(validateStageStarts(parallelStages) ?? "", /前ステージ（ステージ 1）以降/);

  const detailCode = readFileSync("public/live/detail.js", "utf8");
  const timelineCode = readFileSync("public/live/timeline.js", "utf8");
  const ctx = {
    document: {
      querySelector: () => ({ addEventListener: () => {} }),
      addEventListener: () => {},
    },
    window: {
      takaScheduleValidation: {
        normalizeWorkflowStages,
        hasParallelStages,
        countWorkflowLanes,
        validateStageStarts,
      },
    },
    escapeHtml: (s: unknown) => String(s ?? ""),
    icon: () => "<svg/>",
    link: (row: { id: string }) => `#tasks/${row.id}`,
    currentPage: "tasks",
    statusTag: (k: number) => `<span>status:${k}</span>`,
    formatTime: (iso: string) => iso,
    waitingReason: () => null,
    liveBoard: { overview: () => ({ agents: [{ id: "a", name: "AI-A" }], sharedAgents: [] }) },
    rows: [
      {
        id: "child-0",
        k: 3,
        title: "フロント調査",
        raw: { id: "child-0", parentId: "p1", flowStep: 0, flowStage: 0, flowLane: 0, status: "completed", agentName: "AI-A" },
      },
      {
        id: "child-1",
        k: 1,
        title: "バックエンド調査",
        raw: { id: "child-1", parentId: "p1", flowStep: 1, flowStage: 0, flowLane: 1, status: "in_progress", agentName: "AI-C" },
      },
    ],
  };
  runInNewContext(timelineCode + "\n" + detailCode, ctx);
  const runWorkflow = {
    steps: [],
    stages: [
      { lanes: [{ title: "フロント調査", agent_id: "a" }, { title: "バックエンド調査" }], merge: "all" },
      { lanes: [{ title: "統合レビュー" }] },
    ],
  };
  const html = (ctx as unknown as { taskWorkflowSection: (t: unknown) => string }).taskWorkflowSection({
    id: "p1",
    status: "in_progress",
    runWorkflow,
  });
  assert.match(html, /detail-workflow-dag/);
  assert.match(html, /並列・AND合流/);
  assert.match(html, /合流待ち 1\/2 · すべて完了で次へ/);
  assert.match(html, /2件並列/);

  const preview = (ctx as unknown as { planPreview: (f: unknown, a: unknown[]) => string }).planPreview(
    runWorkflow,
    [{ id: "a", name: "AI-A" }],
  );
  assert.match(preview, /並列分岐・すべて完了で次へ/);
  assert.match(preview, /2件並列 · すべて完了で次へ/);
});
