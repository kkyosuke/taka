import { createHash } from "node:crypto";
import { replyOptionsSchema, validQuestion } from "@taka/mcp/reply-options";
import { isValidTaskStartAt, parseTaskStartAt, priorities, statuses, validateStartAtAgainstDueOn } from "@taka/mcp/task-values";
import { and, desc, eq, lte } from "drizzle-orm";
import { z } from "zod";
import { hayateGroups, morningGroups } from "../../shared/hayate-groups.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { taskEvent } from "../db/schema/task.ts";
import { dayStart, jstDate } from "../schedules/clock.ts";
import { filterGuidance, guidance, instructions } from "./hayate-prompt.ts";
import type { Actor } from "./identity.ts";
import type { ProjectAccessRole } from "../../shared/sharing.ts";
import { githubLinked } from "../integrations/github.ts";
import { githubReviews, type GithubSource } from "./github-reviews.ts";
import { TaskError } from "./validation.ts";
import { resolveUserDisplayNames } from "./access.ts";
import {
  hydrateListedTasks,
  type listTasks,
  listTasksQuery,
  maskSharedRows,
  searchHistory,
} from "./service.ts";

export type SharedHayateProject = Readonly<{
  boardId: string;
  projectId: string;
  role: ProjectAccessRole;
}>;

const sharedProjectViewTools = ["search_tasks", "aggregate_tasks", "get_task", "ask_user"] as const;
const sharedProjectEditTools = [...sharedProjectViewTools, "propose_task"] as const;

// Shared projects never access personal GitHub reviews; viewers cannot propose tasks.
export function sharedProjectHayateTools(editable: boolean) {
  return editable ? sharedProjectEditTools : sharedProjectViewTools;
}

const line = (limit: number) => z.string().trim().min(1).max(limit).refine(v => !/\p{Cc}/u.test(v));
const number = z.int().min(1).describe("タスクの #番号");
const day = line(10).refine(v => {
  try { dayStart(v); return true; } catch { return false; }
});
const plan = {
  startAt: line(64).refine(isValidTaskStartAt).nullable().optional()
    .describe("開始日時。日本時間 YYYY-MM-DD または YYYY-MM-DDTHH:mm。解除はnull、指定なしは省略"),
  dueOn: day.nullable().optional().describe("期限日。日本時間 YYYY-MM-DD。解除はnull、指定なしは省略"),
  priority: z.enum(priorities).optional().describe("指定された優先度"),
};
const editChanges = {
  title: line(160).optional().describe("変更後のタイトル"),
  description: z.string().trim().max(3000).refine(v => !v.includes("\0")).optional()
    .describe("変更後の作業内容。descriptionTruncated が true なら表示された先頭部分だけを置き換え、続きは自動で保持"),
  ...plan,
};
const editFields = {
  number: number.optional().describe("編集対象の選択済みタスク番号。複数選択時は必須"),
  ...editChanges,
};

