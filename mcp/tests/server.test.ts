import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { handleMcp, type TaskOperations } from "../src/server.ts";
import { inheritReportLinks } from "../src/authoring.ts";
import { isReviewQuestion } from "../src/reply-options.ts";

const emptyInbox = { agent_inbox: { has_pending_replies: false } };
const tasks: TaskOperations = {
  getInstructions: async scope => ({...scope, version:0, instructions:"", can_update:false}),
  updateInstructionsBatch: async args => args,
  updateInstructions: async args => args,
  instructionHistory: async args => ({...args, history:[]}),
  hasPendingReplies: async () => false,
  pendingActions: async () => ({
    actions: [], nextOffset: null,
    agent_inbox: { has_pending_replies: false, has_pending_actions: false },
  }),
  schedules: async (enabled) => [{ enabled }],
  saveSchedule: async (args) => args,
  cancelScheduledRun: async (id, version, assignmentVersion) => ({ id, version, assignmentVersion, status: "cancelled" }),
  projects: async () => [{ id: "p" }],
  proposeWork: async (id, draft) => ({ id, ...draft }),
  attachments: async (id, cursor) => ({ id, cursor }),
  attachment: async () => ({ media: "image/png", data: "AQ==" }),
  submitArtifact: async (id, version, name, data) => ({ id, version, name, data }),
  proposeFollowup: async (id, draft) => ({ id, ...draft, status: "pending" }),
  saveProject: async (change, id) => ({ ...change, id: id ?? "new" }),
  listIntake: async (after) => ({ after }),
  routeIntake: async (id, change) => ({ id, change }),
  list: async (params) => [Object.fromEntries(params)],
  get: async (id) => ({
    id,
    taskOrigin: "one_off",
    latestKind: id === "answered" ? "reply" : "progress",
  }),
  write: async (change, id) => ({ id, change }),
  record: async (id, action, body) => ({ id, action, ...body }),
  errorStatus: () => 500,
};

function post(
  message: object,
  backend = tasks,
  extra: Record<string, string> = {},
) {
  return handleMcp(
    new Request("https://example.test/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...extra,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...message }),
    }),
    backend,
  );
}
async function call(name: string, args: object, backend = tasks) {
  const response = await post(
    { method: "tools/call", params: { name, arguments: args } },
    backend,
  );
  assert.equal(response.status, 200);
  const { result } = await response.json();
  if (!result.isError) {
    assert.ok(result.structuredContent);
    assert.deepEqual(
      JSON.parse(result.content[0].text),
      result.structuredContent,
    );
  }
  return result;
}

test("MCP 入力上限: 通常の検索は利用でき、予算を超える構造は扱わない", async () => {
  assert.equal((await call("list_tasks", { q: "通常の検索" })).isError, undefined);
  const result = await call("list_tasks", {
    q: "通常の検索",
    metadata: Array.from({ length: 256 }, () => "fixture"),
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /(?:256|too many|maximum input)/i);
});

test("定期実行回だけは初期化を読まなくても MCP の各ツール出力から実行方法が分かる", async () => {
  const occurrence = {
    id: "run",
    taskOrigin: "scheduled_occurrence",
    scheduleId: "plan",
    scheduledAt: new Date("2025-02-03T00:00:00Z"),
    latestKind: null,
  };
  const standalone = { id: "solo", taskOrigin: "one_off", latestKind: null };
  const backend = {
    ...tasks,
    list: async () => [occurrence, standalone],
    get: async (id: string) => id === "run" ? occurrence : standalone,
    record: async (id: string) => id === "run" ? occurrence : standalone,
  };
  const { structuredContent: list } = await call("list_tasks", {}, backend);
  const [recurring, single] = list.tasks;
  const note = recurring.scheduledRunGuidance;
  assert.match(note, /TAKA が定期予定から各回のタスクを作りますが、AI は自動起動しません/);
  assert.match(note, /今回の実行回だけを処理/);
  assert.match(note, /明示.*未完了のサブタスク.*claim_task を呼ばずに cancel_scheduled_run/);
  assert.match(note, /定期予定・リマインダー・外部ジョブを新規登録してはいけません/);
  assert.equal(recurring.scheduleId, occurrence.scheduleId);
  assert.equal(recurring.scheduledAt, occurrence.scheduledAt.toISOString());
  assert.deepEqual(single, standalone);
  for (const tool of ["get_task", "claim_task"]) {
    assert.equal((await call(tool, { task_id: "run" }, backend)).structuredContent.scheduledRunGuidance, note);
    assert.equal("scheduledRunGuidance" in (await call(tool, { task_id: "solo" }, backend)).structuredContent, false);
  }
  const response = await post({
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  }, backend);
  const { result } = await response.json();
  assert.ok(result.instructions.includes(note));
  assert.ok(result.instructions.includes(list.boardGuidance));
  assert.match(result.instructions, /assigned_only=true/);
});

test("MCP の初期化、ツール一覧、非対応のバージョンと応答形式", async () => {
  const res = await post({
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "client", version: "1" },
    },
  });
  const { result: initialization } = await res.json();
  assert.equal(initialization.protocolVersion, "2025-06-18");
  assert.match(initialization.instructions, /人と AI の共有タスクボード/);
  assert.match(initialization.instructions, /claim_task に成功してから作業/);
  assert.match(initialization.instructions, /instructions_version.*get_instructions/);
  assert.match(initialization.instructions, /update_instructions/);
  assert.match(initialization.instructions, /reply_options.*承認として扱わない/);
  assert.match(initialization.instructions, /report_progress を status=waiting_for_input/);
  assert.match(initialization.instructions, /修正依頼後の再確認でも対象リンクは report\.links/);
  assert.match(initialization.instructions, /links=\[\]/);
  assert.match(initialization.instructions, /人の返信は get_task で読み/);
  assert.match(initialization.instructions, /明示的な承認があった場合だけ.*complete_task/);
  assert.match(initialization.instructions, /作業範囲への同意を、完成した成果の承認として使わない/);
  assert.match(initialization.instructions, /参加中の共有プロジェクトも list_projects/);
  assert.match(initialization.instructions, /役割が viewer のプロジェクトは閲覧専用/);
  assert.match(initialization.instructions, /update_instructions \/ update_instructions_batch.*admin 役割と管理権限（manageInstructions）/);
  assert.match(initialization.instructions, /update_project.*admin 役割とプロジェクト管理権限（manageProjects）/);
  assert.match(initialization.instructions, /所有者のボード全体ルールは参照できません/);
  assert.equal(res.headers.get("mcp-session-id"), null);
  const oversized = await post({
    method: "tools/list", params: { q: "x".repeat(128 * 1024) },
  });
  assert.equal(oversized.status, 413);
  assert.match(oversized.headers.get("cache-control")!, /no-store/);
  assert.match(res.headers.get("cache-control")!, /no-store/);
  const { result } = await (await post({ method: "tools/list" })).json();
  assert.deepEqual(result.tools.map((t: { name: string }) => t.name).sort(), [
    "cancel_scheduled_run",
    "claim_task",
    "complete_task",
    "create_project",
    "create_schedule",
    "create_task",
    "get_attachment",
    "get_instructions",
    "get_pending_actions",
    "get_task",
    "list_attachments",
    "list_instruction_history",
    "list_intake",
    "list_projects",
    "list_schedules",
    "list_tasks",
    "propose_followup_task",
    "propose_task_plan",
    "report_progress",
    "request_handoff",
    "route_intake",
    "submit_artifact",
    "update_instructions",
    "update_instructions_batch",
    "update_project",
    "update_schedule",
    "update_task",
  ]);
  const desc = (name: string) =>
    result.tools.find((t: { name: string; description: string }) => t.name === name).description;
  assert.match(desc("list_projects"), /参加中の共有プロジェクト.*共有役割（shared \/ role）/);
  assert.match(desc("get_instructions"), /参加中の共有プロジェクトも参照可、所有者の全体ルールは非公開/);
  assert.match(desc("update_instructions"), /共有プロジェクトでは admin 役割と manageInstructions の両方/);
  assert.match(desc("update_instructions_batch"), /共有プロジェクトでは admin 役割と manageInstructions の両方/);
  assert.match(desc("update_project"), /共有プロジェクトではさらに admin 役割/);
  const progress = result.tools.find(
    (t: { name: string }) => t.name === "report_progress",
  );
  assert.match(progress.description, /report\.links/);
  assert.match(progress.description, /links=\[\]/);
  assert.match(progress.inputSchema.properties.report.properties.links.description, /引き継ぎ/);
  const filters = result.tools.find((t: { name: string }) => t.name === "list_tasks").inputSchema.properties;
  assert.deepEqual(filters.status.enum, ["pending","in_progress","waiting_for_input","completed","cancelled"]);
  assert.deepEqual(filters.priority.enum, ["urgent","high","normal","low"]);
  assert.deepEqual(progress.inputSchema.properties.question_type.enum, ["review","choice","text","permission"]);
  const options = progress.inputSchema.properties.reply_options;
  assert.equal(options.type, "array");
  assert.equal(options.items.maxLength, 80);
  assert.equal(options.minItems, 1);
  assert.equal(options.maxItems, 4);
  assert.ok(!progress.inputSchema.required.includes("reply_options"));
  for (const { name, annotations } of result.tools) {
    const readOnly = [
      "list_attachments", "get_attachment", "get_instructions", "list_instruction_history",
      "get_pending_actions",
      "list_intake",
      "list_projects",
      "list_tasks",
      "list_schedules",
      "get_task",
    ].includes(name);
    assert.deepEqual(
      annotations,
      {
        readOnlyHint: readOnly,
        destructiveHint:
          !readOnly && !["create_task", "create_schedule", "create_project", "route_intake", "propose_followup_task", "submit_artifact", "request_handoff", "propose_task_plan"].includes(name),
        openWorldHint: false,
      },
      name,
    );
  }
  assert.equal(
    (
      await post({ method: "tools/list" }, tasks, {
        "mcp-protocol-version": "bad",
      })
    ).status,
    400,
  );
  assert.equal(
    (await post({ method: "tools/list" }, tasks, { Accept: "text/html" }))
      .status,
    406,
  );
});
test("担当、タグ、状態、検索語、着手可否を同時に指定できる", async () => {
  assert.deepEqual((await call("list_projects", {})).structuredContent, {
    projects: [{ id: "p" }],
    ...emptyInbox,
  });
  assert.equal(
    (await call("list_projects", { board_id: "other" })).isError,
    true,
  );
  const args = {
    agent_id: "a",
    project_id: "p",
    status: "pending",
    q: "A & B",
    claimable_only: true,
    awaiting_agent_only: true,
  };
  assert.deepEqual((await call("list_tasks", args)).structuredContent.tasks, [
    {
      agentId: "a",
      projectId: "p",
      status: "pending",
      q: "A & B",
      claimable_only: "true",
      awaiting_agent_only: "true",
    },
  ]);
  assert.deepEqual((await call("list_tasks", {})).structuredContent.tasks, [
    {},
  ]);
});
test("巡回は自分宛ての絞り込みと引き受けの条件をサーバーへ渡す", async () => {
  const own = { assigned_only: true };
  const list = (await call("list_tasks", own)).structuredContent;
  assert.deepEqual(list.tasks, [{ assigned_only: "true" }]);
  assert.match(list.boardGuidance, /巡回/);
  assert.match(list.boardGuidance, /get_pending_actions/);
  assert.match(list.boardGuidance, /個別の仕事/);
  assert.equal((await call("get_task", { task_id: "a" })).structuredContent.boardGuidance, list.boardGuidance);
  // Default claim_task enforces assignedOnly=true; explicit false opts in for unassigned tasks.
  assert.equal((await call("claim_task", { task_id: "a" })).structuredContent.assignedOnly, true);
  assert.equal((await call("claim_task", { task_id: "a", ...own })).structuredContent.assignedOnly, true);
  assert.equal((await call("claim_task", { task_id: "a", assigned_only: false })).structuredContent.assignedOnly, false);
  const claimConflict = await call("claim_task", { task_id: "a" }, {
    ...tasks,
    record: async () => { throw Error("unassigned"); },
    errorStatus: () => 409,
  });
  assert.equal(claimConflict.isError, true);
  assert.match(claimConflict.content[0].text, /assigned_only=false/);
  for (const tool of ["list_tasks", "claim_task"]) {
    assert.equal((await call(tool, { ...(tool === "claim_task" && { task_id: "a" }), assigned_only: "true" })).isError, true);
  }
});
test("登録と編集で省略・タグ解除・境界値を区別する", async () => {
  const title = "鷹".repeat(160);
  assert.equal((await call("update_task", { task_id: "a" })).isError, true);
  const created = await call("create_task", { title, project_id: "p" });
  assert.ok(!created.isError);
  assert.deepEqual(created.structuredContent.change, { title, projectId: "p" });
  assert.deepEqual(
    (await call("update_task", { task_id: "a", description: "" }))
      .structuredContent,
    { id: "a", change: { description: "" }, ...emptyInbox },
  );
  assert.deepEqual(
    (await call("update_task", { task_id: "a", project_id: null }))
      .structuredContent.change,
    { projectId: null },
  );
  for (const args of [
    { title: " " },
    { title: title + "a" },
    { title, agent_id: "fake" },
    { title, board_id: "other" },
  ]) {
    assert.equal((await call("create_task", args)).isError, true);
  }
  assert.equal(
    (await call("update_task", { task_id: "a", status: "completed" })).isError,
    true,
  );
});
test("引き受け、進捗、質問、返信後の再開、完了に版と本文を渡す", async () => {
  assert.deepEqual(
    (await call("claim_task", { task_id: "a" })).structuredContent,
    { id: "a", action: "claim", version: 0, assignedOnly: true, ...emptyInbox },
  );
  assert.deepEqual(
    (await call("claim_task", { task_id: "a", assigned_only: false })).structuredContent,
    { id: "a", action: "claim", version: 0, assignedOnly: false, ...emptyInbox },
  );
  const args = {
    task_id: "a",
    message: "確認",
    version: 2,
    status: "in_progress",
  };
  for (const [task_id, status, action] of [
    ["a", "in_progress", "progress"],
    ["a", "waiting_for_input", "questions"],
    ["answered", "in_progress", "resume"],
  ]) {
    const result = await call("report_progress", { ...args, task_id, status });
    assert.deepEqual(result.structuredContent, {
      id: task_id,
      action,
      version: 2,
      message: "確認",
      ...emptyInbox,
    });
  }
  for (const patch of [
    { version: -1 },
    { version: 1.5 },
    { message: "  " },
    { status: "completed" },
    { user_id: "x" },
  ]) {
    assert.equal(
      (await call("report_progress", { ...args, ...patch })).isError,
      true,
    );
  }
  const done = {
    task_id: "a",
    version: 4,
    summary: "完了",
    artifact_url: "https://example.org/test",
  };
  assert.deepEqual((await call("complete_task", done)).structuredContent, {
    id: "a",
    action: "complete",
    version: 4,
    message: "完了",
    artifactUrl: done.artifact_url,
    ...emptyInbox,
  });
  assert.equal(
    (
      await call("complete_task", {
        ...done,
        artifact_url: "http://example.org",
      })
    ).isError,
    true,
  );
});
test("競合・担当外・内部エラーの区別と秘密情報の保護", async () => {
  for (const [code, hint] of [
    [409, "競合"],
    [403, "担当"],
    [404, "対象"],
    [500, "処理できません"],
  ] as const) {
    const result = await call(
      "get_task",
      { task_id: "a" },
      {
        ...tasks,
        get: async () => {
          throw Error("sensitive SQL");
        },
        errorStatus: () => code,
      },
    );
    assert.equal(result.isError, true);
    assert.ok(result.content[0].text.includes(hint));
    assert.ok(!JSON.stringify(result).includes("sensitive SQL"));
  }
});
test("stdio は外部の平文 URL、認証情報入り URL、不正なキーを拒否する", () => {
  const token = "taka_" + "A".repeat(43);
  for (const [url, key] of [
    ["http://example.org/mcp", token],
    ["https://user@example.org/mcp", token],
    ["https://example.org/mcp?key=x", token],
    ["https://example.org/mcp", "abc"],
  ]) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../src/stdio.ts", import.meta.url))],
      { env: { TAKA_MCP_URL: url, TAKA_API_KEY: key }, encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /TAKA_MCP_URL/);
    assert.ok(!result.stderr.includes(key));
  }
});

