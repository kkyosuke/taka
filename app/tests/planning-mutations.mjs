// Exercise service rules and D1 guards independently, without modifying the working tree.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const files = {
  chat: "public/live/hayate.js",
  noteEditor: "public/live/image-editor.js",
  revisionGuard: "drizzle/0049_revision_pen.sql",
  attachments: "src/server/attachments/service.ts",
  reasons: "public/live/reasons.js",
  graph: "../docs/mockups/dependencygraph.js",
  evaluation: "scripts/ai-eval/run.ts",
  transport: "scripts/ai-eval/gemini.ts",
  grading: "scripts/ai-eval/cases.ts",
  report: "scripts/ai-eval/summary.ts",
  pricing: "scripts/ai-eval/cost.ts",
  model: "src/server/ai-usage.ts",
  legal: "src/server/legal.ts",
  groups: "src/shared/hayate-groups.ts",
  tools: "src/server/tasks/hayate-tools.ts",
  images: "src/server/tasks/hayate-images.ts",
  metrics: "src/server/metrics.ts",
  activity: "src/server/tasks/activity.ts",
  inbox: "src/server/tasks/inbox.ts",
  assignmentClock: "drizzle/0042_assignment_clock.sql",
  alerts: "src/server/alerts.ts",
  health: "src/server/health.ts",
  monitor: "src/server/admin/service.ts",
  diagnostic: "src/server/tasks/ask.ts",
  service: "src/server/tasks/service.ts",
  schedules: "src/server/schedules/service.ts",
  notices: "src/server/tasks/todo-notices.ts",
  questions: "src/server/tasks/questions.ts",
  filters: "src/server/tasks/filters.ts",
  queries: "src/server/db/queries.ts",
  sql: "drizzle/0007_task_planning.sql",
  options: "drizzle/0010_question_reply_options.sql",
  delivery: "src/server/notifications/delivery.ts",
  channelPreferences: "src/server/notifications/preferences.ts",
  emailSwitch: "drizzle/0045_notification_channels.sql",
  eventPush: "src/server/notifications/event-push.ts",
  reminder: "src/server/notifications/schedule-push.ts",
  push: "src/server/notifications/push.ts",
  pushWorker: "public/push-sw.js",
};
const cases = [
  ["schedules", "nextRun([...revisions,draft],now)", "nextRun([draft],now)", "schedules"],
  ["schedules", "skippedMonth:skippedMonth(draft,now,nextRunAt)", "skippedMonth:null", "schedules"],
  ["notices", "if (input.read === false)", "if (false)", "schema"],
  ["chat", "Math.min(44, Math.max(0, space))", "44", "hayate"],
  ["chat", "if (distance <= 0) return [];", "if (distance < 0) return [];", "hayate"],
  ["noteEditor", "0x2460 + index", "0x2460", "image-notes"],
  ["noteEditor", "!owned.has(i)", "true", "image-notes"],
  ["noteEditor", "rows.filter(identical).length < previous.filter(identical).length", "false", "image-notes"],
  ["noteEditor", "histories.length > 1", "false", "image-notes"],
  ["noteEditor", "value.length > limit", "value.length > limit + 1", "image-notes"],
  ["revisionGuard", "a.shared=1", "1", "revision-image"],
  ["attachments", "total > attachmentLimits.points", "total > attachmentLimits.points + 1", "revision-image"],
  ["attachments", "inRange(point[1], marks.height)", "inRange(point[1], marks.width)", "revision-image"],
  ["attachments", "marks.width !== size.width", "false", "revision-image"],
  ["service", "attachmentScope(actor, id),", "undefined,", "revision-image"],
  ["service", "reply?.reviewDecision !== \"request_changes\"", "false", "revision-image"],
  ["reasons", ".repeat(done)", ".repeat(1)", "reasons"],
  ["reasons", ".repeat(total - done)", ".repeat(total)", "reasons"],
  ["inbox", "${task.scheduledAt} <= ${cutoff}", "${task.scheduledAt} < ${cutoff}", "pending-actions"],
  ["inbox", "${assignedAt} <= ${cutoff}", "${assignedAt} < ${cutoff}", "pending-actions"],
  ["inbox", "${task.scheduledAt} IS NULL AND", "", "pending-actions"],
  ["inbox", "readyCandidate(now, reservation)", "readyCandidate(now)", "pending-actions"],
  ["inbox", "n.pending_reply || n.stalled || ready", "n.pending_reply || ready", "pending-actions"],
  ["inbox", "order, sql`${work.rank}`", "sql`${work.rank}`, order", "pending-actions"],
  ["inbox", "rows.length > limit", "rows.length >= limit", "pending-actions"],
  ["activity", "lte(taskState.stallAt, now)", "lte(taskState.stallAt, new Date(now.getTime() - 1))", "pending-actions"],
  ["activity", "sql`NOT ${pendingProposal}`", "undefined", "pending-actions"],
  ["assignmentClock", "NEW.assigned_agent_id IS NOT OLD.assigned_agent_id", "1", "pending-actions"],
  ["graph", "t.blocked.size === 1", "t.blocked.size >= 1", "dependency-graph"],
  ["graph", "t.state === 0 && t.blocked.has(id)", "t.blocked.has(id)", "dependency-graph"],
  ["graph", "Number(task.blocked.has(preview))", "Number(Boolean(preview))", "dependency-graph"],
  ["graph", "if (indegree.get(id)) layers", "if (false) layers", "dependency-graph"],
  ["reminder", "lte(task.scheduledAt, new Date(now - HOUR))", "lte(task.scheduledAt, new Date(now - HOUR - 1))", "push"],
  ["reminder", "gt(task.scheduledAt, new Date(now - HOUR - DAY))", "gte(task.scheduledAt, new Date(now - HOUR - DAY))", "push"],
  ["reminder", "readyCandidate(new Date(now), scope)", "scope", "push"],
  ["reminder", "lte(sub.registeredAt, slot.dueAt)", "undefined", "push"],
  ["reminder", 'channelEnabled(db, slot.userId, "push", "schedule_overdue", slot.dueAt)', "undefined", "push"],
  ["reminder", "gte(queue.signalAt, now - pushTtlSeconds * 1000)", "isNotNull(queue.signalAt)", "push"],
  ["channelPreferences", "setWhere: ne(setting.enabled, enabled)", "setWhere: undefined", "channel-preferences"],
  ["emailSwitch", "AND (enabled=0 OR updated_at>NEW.next_attempt_at)", "AND 0", "notifications"],
  ["channelPreferences", 'and(enabled("all"), enabled(topic))', "enabled(topic)", "schedule-email"],
  ["delivery", 'channelEnabled(db, userId, "email", "all", taskEvent.occurredAt)', "undefined", "notifications"],
  ["delivery", 'channelEnabled(db, userId, "email", "all", announcement.publishedAt)', "undefined", "notifications"],
  ["delivery", "CASE WHEN ${prepared.eligible}", "CASE WHEN 1", "notifications"],
  ["eventPush", "gt(queue.dueAt, now - DAY)", "gte(queue.dueAt, now - DAY)", "event-push"],
  ["eventPush", "eq(board.id, actor.boardId)", "undefined", "event-push"],
  ["eventPush", "asc(queue.signalAt), asc(queue.dueAt), asc(taskEvent.sequence)", "asc(queue.signalAt)", "event-push"],
  ["health", "web.n+reminders.n+events.n", "web.n+reminders.n", "event-push"],
  ["push", 'channelEnabled(db, job.userId, "push", "question", taskEvent.occurredAt)', "undefined", "push"],
  ["push", 'url.hostname === "jmt17.google.com"', 'url.hostname.endsWith(".google.com")', "push"],
  ["push", "[A-Za-z0-9_:-]+$", "[A-Za-z0-9_:-]*$", "push"],
  ["pushWorker", "taskLink(event.notification.data?.taskId)", "null", "push-sw"],
  ["evaluation", 'table !== "daily_stat"', 'false', "ai-eval"],
  ["transport", "samples.length >= maxCalls", "samples.length > maxCalls", "ai-eval"],
  ["transport", "body.includes(foreignMarker)", "false", "ai-eval"],
  ["model", "gemini-4-hydrogen", "gemini-flash-lite-latest", "ai-eval"],
  ["model", 'thinkingLevel: "LOW"', 'thinkingLevel: "HIGH"', "ai-eval"],
  ["pricing", "cache: 0.075", "cache: 0.03", "ai-eval"],
  ["pricing", "usage.input - cached + tool", "usage.input + tool", "ai-eval"],
  ["pricing", "(sample.output + sample.thoughts) * rate.output", "sample.output * rate.output", "ai-eval"],
  ["pricing", "priced < calls", "false", "ai-eval"],
  ["grading", "item.number === n", "true", "ai-eval"],
  ["service", 'value(input.title, 160) : text.split', 'text : text.split', "hayate-tools"],
  ["grading", "reply.description.includes(test.detail ?? test.subject)", "true", "ai-eval"],
  ["grading", "reply.description.includes(test.retain)", "true", "ai-eval"],
  ["legal", "lt(prior.version, d.version)", "eq(prior.version, d.version)", "legal"],
  ["legal", "input[row.kind] !== row.version", "false", "legal"],
  ["alerts","errors*10>=total","errors*10>total","monitor"],
  ["alerts","trailing>=3","trailing>=2","monitor"],
  ["metrics","Math.ceil(n*p)","Math.floor(n*p)","monitor"],
  ["groups", 'start + 6 * hour', 'start + 7 * hour', "hayate"],
  ["tools", 'actor.boardId, session, q,', 'actor.boardId, q,', "hayate-tools"],
  ["tools", '[t.id,t.version,t.latestEventId]', '[t.id]', "hayate-tools"],
  ["tools", 'total: matches.length', 'total: page.length', "hayate-tools"],
  ["tools", 'declarations.filter(d => enabled.includes(d.name))', 'declarations', "hayate-tools"],
  ["tools", "if (cached) return cached;", "if (false) return cached;", "hayate-tools"],
  ["tools", '...selected.map(d => guidance[d.name])', '...declarations.map(d => guidance[d.name])', "hayate-tools"],
  ["diagnostic", 'const chatTools = selectHayateTools();', 'const chatTools = selectHayateTools(["ask_user","propose_task"]);', "hayate-tools"],
  ["diagnostic", '|| !tools.allows(calls[0].name)', '', "hayate-tools"],
  ["diagnostic", 'if (!question && call.name !== "ask_user")', 'if (false)', "hayate-tools"],
  ["diagnostic", 'if (!tools.allows("ask_user")) return;', '', "hayate-tools"],
  ["diagnostic", 'compress ? summaryPrefix : tools.prefix', 'tools.prefix', "hayate-tools"],
  ["report", 'sample.cached > 0', 'sample.cached >= 0', "ai-eval"],
  ["diagnostic", 'userText(question, focus), ...images', 'userText(question, focus)', "hayate-tools"],
  ["diagnostic", 'userText(turn.question)', 'userText(question)', "hayate-tools"],
  ["diagnostic", 'policies.some(p => !p.acceptedAt)', 'false', "hayate-tools"],
  ["diagnostic", 'answer: tool.message, view', 'view', "hayate-tools"],
  ["images", 'raw.length > maxImages', 'false', "hayate-tools"],
  ["images", 'fields(image, "mimeType", "data");', '', "hayate-tools"],
  ["diagnostic", 'if (input.consent !== true)', 'if (false)', "tasks"],
  ["metrics","body.consent!==true","false","monitor"],
  ["metrics","!feedbackValues.includes(outcome)","false","monitor"],
  ["metrics","${n}>=5","${n}>=4","monitor"],
  ["health", "now - row.seen >= limit", "now - row.seen > limit", "monitor"],
  ["monitor", 'action === "diagnose" && actor.role !== "admin"', "false", "monitor"],
  ["diagnostic", "response.status === 429", "false", "monitor"],
  ["queries", "or(eq(task.intake, false), isNotNull(task.assignedAgentId))", "undefined"],
  ["questions", "replyOptions: options.data", "replyOptions: null"],
  ["service", 'kind === "question" ? ["replyOptions",', 'true ? ["replyOptions",'],
  ["filters", 'raw !== "true"', 'false', "task-contracts"],
  ["filters", '&& !actor.agentId', '&& false', "task-contracts"],
  ["questions", 'type === "permission"', 'type === "text"', "task-contracts"],
  ["questions", 'reviewRequired = false', 'reviewRequired = true', "task-contracts"],
  ["options", "NEW.kind <> 'question'", "0"],
  ["options", "type <> 'text'", "0"],
  ["activity", ">= (item.stallAt", "> (item.stallAt"],
  ["activity", 'item.latestKind === "reply"', 'item.latestKind === "question"'],
  ["service", "< 5 * 60_000", "< 10 * 60_000"],
  ["service", "connected &&", "true &&"],
  ["queries", "priorities.map(", "[...priorities].reverse().map("],
  ["service", "asc(task.dueOn)", "desc(task.dueOn)"],
  ["service", "item.dueOn < today", "item.dueOn > today"],
  ["service", "dayStart(attrs.dueOn)", "String(attrs.dueOn)"],
  [
    "queries",
    "NOT EXISTS (SELECT 1 FROM task_blocker",
    "EXISTS (SELECT 1 FROM task_blocker",
  ],
  ["service", "if (input.version !== current.version) conflict();", ""],
  [
    "service",
    'if (!actor.userId) forbidden();\n  fields(input, "version");',
    'fields(input, "version");',
  ],
  ["sql", "NEW.kind='claim' AND EXISTS", "0 AND EXISTS"],
  ["sql", "NEW.kind='complete' AND EXISTS", "0 AND EXISTS"],
  ["sql", "p.board_id=t.board_id", "1=1"],
  [
    "sql",
    "SELECT 1 FROM needed WHERE id=NEW.id",
    "SELECT 1 FROM needed WHERE 0",
  ],
  ["sql", "WHERE id=NEW.task_id AND cancelled_at IS NOT NULL", "WHERE 0"],
  ["sql", "previous.value=p.id", "0"],
  ["delivery", "isNull(task.cancelledAt)", "undefined", "notifications"],
  ["delivery", 'channelEnabled(db, userId, "email", "schedule_overdue", job.dueAt)', "undefined", "schedule-email"],
  [
    "delivery",
    'channelEnabled(db, slot.userId, "email", "schedule_overdue", slot.dueAt)',
    'channelEnabled(db, slot.userId, "email", "schedule_overdue")',
    "schedule-email",
  ],
];
const temp = mkdtempSync(join(tmpdir(), "taka-planning-"));
const dir = join(temp, "app");
function run(tests) {
  return spawnSync(
    process.execPath,
    ["--test", ...tests.map((name) => "tests/db/" + name + ".test.ts")],
    { cwd: dir, encoding: "utf8", timeout: 60000 },
  );
}
try {
  for (const path of ["src", "drizzle", "scripts", "tests/db", "package.json", files.noteEditor, files.reasons, files.chat, "public/live/queue.js", "public/push-sw.js"])
    cpSync(path, join(dir, path), { recursive: true });
  cpSync(files.graph, join(dir, files.graph));
  symlinkSync(
    resolve("../node_modules"),
    join(dir, "node_modules"),
    "junction",
  );
  const baseline = run([...new Set(cases.map(([, , , suite = "planning"]) => suite))]);
  if (baseline.status !== 0) throw Error(baseline.stdout + baseline.stderr);
  let detected = 0;
  for (const [key, before, after, suite = "planning"] of cases) {
    const path = join(dir, files[key]);
    const original = readFileSync(path, "utf8");
    if (!original.includes(before)) throw Error("Missing target " + before);
    writeFileSync(path, original.replace(before, after));
    const result = run([suite]);
    writeFileSync(path, original);
    if (result.status === 1 && result.stdout.includes("ERR_ASSERTION")) {
      console.log("Detected", before);
      detected++;
    } else console.error("Review", before, result.stdout, result.stderr);
  }
  console.log(detected + "/" + cases.length);
  if (detected !== cases.length) process.exitCode = 1;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