// Use the same boundary for chat, Live and the edit card. Only the browser
// combines the edited prefix with the original tail after checking the version.
export function hayateDescription(value: string | null | undefined) {
  const original = value ?? "";
  const description = original.slice(0, 1600).replace(/[\uD800-\uDBFF]$/, "");
  return { description, ...(description.length < original.length && { descriptionTruncated: true }) };
}
function validPlan({ startAt, dueOn }: { startAt?: string | null; dueOn?: string | null }) {
  return !validateStartAtAgainstDueOn(startAt ? parseTaskStartAt(startAt) : null, dueOn);
}
const groups = Object.keys(hayateGroups({ tasks: [], today: "2000-01-01" }));
const conditions = {
  number: number.optional(),
  keyword: line(500)
    .refine((v) => {
      const n = v.normalize("NFKC").trim();
      return n.length >= 1 && n.length <= 500;
    })
    .describe("名前、説明、履歴、プロジェクト、担当に部分一致")
    .optional(),
  project: line(160).optional(),
  agent: line(160).optional(),
  hasArtifacts: z.boolean().optional().describe("提出された成果物の有無。成果物一覧はtrue"),
  unassigned: z.boolean().optional(),
  status: z.enum(statuses).optional(),
  priority: z.enum(priorities).optional(),
  group: z.enum(groups).optional(),
  date: z.enum(["due","completed","created","updated","scheduled"]).optional(),
  from: day.describe("日本時間 YYYY-MM-DD 以上").optional(),
  until: day.describe("日本時間 YYYY-MM-DD 未満").optional(),
  offset: z.int().nonnegative().optional(),
  explain: z.boolean().describe("調査や説明・比較が必要ならtrue。省略時は短い返事と実際の一覧を表示").optional(),
};
const schemas = {
  list_github_reviews: z.strictObject({
    position: z.int().min(1).max(1000).optional().describe("直前のPR一覧からタスク案を開く場合のみ。表示順の1始まりの番号"),
  }).describe("GitHubで本人に直接依頼されたレビュー待ちのPRを表示する。登録は行わない。"),
  search_tasks: z.strictObject(conditions).describe("既存のタスクを探す質問や一覧の表示に使う。画面の変更や新しい依頼に使わない。"),
  aggregate_tasks: z.strictObject({
    ...conditions,
    by: z.enum(["status", "agent", "project", "priority", "morning"]).optional(),
  }).describe("全対象の件数と内訳を集計。朝のレポート（おはよう）はby=morning。"),
  get_selected_tasks: z.strictObject({}).describe("音声会話の画面で現在選択されている仕事やAIへの指示を確認する。"),
  get_task: z.strictObject({ number }).describe("1件の詳しい状況や理由を確認し、結果を読んで回答する。"),
  ask_user: z.strictObject({
    question: line(500),
    options: replyOptionsSchema.min(2).optional().describe("選択肢がある場合のみ2〜4件。省略時は自由入力"),
  }).describe("対象を特定できない時だけ会話で一つ確認。タスク作成の確認には使わない。"),
  show_task: z.strictObject({ number }).describe("利用者がタスク1件の詳細画面を開くよう求めたときに表示する。閲覧のみ。"),
  show_calendar: z.strictObject({
    date: day.optional().describe("表示日。日本時間 YYYY-MM-DD。省略時は今日"),
  }).describe("指定日を含む週の定期予定カレンダーを画面に表示する。予定の作成や変更は行わない。"),
  propose_bulk: z.strictObject({
    action: z.enum(["assign", "pause", "restart"]),
    agent: line(160).optional(),
  }).describe("利用者が選んだ複数のタスクに共通する一括操作の確認案。実行しない。"),
  propose_action: z.strictObject({
    action: z.enum(["assign", "handoff", "reply", "pause", "restart", "edit", "child"]),
    agent: line(160).optional().describe("利用者が明示した担当名"),
    message: z.string().trim().min(1).max(5000).optional().describe("返信案または引き継ぎメモ。判断は含めない"),
    ...editFields,
  }).refine(p => p.action === "edit"
    ? !p.agent && !p.message && validPlan(p)
    : !Object.keys(editFields).some(key => key in p))
    .describe("選択した既存タスクの操作案を1件提示。edit だけに対象番号と変更する項目を含める。更新・返信・承認は実行しない。"),
  propose_task: z.strictObject({
    title: line(160).describe("対象と変更を示す一行のタイトル"),
    description: z.string().trim().min(1).max(3000).refine(v => !v.includes("\0"))
      .describe("会話から分かる対象、要望と完了時の状態を、担当者に伝わる概要にまとめる"),
    ...plan,
  }).refine(validPlan).describe("やってほしいことを受け付けて確認カードを表示する。登録はしない。"),
};

type Name = keyof typeof schemas;
type Filter = z.infer<typeof schemas.aggregate_tasks>;
type Item = Awaited<ReturnType<typeof listTasks>>[number];
type Call = { name?: string; args?: unknown; id?: string };
export type HayateTaskAction = "assign" | "handoff" | "reply" | "pause" | "restart" | "edit" | "child";

export function isWaitingForStartTime(
  t: Pick<Item, "status" | "scheduledAt" | "stepStartAt"> & { startAt?: Date | null },
  now: Date,
) {
  if (t.status !== "pending") return false;
  const gate = Math.max(
    t.scheduledAt?.getTime() ?? -Infinity,
    t.stepStartAt?.getTime() ?? -Infinity,
    t.startAt?.getTime() ?? -Infinity,
  );
  return gate > now.getTime();
}