test("定期予定の最短間隔・週の曜日・停止・再開をツール境界で検証する", async () => {
  const create = {
    title: "review",
    brief: { goal: "運用を確認", work: "前回からの変更を確認する", done: "結果を報告する" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 0 },
  };
  assert.deepEqual(
    (await call("create_schedule", create)).structuredContent,
    { ...create, ...emptyInbox },
  );
  const candidates = [{ id: "muse", name: "ミューゼ" }];
  const allowed = { ...tasks, scheduleStepCandidates: async () => candidates };
  assert.deepEqual((await call("list_schedules", {}, allowed)).structuredContent.stepAgentCandidates, candidates);
  const workflow = { overlap: "serial", steps: ["集計", "検算"], depends_on: [], step_agent_ids: [null, "muse"] };
  const change = { schedule_id: "s", version: 12, workflow };
  assert.deepEqual((await call("create_schedule", { ...create, workflow })).structuredContent.workflow, workflow);
  assert.deepEqual((await call("update_schedule", change)).structuredContent.workflow, workflow);
  assert.equal((await call("update_schedule", { ...change, workflow: { ...workflow, step_agent_ids: ["muse"] } })).isError, true);
  const daily19 = { ...create, rule: { frequency: "daily", hour: 19, minute: 0 } };
  const timedWorkflow = {
    overlap: "parallel",
    steps: ["準備", "集計", "翌日共有", "最終確認"],
    depends_on: [],
    step_starts: [null, { day_offset: 0, hour: 19, minute: 0 }, { day_offset: 1 }, { day_offset: 30, hour: 23, minute: 59 }],
  };
  assert.deepEqual(
    (await call("create_schedule", { ...daily19, workflow: timedWorkflow })).structuredContent.workflow,
    timedWorkflow,
  );
  assert.deepEqual(
    (await call("create_schedule", {
      ...create,
      rule: { frequency: "hourly", minute: 15 },
      workflow: {
        overlap: "parallel",
        steps: ["最終回後", "翌日"],
        depends_on: [],
        step_starts: [{ day_offset: 0, hour: 23, minute: 15 }, { day_offset: 1 }],
      },
    })).structuredContent.workflow.step_starts,
    [{ day_offset: 0, hour: 23, minute: 15 }, { day_offset: 1 }],
  );
  assert.deepEqual(
    (await call("update_schedule", {
      schedule_id: "s",
      version: 12,
      rule: { frequency: "daily", hour: 19, minute: 0 },
      workflow: timedWorkflow,
    })).structuredContent.workflow,
    timedWorkflow,
  );
  const badLen = await call("create_schedule", {
    ...daily19,
    workflow: { ...timedWorkflow, step_starts: [{ day_offset: 1 }] },
  });
  assert.equal(badLen.isError, true);
  assert.match(badLen.content[0].text, /件数が工程数と一致していません/);
  for (const badStarts of [
    [{ day_offset: 1 }],
    [null, { day_offset: -1 }, null, null],
    [null, { day_offset: 31 }, null, null],
    [null, { day_offset: 1, hour: 9 }, null, null],
    [null, { day_offset: 1, minute: 30 }, null, null],
    [null, { day_offset: 0 }, null, null],
    [null, { day_offset: 0, hour: 18, minute: 59 }, null, null],
    [null, { day_offset: 1, hour: 10, minute: 0 }, null, { day_offset: 1, hour: 9, minute: 59 }],
  ]) {
    assert.equal(
      (await call("create_schedule", {
        ...daily19,
        workflow: { ...timedWorkflow, step_starts: badStarts },
      })).isError,
      true,
    );
  }
  assert.equal(
    (await call("create_schedule", {
      ...create,
      rule: { frequency: "hourly", minute: 15 },
      workflow: {
        overlap: "parallel",
        steps: ["当日"],
        depends_on: [],
        step_starts: [{ day_offset: 0, hour: 23, minute: 14 }],
      },
    })).isError,
    true,
  );
  assert.equal(
    (await call("update_schedule", {
      schedule_id: "s",
      version: 12,
      rule: { frequency: "daily", hour: 20, minute: 0 },
      workflow: timedWorkflow,
    })).isError,
    true,
  );
  const denied = await call("update_schedule", change, {
    ...tasks, saveSchedule: async () => { throw new Error("private"); }, errorStatus: () => 403,
  });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /子タスクの担当変更を許可/);
  assert.doesNotMatch(denied.content[0].text, /private/);
  const { brief, ...withoutBrief } = create;
  for (const invalid of [withoutBrief, { ...withoutBrief, description: "自由文" },
    { ...create, brief: { ...brief, goal: " " } },
    { ...create, brief: { ...brief, work: "作".repeat(161) } },
    { ...create, brief: { ...brief, done: "完了\n複数行" } },
  ]) {
    assert.equal((await call("create_schedule", invalid)).isError, true);
  }
  const edit = { schedule_id: "s", version: 12 };
  assert.equal((await call("update_schedule", { ...edit, description: "自由文" })).isError, true);
  assert.equal((await call("update_schedule", { ...edit, brief: { goal: "目的だけ" } })).isError, true);
  assert.deepEqual((await call("update_schedule", { ...edit, brief })).structuredContent,
    { ...edit, brief, ...emptyInbox });
  for (const rule of [
    { frequency: "weekdays", hour: 9, minute: 0 },
    { frequency: "weekdays", hour: 9, minute: 0, iso_weekdays: [1, 3, 5] },
    { frequency: "weekdays", hour: 9, minute: 0, iso_weekdays: [7] },
  ]) {
    assert.deepEqual(
      (await call("create_schedule", { ...create, rule })).structuredContent,
      { ...create, rule, ...emptyInbox },
    );
  }
  for (const rule of [
    { frequency: "hourly", minute: 0, interval: 30 },
    { frequency: "hourly", minute: 60 },
    { frequency: "daily", minute: 0, hour: 24 },
    { frequency: "weekly", minute: 0, hour: 9, iso_weekday: 0 },
    { frequency: "weekly", minute: 0, hour: 9, iso_weekday: 8 },
    { frequency: "weekdays", minute: 0, hour: 9, iso_weekdays: [] },
    { frequency: "weekdays", minute: 0, hour: 9, iso_weekdays: [1, 1] },
    { frequency: "weekdays", minute: 0, hour: 9, iso_weekdays: [0] },
    { frequency: "weekdays", minute: 0, hour: 9, iso_weekdays: [8] },
    { frequency: "weekdays", minute: 0, hour: 9, iso_weekdays: [1, 2, 3, 4, 5, 6, 7, 1] },
    { frequency: "weekdays", minute: 0, hour: 9, extra: true },
    { frequency: "daily", minute: 10 },
  ]) {
    assert.equal(
      (await call("create_schedule", { ...create, rule })).isError,
      true,
    );
  }
  for (const enabled of [true, false]) {
    const update = { schedule_id: "s", version: 12, enabled };
    assert.deepEqual(
      (await call("update_schedule", update)).structuredContent,
      { ...update, ...emptyInbox },
    );
    assert.deepEqual(
      (await call("list_schedules", { enabled })).structuredContent,
      { schedules: [{ enabled }], ...emptyInbox },
    );
  }
  assert.equal(
    (await call("update_schedule", { schedule_id: "s", version: 12 })).isError,
    true,
  );
  assert.equal(
    (await call("update_schedule", { schedule_id: "s", enabled: true }))
      .isError,
    true,
  );
});

