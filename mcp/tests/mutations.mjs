// Run each mutation against the real tool schemas, without editing the checkout.
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cases = [
  ["定期実行回の一括中止", "tasks.cancelScheduledRun(task_id, version, assignment_version)", "tasks.cancelScheduledRun(task_id, version, 0)"],
  ["プラン上限", '429: "現在のプランの上限に達しています。ボード所有者が不要な項目を整理するか、プラン画面からプランを変更する必要があります。",', ''],
  ["指示", 'version: z.int().nonnegative()', 'version: z.int()', "instructions.ts"],
  ["指示", 'instructions.length <= projectInstructionLimit', 'instructions.length <= projectInstructionLimit + 1', "instructions.ts"],
  ["指示", 'before_version: z.int().positive()', 'before_version: z.int()', "instructions.ts"],
  ["指示", '!v.project_id || isProjectSupportedHook(v.hook ?? defaultInstructionHook)', 'true', "instructions.ts"],
  ["指示", "tasks.updateInstructionsBatch(args)", "tasks.updateInstructionsBatch({...args, version:0})"],
  ["指示", 'tasks.updateInstructions(args)', 'tasks.updateInstructions({...args, version:0})'],
  ["指示", 'tasks.getInstructions(args)', 'tasks.getInstructions({})'],
  ["指示", 'item.isAssignee !== true || item.paused === true', 'item.isAssignee !== true'],
  ["指示", 'item.status === "waiting_for_input" && item.latestKind === "reply"', 'false'],
  ["指示", 'item.controlKind === "handoff" || item.controlKind === "restart" ? "on_resume" : "before_review"', '"before_review"'],
  ["指示", 'item.controlKind === "handoff" || item.controlKind === "restart"', 'item.controlKind === "handoff"'],
  ["指示", 'assigned_only || claimable_only || awaiting_agent_only || mine_only ? () => ({ hook: "on_pick" }) : undefined', 'undefined'],
  ["指示", 'assigned_only || claimable_only || awaiting_agent_only || mine_only', 'assigned_only || claimable_only || awaiting_agent_only'],
  ["指示", '() => ({ hook: "on_intake" })', 'undefined'],
  ["指示", '(data) => ({ hook: "on_claim", projectId: taskProjectId(data) })', 'undefined'],
  ["指示", '() => ({ hook: "before_review", taskId: task_id })', 'undefined'],
  ["指示", '(data) => resumed ? { hook: "on_resume", projectId: taskProjectId(data) } : undefined', 'undefined'],
  ["指示", '(data) => ({ hook: "on_complete", projectId: taskProjectId(data) })', 'undefined'],
  ["MCP 入力上限", "maxToolInputElements: 256,", ""],
  ["対応待ち", 'kind !== "actions"', 'true'],
  ["対応待ち", 'limit = 20, offset = 0', 'limit = 1, offset = 0'],
  ["対応待ち", 'limit: z.number().int().min(1).max(50)', 'limit: z.number().int().min(1).max(51)'],
  ["ツール計測","failed=result.isError===true","failed=false"],
  ["連携", ".min(2).max(10)", ".min(1).max(10)"],
  ["連携", ".min(2).max(10)", ".min(2).max(11)"],
  ["連携", "targetId: target_id", "targetId: task_id"],
  ["連携", "nextUpdateMinutes: next_update_minutes", "nextUpdateMinutes: 0"],
  ["連携", ".min(5).max(60)", ".min(4).max(60)"],
  ["連携", "if (provided !== 1) return false;", "if (provided === 0) return false;"],
  ["連携", "if (x.html !== undefined) return /\\.html?$/i.test(x.name);", "if (x.html !== undefined) return true;"],
  ["連携", "if (x.text !== undefined) return /\\.(?:md|markdown|csv|txt)$/i.test(x.name);", "if (x.text !== undefined) return true;"],
  ["連携", "return { media, text: data };", "return { media, html: data };"],
  ["連携", "if (media === \"application/pdf\") {", "if (false) {"],
  ["連携", "if (image) result.content.push(image);", ""],
  ["連携", "length > MAX_ARTIFACT_RPC_BYTES", "length > MAX_RPC_BYTES"],
  ["計画", "change.parentId = values.parent_id", "change.parentId=null"],
  [
    "計画",
    "change.dependencyIds = values.dependency_ids",
    "change.dependencyIds=[]",
  ],
  ["計画", "change.dueOn = values.due_on", "change.dueOn=null"],
  ["単発タスク開始日時", "change.startAt = values.start_at", "change.startAt=null"],
  ["単発タスク開始日時", "isValidTaskStartAt,\n      \"開始日時は日本時間の日付", "() => true,\n      \"開始日時は日本時間の日付"],
  ["単発タスク開始日時", "return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;", "return true;", "task-values.ts"],
  ["単発タスク開始日時", "hour > 23 ||", "hour > 24 ||", "task-values.ts"],
  ["単発タスク開始日時", "minute > 59 ||", "minute > 60 ||", "task-values.ts"],
  ["単発タスク開始日時", "if (offH > 23 || offM > 59) return null;", "if (offH > 24 || offM > 59) return null;", "task-values.ts"],
  ["単発タスク開始日時", "return Number.isSafeInteger(utcMs) && utcMs >= 0 ? utcMs : null;", "return Number.isSafeInteger(utcMs) ? utcMs : null;", "task-values.ts"],
  ["単発タスク開始日時", "（scheduledAt / stepStartAt / startAt）", "（scheduledAt / stepStartAt）"],
  ["MCP Prompts・Resources", "const normalized = /^[1-9]\\d{0,9}$/.test(raw) ? \"#\" + raw : raw;", "const normalized = raw;"],
  ["MCP Prompts・Resources", "if (!normalized.startsWith(\"#\") && !promptId.safeParse(normalized).success)", "if (false)"],
  ["MCP Prompts・Resources", "tasks.schedules(true)", "tasks.schedules(false)"],
  ["MCP Prompts・Resources", "tasks.pendingActions({ limit: 20, offset: 0 })", "tasks.pendingActions({ limit: 1, offset: 0 })"],
  ["MCP Prompts・Resources", "const detail = withScheduledRunGuidance(await tasks.get(normalized));", "const detail = await tasks.get(normalized);"],
  ["MCP Prompts・Resources", "return applied ? { ...detail, appliedInstructions: applied } : detail;", "return detail;"],
  ["MCP Prompts・Resources", "regex(/^(?:[1-9]|1\\d|20)$/", "regex(/^(?:[0-9]|1\\d|20)$/"],
  ["MCP Prompts・Resources", "focus === \"replies\"", "false", "capabilities.ts"],
  ["MCP Prompts・Resources", "focus === \"assigned\"", "false", "capabilities.ts"],
  ["MCP Prompts・Resources", "args.project_id\n        ? `対象プロジェクトは project_id=\"${args.project_id}\" に絞り込んでください。`", "false ? ''", "capabilities.ts"],
  ["計画", "change.priority = values.priority", 'change.priority="low"'],
  ["定期", ".max(59)", ".max(60)", "schedules.ts"],
  ["定期", ".max(23)", ".max(24)", "schedules.ts"],
  ["定期", ".max(7)", ".max(8)", "schedules.ts"],
  ["定期", "  .array(isoWeekday)\n  .min(1)", "  .array(isoWeekday)\n  .min(0)", "schedules.ts"],
  ["定期", "new Set(days).size === days.length", "true", "schedules.ts"],
  ["定期", "z.strictObject", "z.object", "schedules.ts"],
  ["定期", "length > 2", "length >= 2", "schedules.ts"],
  ["定期", "w.step_agent_ids.length !== stepsLen", "false", "schedules.ts"],
  ["定期", "子タスクの担当AIの件数が工程数と一致していません。", "invalid", "schedules.ts"],
  ["定期", "new Set(ids).size === ids.length", "true", "schedules.ts"],
  ["定期", "w.step_starts.length !== stepsLen", "false", "schedules.ts"],
  ["定期", "子タスクの開始タイミングの件数が工程数と一致していません。", "invalid", "schedules.ts"],
  ["定期", "(s.hour === undefined) === (s.minute === undefined)", "true", "schedules.ts"],
  ["定期", "export const MAX_STEP_DAY_OFFSET = 30;", "export const MAX_STEP_DAY_OFFSET = 31;", "schedule-values.ts"],
  ["定期", "if (minParent !== null && cur < minParent)", "if (false && minParent !== null && cur < minParent)", "schedule-values.ts"],
  ["定期", "if (prevIndex !== null && cur < prevMinutes)", "if (false && prevIndex !== null && cur < prevMinutes)", "schedule-values.ts"],
  ["定期", "timing.frequency === \"hourly\"\n    ? 23 * 60 + timing.minute", "timing.frequency === \"hourly\"\n    ? timing.minute", "schedule-values.ts"],
  ["定期", "（scheduledAt / stepStartAt / startAt）", "（scheduledAt）"],
  ["定期", "step_starts：親の予定時刻以降かつ前工程以降", "時刻のみ"],
  ["定期", "workflow.step_starts に steps と同じ長さの配列", "workflow のみ"],
  ["定期", "定期予定と次回の予定日時、workflow（steps・step_agent_ids・step_starts）を取得します。", "定期予定と次回の予定日時、詳細情報を取得します。"],
  ["定期", "（steps と step_agent_ids を変えずに step_starts のみ変更する場合は担当変更権限は不要です。別AIへの割り当て", "（更新には権限が必要です。別AIへの割り当て"],
  ["定期", "step_starts のみ変更する場合は steps と step_agent_ids を変えずに指定してください", "workflow を省略してください"],
  ["定期", "tasks.scheduleStepCandidates?.()", "undefined"],
  ["定期", "status === 403", "false"],
  ["MCP", "private, no-store", "public"],
  ["MCP", "readOnlyHint: false", "readOnlyHint: true"],
  ["MCP", "destructiveHint: true", "destructiveHint: false"],
  ["MCP", "128 * 1024", "512 * 1024"],
  ["担当", "          agentId: agent_id,", "          agentId: project_id,"],
  ["担当", "          projectId: project_id,", "          projectId: agent_id,"],
  ["担当", "          claimable_only,", "          claimable_only: false,"],
  ["巡回", "          assigned_only,", "          assigned_only: false,"],
  ["巡回", "assignedOnly: assigned_only ?? true,", "assignedOnly: assigned_only ?? false,"],
  ["巡回", 'if (kind === "claim" && status === 409)', "if (false)"],
  ["巡回", "items.length > 0 && { boardGuidance }", "false"],
  ["登録", "max(160)", "max(159)", "fields.ts"],
  ["登録", "if (project_id !== undefined)", "if (project_id)"],
  ["登録", "if (description !== undefined)", "if (description)"],
  ["担当", "z.strictObject", "z.object"],
  ["引き受け", "version: 0,", "version: 1,"],
  [
    "引き受け",
    '  status === "waiting_for_input"\n            ? "questions"',
    '  status !== "waiting_for_input"\n            ? "questions"',
  ],
  [
    "返信候補",
    'status === "waiting_for_input" && (review_required !== undefined || question_type === "review")',
    'status !== "waiting_for_input" && (review_required !== undefined || question_type === "review")',
  ],
  ["返信候補", "questionType: question_type", 'questionType: "text"'],
  ["返信候補", "validQuestion(x.question_type,", "validQuestion(undefined,"],
  ["返信候補", "resolveReviewRequired(question_type, review_required)", "review_required"],
  ["返信候補", 'return reviewRequired ?? type === "review";', "return reviewRequired ?? false;", "reply-options.ts"],
  ["返信候補", 'return Boolean(reviewRequired || type === "review");', "return Boolean(reviewRequired);", "reply-options.ts"],
  ["返信候補", 'return Boolean(reviewRequired || type === "review");', 'return type === "review";', "reply-options.ts"],
  ["返信候補", "if (report.links !== undefined) return report;", "if (report.links?.length) return report;", "authoring.ts"],
  ["返信候補", "const previousLinks = linksSchema.safeParse(previous?.links);\n  if (!previousLinks.success || !previousLinks.data.length) return report;\n  return { ...report, links: previousLinks.data };", "if (!previous?.links?.length) return report;\n  return { ...report, links: previous.links };", "authoring.ts"],
  ["返信候補", "if (!previousLinks.success || !previousLinks.data.length) return report;", "if (!previousLinks.success) return report;", "authoring.ts"],
  ["返信候補", "x.question_type === undefined ||", "true ||"],
  ["返信候補", "replyOptions: reply_options", "replyOptions: []"],
  ["返信候補", "!input.reply_options ||", "true ||"],
  ["引き受け", 'latestKind === "reply"', 'latestKind !== "reply"'],
  ["引き受け", "tasks.getState ? tasks.getState(task_id) : tasks.get(task_id)", "tasks.get(task_id)"],
  ["引き受け", "message: summary", "message: task_id"],
  ["引き受け", "/^https$/", "/^https?$/"],
  ["引き受け", ".nonnegative()", ".optional()"],
  ["競合", "isError: true", "isError: false"],
  ["競合", "hints[status]", "String(error)"],
  ["stdio", 'url.protocol !== "https:"', "false", "stdio.ts"],
  ["stdio", "url.username ||", "", "stdio.ts"],
  ["stdio", "url.search ||", "", "stdio.ts"],
  ["stdio", "!/^taka_[A-Za-z0-9_-]{43}$/.test(token)", "false", "stdio.ts"],
  ["MCP", "役割が viewer のプロジェクトは閲覧専用", ""],
  ["MCP", "update_instructions / update_instructions_batch）には admin 役割と管理権限（manageInstructions）", ""],
  ["MCP", "所有者のボード全体ルールは参照できません", ""],
  ["MCP", "共有役割（shared / role）", ""],
  ["MCP", "参加中の共有プロジェクトも参照可、所有者の全体ルールは非公開", ""],
  ["プロトコル・入力検証", "if (parsed.length === 0) return invalidRequest();", "if (false) return invalidRequest();"],
  ["プロトコル・入力検証", "if (ids.has(key)) return invalidRequest();", "if (false) return invalidRequest();"],
  ["プロトコル・入力検証", 'if (typeof item.id !== "string" && typeof item.id !== "number")\n          return invalidRequest();', ""],
  ["プロトコル・入力検証", "const key = `${typeof item.id}:${String(item.id)}`;", "const key = String(item.id);"],
  ["プロトコル・入力検証", '.refine((v) => !v.includes("\\0"), "プロジェクト名に無効な文字が含まれています。")', ""],
  ["プロトコル・入力検証", "/^#[0-9a-fA-F]{6}$/", "/^#[0-9a-f]{6}$/"],
  ["プロトコル・入力検証", "briefText(value).length <= 10000", "true", "authoring.ts"],
  ["プロトコル・入力検証", '.refine((s) => !s.includes("\\0"), "工程名に無効な文字が含まれています。")', "", "schedules.ts"],
  ["プロトコル・入力検証", "!hasUnsafeUrlChar(v)", "true"],
  ["プロトコル・入力検証", "!u.username &&\n                !u.password &&", ""],
  ["単発ワークフロー", "if (requireAtLeastOne && !hasSteps)", "if (false && requireAtLeastOne && !hasSteps)", "schedules.ts"],
  ["単発ワークフロー", "const err = validateStepStarts(w.step_starts);\n  if (err) ctx.addIssue({ code: \"custom\", path: [\"step_starts\"], message: err });", "void w;", "schedules.ts"],
  ["単発ワークフロー", "...(workflow !== undefined ? { workflow } : {}),", ""],
  ["単発ワークフロー", "if (workflow !== undefined) change.workflow = workflow;", ""],
  ["単発ワークフロー", "workflow.step_starts（前工程以降）", "入力"],
  ["単発ワークフロー", "workflow.step_agent_ids で他 AI を指定・変更・解除するには、MCP接続設定で「子タスクの担当変更を許可」が必要です。", ""],
  ["単発ワークフロー", "親・先行タスク・workflow（子タスクの実行順、null で解除）の変更は未着手のみ。steps と step_agent_ids を変えずに step_starts のみ変更する場合は担当変更権限は不要です。", "親・先行タスクの変更は未着手のみ。"],
  ["単発ワークフロー", "単発タスクでも create_task / update_task の workflow（steps・step_agent_ids・step_starts）を指定すると", ""],
  ["並列ワークフロー", "if (hasSteps && hasStages)", "if (false && hasSteps && hasStages)", "schedules.ts"],
  ["並列ワークフロー", "if (totalLanes > MAX_WORKFLOW_STEPS)", "if (totalLanes > MAX_WORKFLOW_STEPS + 1)", "schedules.ts"],
  ["並列ワークフロー", "if (w.step_agent_ids !== undefined)", "if (false && w.step_agent_ids !== undefined)", "schedules.ts"],
  ["並列ワークフロー", "if (prevStageIndex !== null && cur < prevStageMaxMinutes)", "if (false && prevStageIndex !== null && cur < prevStageMaxMinutes)", "schedule-values.ts"],
  ["並列ワークフロー", "if (input.workflow?.stages?.length)", "if (false && input.workflow?.stages?.length)", "schedules.ts"],
];
const requestedWorkers = Number(process.env.TAKA_MUTATION_WORKERS);
const workerCount = Math.max(
  1,
  Math.min(
    cases.length,
    Number.isInteger(requestedWorkers) && requestedWorkers > 0
      ? requestedWorkers
      : Math.min(availableParallelism(), 8),
  ),
);