export function sanitizeWorkflowForHayate(
  workflow:
    | (NonNullable<Item["runWorkflow"]> & Record<string, unknown>)
    | null
    | undefined,
) {
  if (!workflow) return undefined;
  return {
    ...(workflow.overlap ? { overlap: workflow.overlap } : {}),
    steps: workflow.steps,
    ...(workflow.step_starts?.length ? { stepStarts: workflow.step_starts } : {}),
    ...(workflow.stages?.length
      ? {
          stages: workflow.stages.map((stage) => ({
            lanes: stage.lanes.map((lane) => ({
              title: lane.title,
              ...(lane.start ? { start: lane.start } : {}),
            })),
            merge: "all" as const,
          })),
        }
      : {}),
  };
}

export function availableTaskActions(
  task: Pick<
    Item,
    | "status"
    | "canEdit"
    | "canReply"
    | "requestUpdatedAt"
    | "latestKind"
    | "paused"
    | "assignedToOwner"
    | "scheduleId"
    | "stepStartAt"
  >,
  now: Date,
): HayateTaskAction[] {
  if (task.canEdit === false || task.status === "completed" || task.status === "cancelled") return [];
  const actions: HayateTaskAction[] = [];
  if (task.status === "pending") {
    actions.push("assign");
    if (task.requestUpdatedAt) actions.push("edit");
  }
  if (
    task.status === "waiting_for_input" &&
    task.latestKind === "question" &&
    task.canReply !== false &&
    !task.paused
  ) {
    actions.push("reply");
  }
  if (task.status === "in_progress") actions.push(task.paused ? "restart" : "pause");
  if (
    !task.paused &&
    (task.status === "in_progress" || (task.status === "waiting_for_input" && task.latestKind === "reply"))
  ) {
    actions.push("handoff");
  }
  const futureStepStart = Boolean(task.stepStartAt && task.stepStartAt.getTime() > now.getTime());
  if (!task.assignedToOwner && !(task.status === "pending" && (task.scheduleId || futureStepStart))) {
    actions.push("child");
  }
  return actions;
}

// Generate the model contract and the runtime allowlist from the same schemas.
// Convert Zod schemas to JSON Schema lazily on first AI call instead of Worker cold start.
const declarations = (Object.keys(schemas) as Name[]).map((name) => Object.freeze({ name }));
type ToolDeclaration = Readonly<{
  name: Name;
  description: string | undefined;
  parametersJsonSchema: Record<string, unknown>;
}>;
let builtDeclarations: readonly ToolDeclaration[] | undefined;
function getBuiltDeclarations(): readonly ToolDeclaration[] {
  if (!builtDeclarations) {
    builtDeclarations = declarations.map(({ name }) => {
      const schema = schemas[name];
      const { $schema: _schema, description, ...parametersJsonSchema } = z.toJSONSchema(schema, { target: "draft-7" });
      return Object.freeze({ name, description, parametersJsonSchema });
    });
  }
  return builtDeclarations;
}

function buildProfile(selected: readonly (typeof declarations)[number][]) {
  const allows = (name?: string) => selected.some(d => d.name === name);
  type Prefix = Readonly<{
    systemInstruction: { parts: { text: string }[] };
    tools?: { functionDeclarations: readonly ToolDeclaration[] }[];
  }>;
  let builtPrefix: Prefix | undefined;
  return Object.freeze({
    allows,
    get prefix(): Prefix {
      if (!builtPrefix) {
        const sections = [instructions, ...selected.map(d => guidance[d.name])];
        if (allows("search_tasks") || allows("aggregate_tasks")) sections.push(filterGuidance);
        const byName = new Map(getBuiltDeclarations().map(d => [d.name, d]));
        const functionDeclarations = Object.freeze(selected.map(d => byName.get(d.name)!));
        builtPrefix = Object.freeze({
          systemInstruction: { parts: [{ text: sections.join("\n\n") }] },
          ...(functionDeclarations.length ? { tools: [{ functionDeclarations }] } : {}),
        });
      }
      return builtPrefix;
    },
  });
}