test("計画の親子、期限、優先度、先行タスクを伝え、解除と省略を区別する", async () => {
  const plan = {
    priority: "urgent",
    due_on: "2028-02-29",
    parent_id: "parent",
    dependency_ids: ["a", "b"],
  };
  assert.deepEqual(
    (await call("create_task", { title: "child", ...plan })).structuredContent
      .change,
    {
      title: "child",
      projectId: null,
      priority: "urgent",
      dueOn: "2028-02-29",
      parentId: "parent",
      dependencyIds: ["a", "b"],
    },
  );
  assert.deepEqual(
    (
      await call("update_task", {
        task_id: "a",
        due_on: null,
        parent_id: null,
        dependency_ids: [],
      })
    ).structuredContent.change,
    { dueOn: null, parentId: null, dependencyIds: [] },
  );
  assert.deepEqual(
    (
      await call("list_tasks", {
        status: "cancelled",
        priority: "high",
        parent_id: "parent",
      })
    ).structuredContent.tasks,
    [{ status: "cancelled", priority: "high", parentId: "parent" }],
  );
  for (const input of [
    { priority: "immediate" },
    { due_on: "2027-02-29" },
    { dependency_ids: [""] },
  ]) {
    assert.equal(
      (await call("create_task", { title: "a", ...input })).isError,
      true,
    );
  }
});

test("プロジェクトツールは作成と部分編集を区別し、入力を厳密に検証する", async () => {
  const attrs = { name: "  開発  ", color: "#205bda" };
  assert.deepEqual((await call("create_project", attrs)).structuredContent, {
    id: "new", name: "開発", color: "#205bda", ...emptyInbox,
  });
  assert.deepEqual((await call("update_project", {
    project_id: "p", color: "#123abc",
  })).structuredContent, { id: "p", color: "#123abc", ...emptyInbox });
  const attempted: object[] = [];
  const backend = {
    ...tasks,
    saveProject: async (change: object) => {
      attempted.push(change);
      return {};
    },
  };
  for (const input of [
    { ...attrs, name: " " }, { ...attrs, name: "鷹".repeat(49) },
    { ...attrs, name: "a\0b" }, { ...attrs, color: "#fff" },
    { name: "開発" }, { ...attrs, board_id: "other" },
  ]) assert.equal((await call("create_project", input, backend)).isError, true);
  for (const input of [
    { project_id: "p" }, { project_id: "", name: "開発" },
    { project_id: "p", name: null }, { project_id: "p", archived_at: null },
  ]) assert.equal((await call("update_project", input, backend)).isError, true);
  assert.deepEqual(attempted, []);
});

test("返信候補は確認待ちの質問でのみ指定できる", async () => {
  const args = {
    task_id: "a",
    message: "PRの確認をお願いします。",
    version: 2,
    status: "waiting_for_input",
  };
  const options = [
    "マージしました。",
    "却下しました。",
    "修正してください。",
    "あ".repeat(80),
  ];
  const result = await call("report_progress", {
    ...args,
    reply_options: options,
  });
  assert.deepEqual(result.structuredContent, {
    id: "a",
    action: "questions",
    version: 2,
    message: args.message,
    replyOptions: options,
    ...emptyInbox,
  });
  for (const question_type of ["choice", "review", "permission", "text"]) {
    const response = await call("report_progress", {
      ...args, question_type, ...(question_type === "choice" && { reply_options: options }),
    });
    assert.equal(response.structuredContent?.questionType, question_type);
    assert.equal(response.structuredContent?.reviewRequired, question_type === "review" ? true : undefined);
  }
  const optionalReview = await call("report_progress", {
    ...args, question_type: "review", review_required: false,
  });
  assert.equal(optionalReview.structuredContent?.questionType, "review");
  assert.equal(optionalReview.structuredContent?.reviewRequired, false);
  for (const input of [
    { question_type: "unknown" }, { question_type: "choice" },
    { question_type: "choice", reply_options: ["A"] },
    { question_type: "choice", reply_options: options, review_required: true },
    { question_type: "permission", reply_options: options },
    { question_type: "text", status: "in_progress" },
  ]) assert.equal((await call("report_progress", { ...args, ...input })).isError, true);
  for (const reply_options of [
    null,
    "はい",
    [],
    [" "],
    [42],
    ["はい", " はい "],
    ["a\nb"],
    ["a\u0000b"],
    ["あ".repeat(81)],
    [...options, "5"],
  ]) {
    assert.equal(
      (await call("report_progress", { ...args, reply_options })).isError,
      true,
    );
  }
  assert.equal(
    (
      await call("report_progress", {
        ...args,
        status: "in_progress",
        reply_options: options,
      })
    ).isError,
    true,
  );
  assert.equal(isReviewQuestion("review", false), true);
  assert.equal(isReviewQuestion(undefined, true), true);
  assert.equal(isReviewQuestion("text", false), false);
  assert.equal(isReviewQuestion(undefined, false), false);
  const prevLinks = [{ label: "PR #407", url: "https://github.com/example/taka/pull/407" }];
  const prevReport = { summary: "初回確認", links: prevLinks };
  assert.deepEqual(inheritReportLinks({ summary: "再確認" }, prevReport), {
    summary: "再確認",
    links: prevLinks,
  });
  assert.deepEqual(inheritReportLinks({ summary: "リンク解除", links: [] }, prevReport), {
    summary: "リンク解除",
    links: [],
  });
  assert.deepEqual(inheritReportLinks({ summary: "空の前回" }, { summary: "前回", links: [] }), {
    summary: "空の前回",
  });
  assert.deepEqual(
    inheritReportLinks({ summary: "不正な前回" }, {
      summary: "前回",
      links: [{ label: "不許可", url: "http://example.org/x" }],
    }),
    { summary: "不正な前回" },
  );
});

test("対応待ちは自分の一覧と同時点の件数を返し、余分な入力と範囲外のページを拒否する", async () => {
  const pages: { limit: number; offset: number }[] = [];
  const agent_inbox = { has_pending_replies: false, has_pending_actions: true, scheduled_overdue: 1, assigned_ready: 1 };
  const actions = [{ id: "run", reason: "scheduled_overdue", scheduleId: "plan" }];
  let lookups = 0;
  const backend: TaskOperations = {
    ...tasks,
    inbox: async () => { lookups++; return agent_inbox; },
    pendingActions: async (page) => {
      pages.push(page);
      return { actions, nextOffset: null, agent_inbox };
    },
  };
  const page = (await call("get_pending_actions", {}, backend)).structuredContent;
  assert.deepEqual(page.agent_inbox, agent_inbox);
  assert.deepEqual(page.actions, actions);
  assert.match(page.scheduledRunGuidance, /今回の実行回/);
  assert.match(page.boardGuidance, /assigned_only=true/);
  await call("get_pending_actions", { limit: 50, offset: 3 }, backend);
  for (const args of [{ limit: 0 }, { limit: 51 }, { offset: -1 }, { limit: 1.5 }, { offset: "0" }, { agent_id: "peer" }, { board_id: "other" }]) {
    assert.equal((await call("get_pending_actions", args, backend)).isError, true);
  }
  assert.deepEqual(pages, [{ limit: 20, offset: 0 }, { limit: 50, offset: 3 }]);
  assert.equal(lookups, 0);
  assert.deepEqual((await call("list_projects", {}, backend)).structuredContent, { projects: [{ id: "p" }], agent_inbox });
  assert.equal(lookups, 1);
  const broken = { ...backend, pendingActions: async () => { throw Error("secret failure"); } };
  const failure = await call("get_pending_actions", {}, broken);
  assert.equal(failure.isError, true);
  assert.doesNotMatch(JSON.stringify(failure), /secret failure/);
});