function runTest(dir, name) {
  const args = name ? ["--test-name-pattern=^" + name] : [];
  return new Promise((done) => {
    const child = spawn(
      process.execPath,
      ["--test", "--test-isolation=none", ...args, "tests/server.test.ts"],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 30000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status: timedOut ? null : status, stdout, stderr });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ status: null, stdout, stderr: stderr + String(error) });
    });
  });
}

function createWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "taka-mcp-"));
  for (const path of ["package.json", "src", "tests"])
    cpSync(path, join(dir, path), { recursive: true });
  symlinkSync(
    resolve("../node_modules"),
    join(dir, "node_modules"),
    "junction",
  );
  return dir;
}

const dirs = [];
try {
  const originals = new Map();
  for (const [, before, , source] of cases) {
    const name = source ?? "server.ts";
    let text = originals.get(name);
    if (text === undefined) {
      text = readFileSync(join("src", name), "utf8");
      originals.set(name, text);
    }
    if (!text.includes(before)) throw Error("Missing target " + before);
  }

  for (let i = 0; i < workerCount; i++) dirs.push(createWorkspace());
  const baseline = await runTest(dirs[0]);
  if (baseline.status !== 0) throw Error(baseline.stdout + baseline.stderr);

  let nextIndex = 0;
  const outcomes = Array.from({ length: cases.length });
  await Promise.all(
    dirs.map(async (dir) => {
      while (true) {
        const index = nextIndex++;
        if (index >= cases.length) break;
        const [name, before, after, source] = cases[index];
        const sourceName = source ?? "server.ts";
        const file = join(dir, "src", sourceName);
        const original = originals.get(sourceName);
        writeFileSync(file, original.replace(before, after));
        let result;
        try {
          result = await runTest(dir, name);
        } finally {
          writeFileSync(file, original);
        }
        outcomes[index] = {
          before,
          detected: result.status === 1 && result.stdout.includes("ERR_ASSERTION"),
          stdout: result.stdout,
          stderr: result.stderr,
        };
      }
    }),
  );

  let count = 0;
  for (const outcome of outcomes) {
    if (outcome.detected) {
      count++;
      console.log("Detected", outcome.before);
    } else {
      console.error("Review", outcome.before, outcome.stdout, outcome.stderr);
    }
  }
  console.log(count + "/" + cases.length);
  if (count !== cases.length) process.exitCode = 1;
} finally {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}