// Only server-owned names in schema order enter the key.
// No user data, board records or model answers are cached.
const profiles = new Map<string, ReturnType<typeof buildProfile>>();
const workspaceView = (name: Name) => name === "show_task" || name === "show_calendar";
const workspaceOnly = (name: Name) => workspaceView(name) ||
  name === "get_selected_tasks" || name === "propose_action" || name === "propose_bulk";
export function selectHayateTools(enabled?: readonly Name[]) {
  return profile(declarations.filter(d => !workspaceOnly(d.name) && d.name !== "list_github_reviews" && (!enabled || enabled.includes(d.name))));
}

// No explicit list of names can grant access to a personal integration.
export async function linkedChatTools(db: TaskDatabase, userId: string, github: GithubSource) {
  if (await githubLinked(db, userId, github.config)) return profile(declarations.filter(d => !workspaceOnly(d.name)));
}

// Live declarations are fixed at setup. Selection and scope are checked on every call.
export function withLiveWorkspace(tools: ReturnType<typeof buildProfile>) {
  return profile(declarations.filter(d => tools.allows(d.name) || workspaceOnly(d.name)));
}

export function withLiveReadOnlyWorkspace(tools: ReturnType<typeof buildProfile>) {
  return profile(
    declarations.filter(
      d => tools.allows(d.name) || workspaceView(d.name) || d.name === "get_selected_tasks",
    ),
  );
}

// The browser fetches the current detail or calendar when opening the view.
export function withWorkspaceViews(tools: ReturnType<typeof buildProfile>) {
  return profile(declarations.filter(d => tools.allows(d.name) || workspaceView(d.name)));
}

// Only workspace clients can review a single edit within a larger selection.
export function withTaskAction(tools: ReturnType<typeof buildProfile>, count: number, workspace = false) {
  if (!count) return tools;
  const action = count === 1 ? "propose_action" : "propose_bulk";
  return profile(declarations.filter(d => tools.allows(d.name) || d.name === action || (workspace && d.name === "propose_action")));
}

function profile(selected: readonly (typeof declarations)[number][]) {
  const key = selected.map(d => d.name).join(",");
  const cached = profiles.get(key);
  if (cached) return cached;
  const profile = buildProfile(Object.freeze(selected));
  profiles.set(key, profile);
  return profile;
}

function parse<K extends Name>(key: K, args: unknown) {
  return schemas[key].safeParse(args).data as z.infer<(typeof schemas)[K]> | undefined;
}
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();
const pageSize = 25;

// Simple lookups can answer from the verified result without a second model call.
function lookupMessage(f: Filter, total: number, scoped: boolean) {
  const scope = scoped ? "選択中のプロジェクトで、" : "";
  const term = f.keyword && /^[\p{L}\p{M}\p{N}ー 　]{1,32}$/u.test(f.keyword)
    ? "「" + f.keyword + "」に関連する" : f.group ? "「" + f.group + "」の" : "条件に合う";
  if (f.by === "morning") return "おはようございます！" + (scoped ? "選択中のプロジェクトの朝のレポートです。" : "");
  if (!total) return scope + term + "タスクは見つかりませんでした。条件を変えて探してみますか？";
  if (f.offset) return f.offset < total ? "続きを表示します。" : "これで最後です。";
  if (f.by) return scope + "タスクを" + ({ agent:"担当", status:"状態", project:"プロジェクト", priority:"優先度" })[f.by] + "別にまとめました。";
  return scope + term + "タスクが" + total + "件見つかりました。" +
    (total > 1 ? "どのタスクを詳しく見ますか？" : "");
}