test("全MCP成功応答の inbox を表示し、追加の確認失敗後も確定した書き込みの結果を返す", async () => {
  let receipts = 0;
  let lookups = 0;
  const backend = {
    ...tasks,
    write: async () => { receipts++; return { id: "saved", version: 0 }; },
    hasPendingReplies: async () => { lookups++; return true; },
  };
  const text = { agent_inbox: { has_pending_replies: true } };
  assert.deepEqual((await call("list_projects", {}, backend)).structuredContent, { projects: [{ id: "p" }], ...text });
  assert.deepEqual((await call("create_task", { title: "確認" }, backend)).structuredContent, { id: "saved", version: 0, ...text });
  assert.equal((await call("create_task", { title: "" }, backend)).isError, true);
  assert.equal(lookups, 2);
  const broken = {
    ...backend,
    hasPendingReplies: async () => { throw Error("private DB error"); },
  };
  const saved = await call("create_task", { title: "確認" }, broken);
  assert.equal(receipts, 2);
  assert.equal(saved.isError, undefined);
  assert.deepEqual(saved.structuredContent, { id: "saved", version: 0 });
  assert.doesNotMatch(JSON.stringify(saved), /private DB error/);
  assert.equal((await call("list_tasks", { awaiting_agent_only: "true" }, backend)).isError, true);
});

test("MCP proposes a follow-up without task creation or an approval operation", async () => {
  const valid = { task_id: "source", title: " next ", description: " body ", reason: " why " };
  let calls = 0;
  const backend = {
    ...tasks,
    write: async () => assert.fail("proposal must not write a task"),
    proposeFollowup: async (id: string, draft: { title: string; description: string; reason: string }) => {
      calls++;
      assert.equal(id, "source");
      assert.deepEqual(draft, { title: "next", description: "body", reason: "why" });
      return { id: "proposal", sourceId: id, status: "pending" };
    },
  };
  assert.deepEqual((await call("propose_followup_task", valid, backend)).structuredContent, {
    id: "proposal", sourceId: "source", status: "pending", ...emptyInbox,
  });
  for (const input of [{ ...valid, decision: "approve" }, { ...valid, reason: "" }, { ...valid, description: "" }])
    assert.equal((await call("propose_followup_task", input, backend)).isError, true);
  assert.equal((await call("approve_followup_task", { id: "proposal" }, backend)).isError, true);
  assert.equal(calls, 1);
});

test("連携：担当検索と次回予定の境界、計画・引き継ぎの入力を検査する", async () => {
  const base = { task_id: "source", version: 7 };
  const plan = {
    ...base,
    reason: "分担",
    steps: [
      { title: "A", description: "下書き" },
      { title: "B", description: "校正" },
    ],
  };
  assert.equal(
    (await call("list_tasks", { mine_only: true })).structuredContent.tasks[0].mine_only,
    "true",
  );
  assert.equal((await call("propose_task_plan", plan)).structuredContent.steps.length, 2);
  for (const steps of [[plan.steps[0]], Array(11).fill(plan.steps[0])])
    assert.equal((await call("propose_task_plan", { ...plan, steps })).isError, true);
  assert.equal(
    (await call("request_handoff", { ...base, reason: "詳細", target_id: "next" })).structuredContent
      .targetId,
    "next",
  );
  assert.equal(
    (await call("request_handoff", { ...base, reason: " ", target_id: "next" })).isError,
    true,
  );
  const progress = { ...base, status: "in_progress", message: "報告" };
  for (const next_update_minutes of [5, 60])
    assert.equal(
      (await call("report_progress", { ...progress, next_update_minutes })).structuredContent
        .nextUpdateMinutes,
      next_update_minutes,
    );
  for (const next_update_minutes of [4, 61, 5.5])
    assert.equal((await call("report_progress", { ...progress, next_update_minutes })).isError, true);
  assert.equal(
    (await call("report_progress", { ...progress, status: "waiting_for_input", next_update_minutes: 5 }))
      .isError,
    true,
  );
});

test("連携：画像の返却と成果物だけの大きなリクエストを検査する", async () => {
  const image = await call("get_attachment", { task_id: "task", attachment_id: "file" });
  assert.deepEqual(image.content[1], { type: "image", data: "AQ==", mimeType: "image/png" });
  const multiBackend = {
    ...tasks,
    attachment: async (_taskId: string, id: string) => {
      if (id === "html") return { media: "text/html", data: "<p>hello</p>" };
      if (id === "md") return { media: "text/markdown", data: "# Title\n- item" };
      if (id === "csv") return { media: "text/csv", data: "a,b\n1,2" };
      if (id === "txt") return { media: "text/plain", data: "plain memo" };
      if (id === "pdf") return { media: "application/pdf", data: "JVBERi0xLjQKJSVFT0Y=" };
      return { media: "image/png", data: "AQ==" };
    },
  };
  const htmlRes = await call("get_attachment", { task_id: "task", attachment_id: "html" }, multiBackend);
  assert.equal(htmlRes.structuredContent.media, "text/html");
  assert.equal(htmlRes.structuredContent.html, "<p>hello</p>");
  assert.equal(htmlRes.content.length, 1);
  for (const [id, media, expected] of [
    ["md", "text/markdown", "# Title\n- item"],
    ["csv", "text/csv", "a,b\n1,2"],
    ["txt", "text/plain", "plain memo"],
  ] as const) {
    const res = await call("get_attachment", { task_id: "task", attachment_id: id }, multiBackend);
    assert.equal(res.structuredContent.media, media);
    assert.equal(res.structuredContent.text, expected);
    assert.equal(res.content.length, 1);
  }
  const pdfRes = await call("get_attachment", { task_id: "task", attachment_id: "pdf" }, multiBackend);
  assert.equal(pdfRes.structuredContent.media, "application/pdf");
  assert.equal(pdfRes.structuredContent.encoding, "base64");
  assert.equal(pdfRes.structuredContent.data, "JVBERi0xLjQKJSVFT0Y=");
  assert.equal(pdfRes.content.length, 1);

  const base = { task_id: "task", version: 1, name: "report.html" };
  const html = "x".repeat(140000);
  const saved = await call("submit_artifact", { ...base, html });
  assert.equal(saved.structuredContent.data, Buffer.from(html).toString("base64"));

  const mdSaved = await call("submit_artifact", {
    task_id: "task",
    version: 1,
    name: "summary.md",
    text: "# まとめ\n- 項目1",
  });
  assert.equal(mdSaved.structuredContent.data, Buffer.from("# まとめ\n- 項目1", "utf8").toString("base64"));
  const csvSaved = await call("submit_artifact", {
    task_id: "task",
    version: 1,
    name: "metrics.csv",
    text: "col,val\nA,10\n",
  });
  assert.equal(csvSaved.structuredContent.data, Buffer.from("col,val\nA,10\n", "utf8").toString("base64"));
  const txtSaved = await call("submit_artifact", {
    task_id: "task",
    version: 1,
    name: "notes.txt",
    text: "確認メモ",
  });
  assert.equal(txtSaved.structuredContent.data, Buffer.from("確認メモ", "utf8").toString("base64"));
  const pdfBase64 = Buffer.from("%PDF-1.4\n" + "0".repeat(1_000_000) + "\n%%EOF\n").toString("base64");
  const pdfSaved = await call("submit_artifact", {
    task_id: "task",
    version: 1,
    name: "proposal.pdf",
    data_base64: pdfBase64,
  });
  assert.equal(pdfSaved.structuredContent.data, pdfBase64);

  assert.equal((await call("submit_artifact", { ...base, html, data_base64: "AQ==" })).isError, true);
  assert.equal((await call("submit_artifact", { ...base, html, text: "dup" })).isError, true);
  assert.equal((await call("submit_artifact", { ...base, html, name: "image.png" })).isError, true);
  assert.equal((await call("submit_artifact", { ...base, name: "report.html", text: "wrong" })).isError, true);
  assert.equal((await call("submit_artifact", { ...base, name: "changes.diff", text: "@@ -1 +1 @@" })).isError, true);
  assert.equal((await call("submit_artifact", { ...base, name: "changes.patch", text: "@@ -1 +1 @@" })).isError, true);
  assert.equal((await call("submit_artifact", base)).isError, true);
  assert.equal(
    (
      await post({
        method: "tools/call",
        params: { name: "submit_artifact", arguments: { ...base, data_base64: "A".repeat(7_600_000) } },
      })
    ).status,
    413,
  );
});

test("get_task accepts a single positive task number", async () => {
  assert.equal((await call("get_task", {task_number:103})).structuredContent.id, "#103");
  for (const args of [{}, {task_number:0}, {task_number:1.5}, {task_number:3,task_id:"id"}])
    assert.equal((await call("get_task", args)).isError,true);
});

test("ツール計測はHTTP成功時もisErrorを区別し、計測障害で結果を変えない",async ()=>{
  const rows:{name:string;failed:boolean}[]=[];
  const observed:TaskOperations={...tasks,observeTool:async (name,failed)=>{
    rows.push({name,failed});
    throw Error("unavailable");
  }};
  assert.ok(!(await call("list_projects",{},observed)).isError);
  assert.equal((await call("list_projects",{},{...observed,projects:async()=>{throw Error("private");}})).isError,true);
  assert.deepEqual(rows,[{name:"list_projects",failed:false},{name:"list_projects",failed:true}]);
});

test("指示の初回取得、版と対象を指定した更新、履歴、競合の再取得案内", async () => {
  const result = (await call("get_instructions", {})).structuredContent;
  assert.equal(result.version, 0);
  assert.equal(result.can_update, false);
  assert.match(result.common, /assigned_only=true/);
  const change = {project_id:"p", instructions:"作業内容", version:2};
  const batch = {version:3,project_id:"p",changes:[{hook:"on_claim",instructions:"開始"},{hook:"on_resume",instructions:""}]};
  assert.deepEqual((await call("update_instructions_batch",batch)).structuredContent,{...batch,...emptyInbox});
  assert.equal((await call("update_instructions_batch",{...batch,changes:[...batch.changes,...batch.changes]})).isError,true);
  assert.deepEqual((await call("update_instructions",change)).structuredContent, {...change,...emptyInbox});
  assert.deepEqual((await call("update_instructions",{version:1,instructions:""})).structuredContent,
    {version:1,instructions:"",...emptyInbox});
  assert.equal((await call("get_instructions",{project_id:"p"})).structuredContent.project_id,"p");
  assert.equal((await call("get_instructions",{hook:"on_pick"})).structuredContent.hook,"on_pick");
  assert.equal((await call("update_instructions",{hook:"on_resume",project_id:"p",version:2,instructions:"再開手順"})).structuredContent.hook,"on_resume");
  assert.equal((await call("list_instruction_history",{before_version:2,hook:"before_review"})).structuredContent.hook,"before_review");
  assert.equal((await call("list_instruction_history",{before_version:2})).structuredContent.before_version,2);
  assert.equal((await call("list_instruction_history",{before_version:0})).isError,true);
  assert.equal((await call("get_instructions",{board_id:"other"})).isError,true);
  assert.equal((await call("get_instructions",{hook:"on_pick",project_id:"p"})).isError,true);
  assert.equal((await call("get_instructions",{hook:"on_intake",project_id:"p"})).isError,true);
  assert.equal((await call("list_instruction_history",{hook:"on_pick",project_id:"p"})).isError,true);
  for (const args of [{instructions:"未指定"}, {version:2}, {...change,version:-1}, {...change, agent_id:"m"},
    {...change,version:1.5}, {...change,instructions:"x".repeat(1201)}, {version:1,instructions:"x".repeat(4001)},
    {hook:"invalid",version:0,instructions:"x"},
    {hook:"on_pick",project_id:"p",version:0,instructions:"全体のみ"},
    {hook:"on_intake",project_id:"p",version:0,instructions:"全体のみ"}]) {
    assert.equal((await call("update_instructions",args)).isError,true);
  }
  for (const code of [403,409,500]) {
    const failed = await call("update_instructions", change, {
      ...tasks, errorStatus: () => code, updateInstructions: async () => {throw Error("private");},
    });
    assert.equal(failed.isError,true);
    assert.match(failed.content[0].text,code===403 ? /許可/ : /get_instructions/);
    assert.doesNotMatch(failed.content[0].text, /private|claim_task/);
  }
});

test("指示Hookが各MCPツールの応答に自動同封され、取得失敗でも書き込みを失敗させない", async () => {
  const calls: { hook: string; projectId?: string | null; taskId?: string }[] = [];
  const hooked: TaskOperations = {
    ...tasks,
    appliedInstructions: async (hook, target) => {
      calls.push({ hook, ...target });
      return {
        hook,
        label: hook,
        version: 4,
        board: "board-" + hook,
        ...(target?.projectId ? { project: "project-" + target.projectId } : {}),
        note: "参考",
      };
    },
    record: async (id, action, body) => ({
      id,
      action,
      projectId: "p-1",
      ...body,
    }),
    get: async (id) => {
      if (id === "reply-task") return { latestKind: "reply", status: "waiting_for_input", isAssignee: true, projectId: "p-1" };
      if (id === "handoff-task") return { latestKind: "progress", status: "in_progress", isAssignee: true, controlKind: "handoff", projectId: "p-1" };
      if (id === "restart-task") return { latestKind: "progress", status: "in_progress", isAssignee: true, controlKind: "restart", projectId: "p-1" };
      if (id === "work-task") return { latestKind: "claim", status: "in_progress", isAssignee: true, paused: false, projectId: "p-1" };
      if (id === "paused-task") return { latestKind: "claim", status: "in_progress", isAssignee: true, paused: true, projectId: "p-1" };
      if (id === "other-task") return { latestKind: "claim", status: "in_progress", isAssignee: false, projectId: "p-1" };
      return { latestKind: null, status: "pending", isAssignee: false, projectId: "p-1" };
    },
  };

  assert.equal((await call("get_pending_actions", {}, hooked)).structuredContent.appliedInstructions?.hook, "on_pick");
  assert.equal((await call("list_tasks", { assigned_only: true }, hooked)).structuredContent.appliedInstructions?.hook, "on_pick");
  assert.equal((await call("list_tasks", { claimable_only: true }, hooked)).structuredContent.appliedInstructions?.hook, "on_pick");
  assert.equal((await call("list_tasks", { awaiting_agent_only: true }, hooked)).structuredContent.appliedInstructions?.hook, "on_pick");
  assert.equal((await call("list_tasks", { mine_only: true }, hooked)).structuredContent.appliedInstructions?.hook, "on_pick");
  assert.equal((await call("list_tasks", { q: "検索だけ" }, hooked)).structuredContent.appliedInstructions, undefined);
  assert.equal((await call("list_intake", {}, hooked)).structuredContent.appliedInstructions?.hook, "on_intake");

  const claimed = (await call("claim_task", { task_id: "t1" }, hooked)).structuredContent;
  assert.equal(claimed.appliedInstructions?.hook, "on_claim");
  assert.equal(claimed.appliedInstructions?.project, "project-p-1");

  assert.equal((await call("get_task", { task_id: "reply-task" }, hooked)).structuredContent.appliedInstructions?.hook, "on_resume");
  assert.equal((await call("get_task", { task_id: "handoff-task" }, hooked)).structuredContent.appliedInstructions?.hook, "on_resume");
  assert.equal((await call("get_task", { task_id: "restart-task" }, hooked)).structuredContent.appliedInstructions?.hook, "on_resume");
  assert.equal((await call("get_task", { task_id: "work-task" }, hooked)).structuredContent.appliedInstructions?.hook, "before_review");
  assert.equal((await call("get_task", { task_id: "paused-task" }, hooked)).structuredContent.appliedInstructions, undefined);
  assert.equal((await call("get_task", { task_id: "other-task" }, hooked)).structuredContent.appliedInstructions, undefined);
  assert.equal((await call("get_task", { task_id: "pending-task" }, hooked)).structuredContent.appliedInstructions, undefined);

  const resumed = (await call("report_progress", { task_id: "reply-task", version: 2, status: "in_progress", message: "再開" }, hooked)).structuredContent;
  assert.equal(resumed.appliedInstructions?.hook, "on_resume");
  const plainProgress = (await call("report_progress", { task_id: "work-task", version: 2, status: "in_progress", message: "途中" }, hooked)).structuredContent;
  assert.equal(plainProgress.appliedInstructions, undefined);

  const artifact = (await call("submit_artifact", { task_id: "t-art", version: 2, name: "check.html", html: "<p>ok</p>" }, hooked)).structuredContent;
  assert.equal(artifact.appliedInstructions?.hook, "before_review");
  assert.equal(calls.at(-1)?.taskId, "t-art");

  const done = (await call("complete_task", { task_id: "t1", version: 3, summary: "完了" }, hooked)).structuredContent;
  assert.equal(done.appliedInstructions?.hook, "on_complete");
  assert.equal(done.appliedInstructions?.project, "project-p-1");

  // Hook 取得失敗でも確定した書き込みは成功として返す
  const resilient = await call("claim_task", { task_id: "t1" }, {
    ...hooked,
    appliedInstructions: async () => { throw Error("hook storage down"); },
  });
  assert.equal(resilient.isError, undefined);
  assert.equal(resilient.structuredContent.id, "t1");
  assert.equal(resilient.structuredContent.appliedInstructions, undefined);
});

test("プラン上限超過（429）は権限エラーと区別して案内を返す", async () => {
  const failed = await call("create_schedule", {
    title: "朝の確認",
    brief: { goal: "確認", work: "巡回", done: "報告" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
  }, {
    ...tasks,
    errorStatus: () => 429,
    saveSchedule: async () => { throw Error("private limit detail"); },
  });
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /プランの上限/);
  assert.doesNotMatch(failed.content[0].text, /private|登録した AI のみ/);
});

test("引き受け: report_progress は getState があれば詳細取得せず再開判定し、enrichments を並列実行する", async () => {
  let recordedAction = "";
  let appliedPending = false;
  let inboxRanConcurrently = false;
  const fastOps: TaskOperations = {
    ...tasks,
    get: async () => {
      throw Error("report_progress should prefer getState over get");
    },
    getState: async () => ({ latestKind: "reply" }),
    record: async (id, action) => {
      recordedAction = action;
      return { id, status: "in_progress", version: 3, projectId: "p-1" };
    },
    appliedInstructions: async (hook, target) => {
      appliedPending = true;
      await new Promise((resolve) => setTimeout(resolve, 15));
      appliedPending = false;
      return { hook, label: "再開前", version: 1, project: target?.projectId ?? "", note: "参考ルール" };
    },
    inbox: async () => {
      inboxRanConcurrently = appliedPending;
      return { has_pending_replies: false, has_pending_actions: false };
    },
  };
  const result = await call(
    "report_progress",
    { task_id: "t-fast", version: 2, status: "in_progress", message: "再開します" },
    fastOps,
  );
  assert.equal(result.isError, undefined);
  assert.equal(recordedAction, "resume");
  assert.equal(inboxRanConcurrently, true);
  assert.equal(result.structuredContent.appliedInstructions?.hook, "on_resume");
  assert.equal(result.structuredContent.agent_inbox?.has_pending_replies, false);
});