// Events are append-only. Reuse just the positions of matching tasks while the
// complete ordered (task, event revision) vector is unchanged. No input, task
// bodies, IDs or provider responses are retained by the worker between turns.
const historyHits = new Map<string, { expires: number; positions: number[] }>();
async function matchingEvents(
  db: TaskDatabase,
  actor: Actor,
  rows: Item[],
  q: string,
  session: string | undefined,
  projectId?: string,
  sharedProject?: SharedHayateProject,
) {
  const ownOnly = !sharedProject;
  if (!session || rows.length > 4096) {
    return new Set(await searchHistory(db, actor, { q }, projectId, ownOnly));
  }
  const key = createHash("sha256").update(JSON.stringify([
    actor.userId,
    sharedProject?.boardId ?? actor.boardId,
    projectId ?? "",
    session,
    q,
    rows.map(t => [t.id, t.version, t.latestEventId]),
  ])).digest("hex");
  const now = Date.now();
  for (const [id, entry] of historyHits) {
    if (entry.expires > now) break;
    historyHits.delete(id);
  }
  const cached = historyHits.get(key);
  if (cached) return new Set(cached.positions.map(i => rows[i].id));
  const matched = new Set(await searchHistory(db, actor, { q }, projectId, ownOnly));
  const positions = rows.flatMap((t,i) => matched.has(t.id) ? [i] : []);
  if (historyHits.size >= 64) historyHits.delete(historyHits.keys().next().value!);
  historyHits.set(key, { expires: Date.now() + 60_000, positions });
  return matched;
}