test("プロトコル・入力検証: 空バッチ・重複IDバッチを400拒否し、JSON Schema・brief長・steps制御文字・artifact_urlを厳密に検証する", async () => {
  const sendRaw = (body: string) =>
    handleMcp(
      new Request("https://example.test/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body,
      }),
      tasks,
    );

  // 1. JSON-RPC 空バッチ [] は 400 + Cache-Control: private, no-store + error.code -32600
  const emptyBatch = await sendRaw("[]");
  assert.equal(emptyBatch.status, 400);
  assert.equal(emptyBatch.headers.get("cache-control"), "private, no-store");
  assert.equal((await emptyBatch.json()).error?.code, -32600);

  // 2. 重複リクエスト ID を含むバッチは 400 + private, no-store + -32600（型違いの 1 と "1" や通知は重複扱いしない）
  const dupBatch = await sendRaw(
    JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
    ]),
  );
  assert.equal(dupBatch.status, 400);
  assert.equal(dupBatch.headers.get("cache-control"), "private, no-store");
  assert.equal((await dupBatch.json()).error?.code, -32600);

  const distinctBatch = await sendRaw(
    JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: "1", method: "tools/list" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
    ]),
  );
  assert.equal(distinctBatch.status, 200);

  for (const invalidId of [{ toString: null, valueOf: null }, {}, [], null, true]) {
    let badIdBatch!: Response;
    await assert.doesNotReject(async () => {
      badIdBatch = await sendRaw(
        JSON.stringify([{ jsonrpc: "2.0", method: "ping", id: invalidId }]),
      );
    }, JSON.stringify(invalidId));
    assert.equal(badIdBatch.status, 400, JSON.stringify(invalidId));
    assert.equal(badIdBatch.headers.get("cache-control"), "private, no-store");
    assert.equal((await badIdBatch.json()).error?.code, -32600);
  }

  // 3. tools/list の公開 JSON Schema に NUL 文字の pattern を出さず、project color は大文字16進も受理する
  const listRes = await post({ method: "tools/list" });
  assert.equal(listRes.status, 200);
  const { result: listed } = await listRes.json();
  const createProject = listed.tools.find((t: { name: string }) => t.name === "create_project");
  assert.ok(createProject);
  const namePattern: string | undefined = createProject.inputSchema?.properties?.name?.pattern;
  assert.ok(!namePattern || !namePattern.includes("\0"));
  const colorPattern: string | undefined = createProject.inputSchema?.properties?.color?.pattern;
  assert.ok(colorPattern);
  assert.equal(new RegExp(colorPattern).test("#205BDA"), true);
  assert.equal(new RegExp(colorPattern).test("#205bda"), true);
  assert.equal(new RegExp(colorPattern).test("#205bdg"), false);

  // create_project は依然として NUL 文字を含む名前を拒否する
  const nulProj = await call("create_project", { name: "bad\0name", color: "#205BDA" });
  assert.equal(nulProj.isError, true);
  const okProj = await call("create_project", { name: "正常案件", color: "#205BDA" });
  assert.equal(okProj.isError, undefined);

  // 4. briefSchema はグラフェム数が上限内でも結合後コード単位が 10000 を超える入力を拒否する
  const hugeCluster = "a" + "\u0301".repeat(99);
  assert.equal(hugeCluster.length, 100);
  const overBrief = await call("create_schedule", {
    title: "長大ブリーフ",
    brief: {
      goal: hugeCluster.repeat(40), // 40 graphemes, 4000 code units
      work: hugeCluster.repeat(40), // 40 graphemes, 4000 code units
      done: hugeCluster.repeat(40), // 40 graphemes, 4000 code units -> total > 12000 > 10000
    },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
  });
  assert.equal(overBrief.isError, true);

  // 5. workflow.steps は NUL 文字を拒否する
  const nulStep = await call("create_schedule", {
    title: "NUL工程",
    brief: { goal: "目的", work: "作業", done: "完了" },
    workflow: { overlap: "parallel", depends_on: [], steps: ["工程\0不正"] },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
  });
  assert.equal(nulStep.isError, true);

  // 6. complete_task の artifact_url は空白・バックスラッシュ・制御文字・認証情報付きURLを拒否し、通常の https URL を受理する
  for (const badUrl of [
    " https://example.org/a",
    "https://example.org/a ",
    "https://example.org/a b",
    "https://example.org/a\\b",
    "https://example.org/a\nb",
    "https://example.org/a\tb",
    "https://user:pass@example.org/a",
  ]) {
    const res = await call("complete_task", {
      task_id: "t-1",
      version: 1,
      summary: "完了",
      artifact_url: badUrl,
    });
    assert.equal(res.isError, true, `expected rejection for ${JSON.stringify(badUrl)}`);
  }
  const okComplete = await call("complete_task", {
    task_id: "t-1",
    version: 1,
    summary: "完了",
    artifact_url: "https://example.org/ok",
  });
  assert.equal(okComplete.isError, undefined);
});