// One actor, one request, one board snapshot. Never reuse a mutable board on
// the next message, even if the model generates exactly the same arguments.
export function boardTools(
  db: TaskDatabase,
  actor: Actor,
  now: Date,
  session?: string,
  projectId?: string,
  github?: GithubSource,
  sharedProject?: SharedHayateProject,
) {
  const today = jstDate(now);
  const agent = (t: Item) =>
    t.assignedToOwner
      ? t.assignedUserId
        ? t.assignedToMe
          ? "自分"
          : (t.assignedUserName ?? "メンバー")
        : sharedProject
          ? "所有者"
          : "自分"
      : (t.agentName ?? t.assignedAgentName);
  const publicItem = (t: Item) => ({
    number: t.number, title: t.title, status: t.status, project: t.projectName,
    agent: agent(t), priority: t.priority, dueOn: t.dueOn, updatedAt: t.updatedAt,
    ...(t.scheduledAt ? { scheduledAt: t.scheduledAt } : {}),
    ...(t.stepStartAt ? { stepStartAt: t.stepStartAt } : {}),
    ...(t.startAt ? { startAt: t.startAt } : {}),
    ...(isWaitingForStartTime(t, now) ? { waitingForStartTime: true } : {}),
    ...(t.paused ? { paused: true } : {}),
    ...(t.stalled ? { stalled: true } : {}),
    ...(t.resumeOverdue ? { resumeOverdue: true } : {}),
  });
  let snapshot: Promise<Item[]> | undefined;
  const scope = new URLSearchParams(projectId ? { projectId } : undefined);
  const tasks = () =>
    (snapshot ??= sharedProject
      ? listTasksQuery(
          db,
          { ...actor, boardId: sharedProject.boardId },
          new URLSearchParams(),
          undefined,
          true,
          false,
          now,
          { boardIds: [sharedProject.boardId], projectIds: [sharedProject.projectId] },
        ).then(async (raw) => {
          const names = await resolveUserDisplayNames(db, raw.map((r) => r.assignedUserId));
          return hydrateListedTasks(
            maskSharedRows(raw),
            actor,
            now,
            new Map([[sharedProject.projectId, sharedProject.role]]),
            names,
          );
        })
      : listTasksQuery(db, actor, scope, undefined, true, false, now).then(async (raw) => {
          const names = await resolveUserDisplayNames(db, raw.map((r) => r.assignedUserId));
          return hydrateListedTasks(raw, actor, now, undefined, names);
        }));
  const histories = new Map<string, Set<string>>();
  const details = new Map<number, Awaited<ReturnType<typeof readDetail>>>();

  async function readDetail(number: number) {
    const all = await tasks();
    const t = all.find(t => t.number === number);
    if (!t) return { found: false };
    const numberById = new Map(all.map(x => [x.id, x.number]));
    const rows = await db.select({ kind: taskEvent.kind, body: taskEvent.body, at: taskEvent.occurredAt })
      .from(taskEvent).where(and(eq(taskEvent.taskId, t.id), lte(taskEvent.sequence, t.version)))
      .orderBy(desc(taskEvent.sequence)).limit(6);
    const workflow = sanitizeWorkflowForHayate(t.runWorkflow);
    const parentNumber = t.parentId ? numberById.get(t.parentId) : undefined;
    const childNumbers = (t.childIds as string[])
      .map((id: string) => numberById.get(id))
      .filter((n: number | null | undefined): n is number => typeof n === "number");
    const blockedByNumbers = (t.blockedBy as string[])
      .map((id: string) => numberById.get(id))
      .filter((n: number | null | undefined): n is number => typeof n === "number");
    const blockedByCount = t.blockedBy.length + (t.hasPrivateBlocker ? 1 : 0);
    const taskOrigin = t.scheduleId ? "schedule" : t.flowStep !== null && t.flowStep !== undefined ? "workflow_step" : "task";
    return {
      found: true,
      task: {
        ...publicItem(t),
        taskOrigin,
        ...(t.flowStep !== null && t.flowStep !== undefined ? { flowStep: t.flowStep } : {}),
        ...(workflow ? { workflow } : {}),
        ...(parentNumber !== undefined ? { parentNumber } : {}),
        ...(childNumbers.length ? { childNumbers } : {}),
        ...(blockedByCount ? { blockedByCount, ...(blockedByNumbers.length ? { blockedByNumbers } : {}) } : {}),
        ...hayateDescription(t.description),
        messages: rows.reverse().map(({kind,body,at}) => ({ kind, text: body?.slice(0, 500), at })),
      },
    };
  }

  async function filter(f: Filter) {
    const all = await tasks();
    const group = f.group as keyof ReturnType<typeof hayateGroups> | undefined;
    const rows = group ? hayateGroups({tasks: all, today})[group] : all;
    const q = f.keyword && normalize(f.keyword);
    if (q && !histories.has(q)) {
      histories.set(q, await matchingEvents(db, actor, all, q, session, projectId, sharedProject));
    }
    return rows.filter(t => {
      if (f.number && f.number !== t.number) return false;
      if (f.hasArtifacts !== undefined && f.hasArtifacts !== Boolean(t.artifactCount)) return false;
      if (f.status && f.status !== t.status || f.priority && f.priority !== t.priority) return false;
      if (f.project && normalize(t.projectName ?? "") !== normalize(f.project)) return false;
      if (f.agent && normalize(agent(t) ?? "") !== normalize(f.agent)) return false;
      if (f.unassigned !== undefined && f.unassigned !== !(t.assignedToOwner || t.agentId || t.assignedAgentId)) return false;
      if (q && !histories.get(q)!.has(t.id) && ![t.title,t.description,t.projectName,agent(t)]
        .some(s => s && normalize(s).includes(q))) return false;
      if (!f.date) return true;
      if (f.date === "due" && (t.status === "completed" || t.status === "cancelled")) return false;
      if (f.date === "scheduled" && t.status === "cancelled") return false;
      const scheduledRef = t.scheduledAt ?? t.stepStartAt;
      const startRef = scheduledRef ?? t.startAt;
      const date = f.date === "due"
        ? t.dueOn
        : f.date === "completed"
          ? t.completedAt && jstDate(t.completedAt)
          : f.date === "scheduled"
            ? startRef && jstDate(startRef)
            : jstDate(f.date === "created" ? t.createdAt : t.updatedAt);
      return date && (!f.from || date >= f.from) && (!f.until || date < f.until);
    });
  }

  const browserItem = (t: Item) => ({
    id: t.id, ...publicItem(t), artifactCount: t.artifactCount,
    canEditRequest: availableTaskActions(t, now).includes("edit"),
    latestKind: t.latestKind, controlKind: t.controlKind, paused: t.paused,
    stalled: t.stalled, resumeOverdue: t.resumeOverdue,
    scheduledAt: t.scheduledAt, stepStartAt: t.stepStartAt, startAt: t.startAt,
    scheduleId: t.scheduleId, blockedBy: t.blockedBy,
    ...(t.hasPrivateBlocker ? { hasPrivateBlocker: true } : {}),
    assignedToOwner: t.assignedToOwner,
  });
  function liveView(label: string, items: readonly Item[], filter: Filter = {}) {
    return {
      label, tool: "search_tasks" as const, filter, offset: 0, total: items.length,
      counts: [], segments: undefined, more: false, moreGroups: false, items: items.map(browserItem),
    };
  }

  return async function execute(
    call: Call,
    live?: {
      taskIds: readonly string[];
      resolvedInstructions?: readonly { readonly kind: "instruction" | "instruction_overview" }[];
    },
    attachedTasks?: readonly Item[],
    workspace = false,
  ) {
    // Gemini may omit the args object for an empty search or count.
    const { name, args = {} } = call;
    if (name === "list_github_reviews") {
      const params = parse(name, args);
      if (!params || !github || !actor.userId || sharedProject) return;
      // Return a terminal card to the browser, never a functionResponse to Gemini.
      if (params.position) {
        if (!await githubLinked(db, actor.userId, github.config)) return;
        return { card: { tool: name, position: params.position } as const };
      }
      try {
        return { card: { tool: name, ...await githubReviews(db, actor, github) } as const };
      } catch (error) {
        if (!(error instanceof TaskError)) throw error;
        return { card: { tool: name, error: error.message, reconnect: error.status === 403 } as const };
      }
    }
    if (name === "show_task") {
      const params = parse(name, args);
      if (!params) return;
      const task = (await tasks()).find(t => t.number === params.number);
      return {
        card: { tool: name, item: task ? browserItem(task) : null } as const,
        data: task ? { displayed: true, number: task.number } : { displayed: false, found: false },
      };
    }
    if (name === "show_calendar") {
      const params = parse(name, args);
      if (!params) return;
      const date = params.date ?? today;
      if (date < "2000-01-01" || date > "2100-12-31") return;
      return { card: { tool: name, date } as const };
    }
    if ((live && name === "get_selected_tasks") || name === "propose_action" || name === "propose_bulk") {
      const params = parse(name, args);
      if (!params) return;
      let selected = attachedTasks ?? [];
      if (live) {
        const scoped = new Map((await tasks()).map(t => [t.id, t]));
        const items: Item[] = [];
        for (const id of live.taskIds) {
          const item = scoped.get(id);
          if (!item) return { data: { error: "selection_unavailable" } };
          items.push(item);
        }
        selected = items;
      }
      if (live && name === "get_selected_tasks") {
        const instructions = live.resolvedInstructions ?? [];
        return {
          data: {
            total: selected.length,
            items: selected.map(publicItem),
            ...(instructions.length ? { instructions } : {}),
          },
          ...(selected.length || !instructions.length ? { view: liveView("相談中", selected) } : {}),
          message: selected.length
            ? "選択中のタスクを確認しました。"
            : instructions.length
              ? "選択中のAIへの指示を確認しました。"
              : "タスクを選択してください。",
        };
      }
      if (!("action" in params)) return;
      if (params.action === "edit") {
        // Numbers can repeat across boards. Narrow the actual selection only
        // when it identifies one task, and keep the full Live selection for race checks.
        const matches = params.number === undefined ? selected : selected.filter(t => t.number === params.number);
        const task = matches[0];
        if (matches.length !== 1 || !task) return { data: { error: "select_tasks_first" } };
        if (!availableTaskActions(task, now).includes("edit") || !task.requestUpdatedAt ||
            (projectId && task.projectId !== projectId) ||
            (params.startAt !== undefined && (task.scheduleId || task.flowStep != null))) {
          return { data: { error: "action_unavailable" } };
        }
        const preview = hayateDescription(task.description);
        const requiresUserConfirmation = Object.keys(editChanges).some(key => Object.hasOwn(params, key));
        return {
          card: {
            tool: "propose_action", ...params, requestVersion: task.requestUpdatedAt.getTime(),
            ...(params.description !== undefined && preview.descriptionTruncated &&
              { descriptionPrefixLength: preview.description.length }),
            ...(live && { taskIds: [...live.taskIds] }),
          } as const,
          data: { displayed: true, requiresUserConfirmation, numbers: [task.number] },
        };
      }
      if (!live) {
        const proposal = params;
        if (attachedTasks) {
          if (name === "propose_action" ? attachedTasks.length !== 1 : attachedTasks.length < 2) return;
          if (!attachedTasks.every((item) => availableTaskActions(item, now).includes(proposal.action))) return;
        }
        return { card: { tool: name, ...proposal } as const };
      }
      if (name === "propose_action" ? selected.length !== 1 : selected.length < 2)
        return { data: { error: "select_tasks_first" } };
      const task = selected[0]!;
      const reply = params.action === "reply";
      if (
        reply &&
        (task.status !== "waiting_for_input" ||
          task.latestKind !== "question" ||
          task.paused ||
          task.canReply === false)
      )
        return { data: { error: "question_unavailable" } };
      const allowed = selected.every((item) => availableTaskActions(item, now).includes(params.action));
      if (!allowed) return { data: { error: "action_unavailable" } };
      return {
        card: {
          tool: name, ...params, taskIds: [...live.taskIds],
          ...(reply ? { questionId: task.latestEventId } : {}),
        } as const,
        data: { displayed: true, requiresUserConfirmation: true, numbers: selected.map(t => t.number) },
      };
    }
    if (name === "propose_task") {
      const proposal = parse(name, args);
      // Already-open clients still display quickText in their confirmation card.
      return proposal && { card: { tool: name, ...proposal, quickText: proposal.title + "\n" + proposal.description } as const };
    }
    if (name === "ask_user") {
      const prompt = parse(name, args);
      if (!prompt || !validQuestion(prompt.options ? "choice" : "text", prompt.options)) return;
      return { card: { tool: name, ...prompt } as const };
    }
    if (name === "get_task") {
      const request = parse(name, args);
      if (!request) return;
      const n = request.number;
      if (!details.has(n)) details.set(n, await readDetail(n));
      const data = details.get(n)!;
      if (live || workspace || attachedTasks?.some(t => t.number === n)) {
        const item = (await tasks()).find(t => t.number === n);
        return {
          data, view: liveView("タスク詳細", item ? [item] : [], { number: n }),
          explain: !live,
          message: item ? "#" + n + " の状況を確認しました。" : "指定のタスクは見つかりません。",
        };
      }
      return { data };
    }
    if (name !== "search_tasks" && name !== "aggregate_tasks") return;
    const f: Filter | undefined = parse(name, args);
    if (!f || ((f.from || f.until) && !f.date) || (f.from && f.until && f.from >= f.until)) return;
    const rows = await filter(f);
    const { offset = 0, by, explain } = f;
    const counts = new Map<string, number>();
    let matches = rows;
    const labelFor = (t: Item) => by === "agent" ? agent(t) ?? "未割当" : by === "project" ? t.projectName ?? "未指定"
      : by === "status" || by === "priority" ? t[by] : "";
    const sections = by === "morning" ? hayateGroups({ tasks: rows, today }) : undefined;
    if (sections) {
      for (const label of morningGroups) counts.set(label, sections[label].length);
      matches = [...new Set(morningGroups.flatMap(key => sections[key]))];
    } else if (by) {
      for (const t of rows) {
        const label = labelFor(t);
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
    const page = matches.slice(offset, offset + pageSize);
    const label = by === "morning" ? "朝のレポート" : f.group ?? (name === "search_tasks" ? "検索結果" : "集計結果");
    const summary = { label, total: matches.length, offset,
      counts: Array.from(counts, ([label, count]) => ({ label, count })).slice(0, 50),
      moreGroups: counts.size > 50, more: offset + page.length < matches.length };
    // Local drill-down uses the same grouping and snapshot as the total, including overlapping morning groups.
    const segments = summary.counts.map(({ label }) => {
      const section = sections?.[label as keyof NonNullable<typeof sections>];
      return page.flatMap((t, index) => (section ? section.includes(t) : labelFor(t) === label) ? [index] : []);
    });
    // Model responses use public numbers. Internal IDs stay in first-party links.
    return {
      message: lookupMessage(f, summary.total, !!projectId),
      data: { ...summary, items: page.map(publicItem) },
      view: { ...summary, tool: name, filter: f, ...(by && { segments }),
        items: page.map(browserItem) },
      explain,
    };
  };
}