test("定期: workflow.depends_on 重複・step_agent_ids 件数不一致・毎時 step_starts の詳細エラーと MCP ヒントを返す", async () => {
  const { createScheduleSchema } = await import("../src/schedules.ts");
  const dupDepends = createScheduleSchema.safeParse({
    title: "重複先行",
    brief: { goal: "確認", work: "作業", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
    workflow: { overlap: "parallel", depends_on: ["t-1", "t-1"], steps: [] },
  });
  assert.equal(dupDepends.success, false);
  assert.ok(dupDepends.error.issues.some((i) => i.message.includes("先行タスクが重複")));

  const badAgents = createScheduleSchema.safeParse({
    title: "担当件数ズレ",
    brief: { goal: "確認", work: "作業", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
    workflow: { overlap: "parallel", depends_on: [], steps: ["A", "B"], step_agent_ids: [null] },
  });
  assert.equal(badAgents.success, false);
  assert.ok(badAgents.error.issues.some((i) => i.message.includes("担当AIの件数")));

  const badHourly = createScheduleSchema.safeParse({
    title: "毎時当日不可",
    brief: { goal: "確認", work: "作業", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 30 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["工程1"],
      step_starts: [{ day_offset: 0, hour: 10, minute: 0 }],
    },
  });
  assert.equal(badHourly.success, false);
  assert.ok(badHourly.error.issues.some((i) => i.message.includes("毎時予定の当日最終回以降")));

  const claim409 = await call("claim_task", { task_id: "t-future" }, {
    ...tasks,
    errorStatus: () => 409,
    record: async () => { throw Error("not ready yet"); },
  });
  assert.equal(claim409.isError, true);
  assert.match(claim409.content[0].text, /stepStartAt/);

  const sched400 = await call("create_schedule", {
    title: "朝の確認",
    brief: { goal: "確認", work: "巡回", done: "報告" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
  }, {
    ...tasks,
    errorStatus: () => 400,
    saveSchedule: async () => { throw Error("invalid step_starts"); },
  });
  assert.equal(sched400.isError, true);
  assert.match(sched400.content[0].text, /step_starts/);

  const initRes = await post({
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  const initJson = await initRes.json();
  assert.match(initJson.result.instructions, /workflow\.step_starts/);
  assert.match(initJson.result.instructions, /stepStartAt/);

  const toolsRes = await post({ method: "tools/list", params: {} });
  const toolsJson = await toolsRes.json();
  const listSchedTool = toolsJson.result.tools.find((t: { name: string }) => t.name === "list_schedules");
  const updateSchedTool = toolsJson.result.tools.find((t: { name: string }) => t.name === "update_schedule");
  assert.match(listSchedTool.description, /workflow（steps・step_agent_ids・step_starts）/);
  assert.match(updateSchedTool.description, /steps と step_agent_ids を変えずに step_starts のみ変更する場合は担当変更権限は不要です/);

  const sched403 = await call("update_schedule", {
    schedule_id: "s",
    version: 12,
    workflow: { overlap: "parallel", depends_on: [], steps: ["工程1"], step_starts: [{ day_offset: 1, hour: 9, minute: 0 }] },
  }, {
    ...tasks,
    errorStatus: () => 403,
    saveSchedule: async () => { throw Error("forbidden"); },
  });
  assert.equal(sched403.isError, true);
  assert.match(sched403.content[0].text, /step_starts のみ変更する場合は steps と step_agent_ids を変えずに指定してください/);
});

test("単発ワークフロー: create_task / update_task の workflow 検証・転送・null解除・案内とエラーヒント", async () => {
  const writes: Array<{ change: unknown; id?: string }> = [];
  const recorder = {
    ...tasks,
    write: async (change: unknown, id?: string) => {
      writes.push({ change, id });
      return { id: id ?? "task-wf", workflow: (change as { workflow?: unknown }).workflow ?? null };
    },
  };

  // Valid create_task with steps, step_agent_ids, and relative step_starts
  const created = await call(
    "create_task",
    {
      title: "リリース作業",
      description: "手順通りに実施",
      workflow: {
        steps: ["調査", "実装", "翌朝確認"],
        step_agent_ids: [null, "agent-b", null],
        step_starts: [null, { day_offset: 0, hour: 21, minute: 0 }, { day_offset: 1, hour: 9, minute: 0 }],
      },
    },
    recorder,
  );
  assert.equal(created.isError, undefined);
  assert.deepEqual(writes[0], {
    id: undefined,
    change: {
      title: "リリース作業",
      description: "手順通りに実施",
      projectId: null,
      workflow: {
        steps: ["調査", "実装", "翌朝確認"],
        step_agent_ids: [null, "agent-b", null],
        step_starts: [null, { day_offset: 0, hour: 21, minute: 0 }, { day_offset: 1, hour: 9, minute: 0 }],
      },
    },
  });

  // Valid update_task updating workflow and clearing via null
  const updated = await call(
    "update_task",
    {
      task_id: "task-wf",
      workflow: {
        steps: ["調査", "実装"],
        step_starts: [null, { day_offset: 2 }],
      },
    },
    recorder,
  );
  assert.equal(updated.isError, undefined);
  assert.deepEqual(writes[1], {
    id: "task-wf",
    change: {
      workflow: {
        steps: ["調査", "実装"],
        step_starts: [null, { day_offset: 2 }],
      },
    },
  });

  const cleared = await call("update_task", { task_id: "task-wf", workflow: null }, recorder);
  assert.equal(cleared.isError, undefined);
  assert.deepEqual(writes[2], { id: "task-wf", change: { workflow: null } });

  // Schema boundary rejections
  const emptySteps = await call("create_task", { title: "空工程", workflow: { steps: [] } }, recorder);
  assert.equal(emptySteps.isError, true);

  const mismatchedAgents = await call(
    "create_task",
    { title: "担当件数ズレ", workflow: { steps: ["A", "B"], step_agent_ids: [null] } },
    recorder,
  );
  assert.equal(mismatchedAgents.isError, true);

  const mismatchedStarts = await call(
    "create_task",
    { title: "時刻件数ズレ", workflow: { steps: ["A", "B"], step_starts: [null] } },
    recorder,
  );
  assert.equal(mismatchedStarts.isError, true);

  const reversedStarts = await call(
    "create_task",
    {
      title: "逆転時刻",
      workflow: {
        steps: ["A", "B"],
        step_starts: [{ day_offset: 1, hour: 10, minute: 0 }, { day_offset: 1, hour: 9, minute: 0 }],
      },
    },
    recorder,
  );
  assert.equal(reversedStarts.isError, true);

  const nullCharStep = await call(
    "create_task",
    { title: "不正文字", workflow: { steps: ["工程\0A"] } },
    recorder,
  );
  assert.equal(nullCharStep.isError, true);

  // 400 and 403 hints mention workflow.step_starts and step_agent_ids permission
  const err400 = await call(
    "create_task",
    { title: "不正", workflow: { steps: ["A"] } },
    { ...tasks, errorStatus: () => 400, write: async () => { throw Error("bad"); } },
  );
  assert.equal(err400.isError, true);
  assert.match(err400.content[0].text, /workflow\.step_starts/);

  const err403 = await call(
    "update_task",
    { task_id: "task-wf", workflow: { steps: ["A"], step_agent_ids: ["other"] } },
    { ...tasks, errorStatus: () => 403, write: async () => { throw Error("forbidden"); } },
  );
  assert.equal(err403.isError, true);
  assert.match(err403.content[0].text, /workflow\.step_agent_ids/);
  assert.match(err403.content[0].text, /子タスクの担当変更を許可/);

  // Instructions and tool descriptions document one-off workflows
  const initRes = await post({
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  const initJson = await initRes.json();
  assert.match(initJson.result.instructions, /単発タスクでも create_task \/ update_task の workflow/);

  const toolsRes = await post({ method: "tools/list", params: {} });
  const toolsJson = await toolsRes.json();
  const createTool = toolsJson.result.tools.find((t: { name: string }) => t.name === "create_task");
  const updateTool = toolsJson.result.tools.find((t: { name: string }) => t.name === "update_task");
  const getTool = toolsJson.result.tools.find((t: { name: string }) => t.name === "get_task");
  assert.match(createTool.description, /workflow（steps・step_agent_ids・step_starts）/);
  assert.match(updateTool.description, /workflow（子タスクの実行順、null で解除）/);
  assert.match(updateTool.description, /steps と step_agent_ids を変えずに step_starts のみ変更する場合は担当変更権限は不要です/);
  assert.match(getTool.description, /定期・単発のワークフロー親タスクには runWorkflow/);
});

test("単発タスク開始日時: create_task / update_task の start_at 検証・転送・null解除・案内とエラーヒント", async () => {
  const writes: Array<{ change: unknown; id?: string }> = [];
  const recorder = {
    ...tasks,
    write: async (change: unknown, id?: string) => {
      writes.push({ change, id });
      return { id: id ?? "task-start", startAt: (change as { startAt?: unknown }).startAt ?? null };
    },
  };

  // Date-only JST, JST datetime, and explicit offset ISO are accepted and forwarded
  for (const [idx, start_at] of [
    "2027-02-11",
    "2027-02-11T09:30",
    "2027-02-11T00:30:00Z",
    "2028-02-29T23:59:00+09:00",
  ].entries()) {
    const res = await call("create_task", { title: "開始予定 " + idx, start_at }, recorder);
    assert.equal(res.isError, undefined, start_at);
    assert.equal((writes[idx]?.change as { startAt?: string } | undefined)?.startAt, start_at);
  }

  // update_task supports changing and clearing start_at via null
  const upd = await call("update_task", { task_id: "task-start", start_at: "2027-02-12T08:00+09:00" }, recorder);
  assert.equal(upd.isError, undefined);
  assert.deepEqual(writes[4], { id: "task-start", change: { startAt: "2027-02-12T08:00+09:00" } });

  const clr = await call("update_task", { task_id: "task-start", start_at: null }, recorder);
  assert.equal(clr.isError, undefined);
  assert.deepEqual(writes[5], { id: "task-start", change: { startAt: null } });

  // Invalid start_at strings are rejected by schema
  for (const bad of [
    "",
    "2027-02-29",
    "2027-04-31T10:00",
    "2027-02-11T24:00",
    "2027-02-11T09:60",
    "2027-02-11T09:00+24:00",
    "1969-12-31",
    "1970-01-01",
    "not-a-date",
  ]) {
    const res = await call("create_task", { title: "不正", start_at: bad }, recorder);
    assert.equal(res.isError, true, `expected schema error for ${bad}`);
  }

  // Claim 409, 400 hint, instructions, and tool descriptions document start_at / startAt
  const claim409 = await call("claim_task", { task_id: "t-start" }, {
    ...tasks,
    errorStatus: () => 409,
    record: async () => { throw Error("not ready"); },
  });
  assert.equal(claim409.isError, true);
  assert.match(claim409.content[0].text, /scheduledAt \/ stepStartAt \/ startAt/);

  const err400 = await call("create_task", { title: "期限不整合", start_at: "2027-02-15", due_on: "2027-02-14" }, {
    ...tasks,
    errorStatus: () => 400,
    write: async () => { throw Error("bad"); },
  });
  assert.equal(err400.isError, true);
  assert.match(err400.content[0].text, /開始日時と期限日（開始日時は期限日以前）/);

  const initRes = await post({
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  const initJson = await initRes.json();
  assert.match(initJson.result.instructions, /create_task \/ update_task で start_at/);

  const toolsRes = await post({ method: "tools/list", params: {} });
  const toolsJson = await toolsRes.json();
  const createTool = toolsJson.result.tools.find((t: { name: string }) => t.name === "create_task");
  const updateTool = toolsJson.result.tools.find((t: { name: string }) => t.name === "update_task");
  const getTool = toolsJson.result.tools.find((t: { name: string }) => t.name === "get_task");
  assert.match(createTool.description, /start_at/);
  assert.match(updateTool.description, /開始日時（start_at、null で解除）/);
  assert.match(getTool.description, /単発タスクに startAt がある場合も/);
});

test("MCP Prompts・Resources: 一覧・取得・引数検証・タスク番号解決・エラー秘匿を検証する", async () => {
  // 1. initialize exposes prompts & resources capabilities and documents them
  const initRes = await post({
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  const initJson = await initRes.json();
  assert.ok(initJson.result.capabilities.prompts);
  assert.ok(initJson.result.capabilities.resources);
  assert.match(initJson.result.instructions, /MCP Prompts（taka_patrol/);
  assert.match(initJson.result.instructions, /MCP Resources（taka:\/\/instructions\/active/);

  // 2. prompts/list returns all 4 standardized prompts
  const promptListRes = await post({ method: "prompts/list", params: {} });
  assert.equal(promptListRes.status, 200);
  const promptListJson = await promptListRes.json();
  const promptNames = promptListJson.result.prompts.map((p: { name: string }) => p.name);
  assert.deepEqual(promptNames, [
    "taka_patrol",
    "taka_morning_brief",
    "taka_triage_intake",
    "taka_review_ready",
  ]);

  // 3. prompts/get with default & explicit valid args
  const patrolAll = await (await post({ method: "prompts/get", params: { name: "taka_patrol", arguments: {} } })).json();
  assert.equal(patrolAll.result.messages[0].role, "user");
  assert.match(patrolAll.result.messages[0].content.text, /get_pending_actions/);
  assert.match(patrolAll.result.messages[0].content.text, /assigned_only=true/);

  const patrolReplies = await (await post({
    method: "prompts/get",
    params: { name: "taka_patrol", arguments: { focus: "replies" } },
  })).json();
  assert.match(patrolReplies.result.messages[0].content.text, /pending_reply/);
  assert.match(patrolReplies.result.messages[0].content.text, /handoff \/ restarted/);

  const patrolAssigned = await (await post({
    method: "prompts/get",
    params: { name: "taka_patrol", arguments: { focus: "assigned" } },
  })).json();
  assert.match(patrolAssigned.result.messages[0].content.text, /着手可能タスク（scheduled_overdue \/ assigned_overdue \/ assigned_ready）を優先/);

  const briefProject = await (await post({
    method: "prompts/get",
    params: { name: "taka_morning_brief", arguments: { project_id: "proj-1" } },
  })).json();
  assert.match(briefProject.result.messages[0].content.text, /project_id="proj-1"/);
  assert.match(briefProject.result.messages[0].content.text, /書き込みツールは呼び出さない/);

  const triageLimit = await (await post({
    method: "prompts/get",
    params: { name: "taka_triage_intake", arguments: { limit: "5" } },
  })).json();
  assert.match(triageLimit.result.messages[0].content.text, /先頭 5 件/);
  assert.match(triageLimit.result.messages[0].content.text, /route_intake/);

  const reviewReady = await (await post({
    method: "prompts/get",
    params: { name: "taka_review_ready", arguments: { task_id: "#42" } },
  })).json();
  assert.match(reviewReady.result.messages[0].content.text, /task_id="#42"/);
  assert.match(reviewReady.result.messages[0].content.text, /question_type="review"/);

  // 4. prompts/get rejects invalid arguments
  for (const invalid of [
    { name: "taka_patrol", arguments: { focus: "invalid" } },
    { name: "taka_triage_intake", arguments: { limit: "0" } },
    { name: "taka_triage_intake", arguments: { limit: "21" } },
    { name: "taka_review_ready", arguments: {} },
    { name: "taka_review_ready", arguments: { task_id: "bad id with spaces" } },
    { name: "taka_morning_brief", arguments: { project_id: "bad\0id" } },
  ]) {
    const errRes = await (await post({ method: "prompts/get", params: invalid })).json();
    assert.ok(errRes.error, `expected error for prompt ${invalid.name}`);
  }

  // 5. resources/list & resources/templates/list
  const resList = await (await post({ method: "resources/list", params: {} })).json();
  assert.deepEqual(
    resList.result.resources.map((r: { uri: string }) => r.uri),
    [
      "taka://instructions/active",
      "taka://pending-actions",
      "taka://projects",
      "taka://schedules/active",
    ],
  );
  const tplList = await (await post({ method: "resources/templates/list", params: {} })).json();
  assert.deepEqual(
    tplList.result.resourceTemplates.map((r: { uriTemplate: string }) => r.uriTemplate),
    ["taka://tasks/{task_id}"],
  );

  // 6. resources/read for all static resources & task template (ID + numeric + scheduled + hook)
  const calls: string[] = [];
  const richBackend: TaskOperations = {
    ...tasks,
    getInstructions: async (scope) => {
      calls.push("instructions:" + JSON.stringify(scope));
      return { version: 3, instructions: "ルール本文", can_update: false };
    },
    pendingActions: async (page) => {
      calls.push(`pending:${page.limit}:${page.offset}`);
      return {
        actions: [{ id: "t1", reason: "pending_reply", scheduleId: null }],
        nextOffset: null,
        agent_inbox: { has_pending_replies: true, has_pending_actions: true },
      };
    },
    projects: async () => [{ id: "p1", name: "開発", shared: true, role: "viewer" }],
    schedules: async (enabled) => {
      calls.push("schedules:" + String(enabled));
      return [{ id: "s1", enabled: true }];
    },
    get: async (lookup) => {
      calls.push("get:" + lookup);
      if (lookup === "missing") throw Object.assign(new Error("SECRET_SQL_404"), { status: 404 });
      if (lookup === "boom") throw new Error("SECRET_INTERNAL_STACK");
      return {
        id: lookup === "#42" ? "task-42" : lookup,
        taskOrigin: lookup === "sched-1" ? "scheduled_occurrence" : "one_off",
        status: "waiting_for_input",
        latestKind: "reply",
        isAssignee: true,
        paused: false,
        projectId: "p1",
      };
    },
    appliedInstructions: async (hook, target) => ({
      hook,
      label: "再開するとき",
      version: 3,
      board: "全体ルール",
      ...(target?.projectId ? { project: "プロジェクトルール", project_id: target.projectId } : {}),
      note: "作業の参考にしてください。",
    }),
    errorStatus: (err) => (err as { status?: number })?.status ?? 500,
  };

  const instRes = await (await post({ method: "resources/read", params: { uri: "taka://instructions/active" } }, richBackend)).json();
  const instBody = JSON.parse(instRes.result.contents[0].text);
  assert.equal(instRes.result.contents[0].mimeType, "application/json");
  assert.equal(instBody.version, 3);
  assert.match(instBody.common, /get_pending_actions/);

  const pendRes = await (await post({ method: "resources/read", params: { uri: "taka://pending-actions" } }, richBackend)).json();
  const pendBody = JSON.parse(pendRes.result.contents[0].text);
  assert.equal(pendBody.actions.length, 1);
  assert.equal(pendBody.actions[0].id, "t1");
  assert.ok(calls.includes("pending:20:0"));

  const projRes = await (await post({ method: "resources/read", params: { uri: "taka://projects" } }, richBackend)).json();
  assert.deepEqual(JSON.parse(projRes.result.contents[0].text), {
    projects: [{ id: "p1", name: "開発", shared: true, role: "viewer" }],
  });

  const schedRes = await (await post({ method: "resources/read", params: { uri: "taka://schedules/active" } }, richBackend)).json();
  assert.deepEqual(JSON.parse(schedRes.result.contents[0].text), {
    schedules: [{ id: "s1", enabled: true }],
  });
  assert.ok(calls.includes("schedules:true"));

  // Task template by positive number normalizes to "#42" and attaches appliedInstructions
  const taskNumRes = await (await post({ method: "resources/read", params: { uri: "taka://tasks/42" } }, richBackend)).json();
  const taskNumBody = JSON.parse(taskNumRes.result.contents[0].text);
  assert.equal(taskNumBody.id, "task-42");
  assert.equal(taskNumBody.appliedInstructions?.hook, "on_resume");
  assert.equal(taskNumBody.appliedInstructions?.project_id, "p1");
  assert.ok(calls.includes("get:#42"));

  // Task template for scheduled occurrence includes scheduledRunGuidance
  const taskSchedRes = await (await post({ method: "resources/read", params: { uri: "taka://tasks/sched-1" } }, richBackend)).json();
  const taskSchedBody = JSON.parse(taskSchedRes.result.contents[0].text);
  assert.match(taskSchedBody.scheduledRunGuidance, /今回の実行回だけを処理/);

  // 7. Invalid task_id and backend errors never leak secrets
  const badIdRes = await (await post({ method: "resources/read", params: { uri: "taka://tasks/invalid%20id" } }, richBackend)).json();
  assert.ok(badIdRes.error);
  assert.match(badIdRes.error.message, /task_id の形式を確認/);

  const notFoundRes = await (await post({ method: "resources/read", params: { uri: "taka://tasks/missing" } }, richBackend)).json();
  assert.ok(notFoundRes.error);
  assert.match(notFoundRes.error.message, /対象がありません/);
  assert.doesNotMatch(notFoundRes.error.message, /SECRET_SQL_404/);

  const err500Res = await (await post({ method: "resources/read", params: { uri: "taka://tasks/boom" } }, richBackend)).json();
  assert.ok(err500Res.error);
  assert.match(err500Res.error.message, /リソースを取得できませんでした/);
  assert.doesNotMatch(err500Res.error.message, /SECRET_INTERNAL_STACK/);
});

test("並列ワークフロー（stages）の単発・定期スキーマ検証と境界値", async () => {
  const writes: unknown[] = [];
  const schedules: unknown[] = [];
  const recorder: TaskOperations = {
    ...tasks,
    write: async (change, id) => {
      writes.push({ change, id });
      return { id: id ?? "t-par", change };
    },
    saveSchedule: async (change) => {
      schedules.push(change);
      return { id: "s-par", change };
    },
  };

  // Valid Fan-out -> Fan-in task workflow with parallel lanes having independent start times
  const okTask = await call(
    "create_task",
    {
      title: "並列リリース準備",
      description: "複数担当で調査し合流する",
      workflow: {
        stages: [
          {
            lanes: [
              { title: "フロント検証", agent_id: "agent-a", start: { day_offset: 0, hour: 11, minute: 0 } },
              { title: "API検証", agent_id: "agent-b", start: { day_offset: 0, hour: 9, minute: 0 } },
            ],
            merge: "all",
          },
          {
            lanes: [{ title: "統合リリース判定", start: { day_offset: 0, hour: 12, minute: 0 } }],
          },
        ],
      },
    },
    recorder,
  );
  assert.equal(okTask.isError, undefined);
  assert.equal(writes.length, 1);

  // Valid parallel schedule workflow
  const okSched = await call(
    "create_schedule",
    {
      title: "週次並列分析",
      brief: { goal: "分析完了", work: "集計と確認", done: "レポート提出" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: {
        overlap: "parallel",
        depends_on: [],
        stages: [
          {
            lanes: [
              { title: "売上集計", start: { day_offset: 0, hour: 9, minute: 30 } },
              { title: "CS集計", start: { day_offset: 0, hour: 9, minute: 0 } },
            ],
          },
          {
            lanes: [{ title: "統合レポート", start: { day_offset: 0, hour: 10, minute: 0 } }],
          },
        ],
      },
    },
    recorder,
  );
  assert.equal(okSched.isError, undefined);
  assert.equal(schedules.length, 1);

  // Reject both non-empty steps and stages
  const bothRes = await call(
    "create_task",
    {
      title: "併用エラー",
      workflow: {
        steps: ["A"],
        stages: [{ lanes: [{ title: "B" }] }],
      },
    },
    recorder,
  );
  assert.equal(bothRes.isError, true);

  // Reject step_agent_ids / step_starts combined with stages
  for (const badField of [
    { step_agent_ids: [null] },
    { step_starts: [null] },
  ]) {
    const res = await call(
      "create_task",
      {
        title: "混在エラー",
        workflow: {
          stages: [{ lanes: [{ title: "A" }] }],
          ...badField,
        },
      },
      recorder,
    );
    assert.equal(res.isError, true);
  }

  // Reject > 20 total lanes across stages
  const over20 = await call(
    "create_task",
    {
      title: "21件上限超過",
      workflow: {
        stages: [
          { lanes: Array.from({ length: 11 }, (_, i) => ({ title: `前半${i + 1}` })) },
          { lanes: Array.from({ length: 10 }, (_, i) => ({ title: `後半${i + 1}` })) },
        ],
      },
    },
    recorder,
  );
  assert.equal(over20.isError, true);

  // Reject stage 2 start earlier than max start in stage 1
  const badStageOrder = await call(
    "create_task",
    {
      title: "ステージ逆転",
      workflow: {
        stages: [
          {
            lanes: [
              { title: "早い", start: { day_offset: 0, hour: 9, minute: 0 } },
              { title: "遅い", start: { day_offset: 0, hour: 14, minute: 0 } },
            ],
          },
          {
            lanes: [{ title: "合流", start: { day_offset: 0, hour: 12, minute: 0 } }],
          },
        ],
      },
    },
    recorder,
  );
  assert.equal(badStageOrder.isError, true);

  // Reject scheduled stage start earlier than parent schedule time
  const beforeParent = await call(
    "create_schedule",
    {
      title: "親より早い並列",
      brief: { goal: "g", work: "w", done: "d" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 10, minute: 0 },
      workflow: {
        overlap: "parallel",
        depends_on: [],
        stages: [
          { lanes: [{ title: "早すぎ", start: { day_offset: 0, hour: 9, minute: 30 } }] },
        ],
      },
    },
    recorder,
  );
  assert.equal(beforeParent.isError, true);
});

test("定期実行回の一括中止は回の ID と両方の版を渡し、引き受け・予定変更に切り替えない", async () => {
  const args = { task_id: "run", version: 2, assignment_version: 3 };
  const name = "cancel_scheduled_run";
  assert.deepEqual((await call(name, args)).structuredContent, {
    id: "run", version: 2, assignmentVersion: 3, status: "cancelled", ...emptyInbox,
  });
  for (const invalid of [
    { ...args, task_id: " " }, { ...args, schedule_id: "plan" },
    { ...args, version: undefined }, { ...args, assignment_version: undefined },
    { ...args, assignment_version: -1 }, { ...args, assigned_only: false },
  ]) {
    assert.equal((await call(name, invalid)).isError, true);
  }
  for (const status of [403, 409]) {
    const denied = await call(name, args, {
      ...tasks,
      cancelScheduledRun: async () => { throw Error("private"); },
      errorStatus: () => status,
    });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /get_task.*assignmentVersion.*引き受けや予定の停止は行わない/);
    assert.doesNotMatch(denied.content[0].text, /private/);
  }
});
