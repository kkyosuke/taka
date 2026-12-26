import { canEditProjectTasks } from "../../shared/sharing.ts";
import { sampleServer } from "../metrics.ts";
import { checkAiUserLimit } from "../ai-limit.ts";
import { finishOf, gatewayModel, thinkingConfig, usageOf } from "../ai-usage.ts";
import { Diagnostic } from "../diagnostics.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { boundedJson, hayateAvailable, type IntakeEnv } from "../intake-runner/gemini-gateway.ts";
import { jstDate } from "../schedules/clock.ts";
import { consentStatus } from "../legal.ts";
import { catalog } from "../../shared/companions.ts";
import { resolveProjectAccess } from "./access.ts";
import {
  boardTools,
  linkedChatTools,
  withTaskAction,
  withWorkspaceViews,
  selectHayateTools,
  type SharedHayateProject,
} from "./hayate-tools.ts";
import { summarize } from "./hayate-prompt.ts";
import { githubSource } from "./github-reviews.ts";
import { imageParts } from "./hayate-images.ts";
import { resolveHayateInput } from "./hayate-contexts.ts";
import type { BoardPlan } from "../plans/policy.ts";
import { releaseAiCall, reserveAiCall } from "../plans/service.ts";
import type { Actor } from "./identity.ts";
import { bad, fields, forbidden, missing, TaskError, value, type Input } from "./validation.ts";

export { hayateAvailable };

// Only the server chooses the set. No personal state is cached in a tool profile.
const chatTools = selectHayateTools();
const summaryPrefix = { systemInstruction: { parts: [{ text: summarize }] } };

type Part = { text?: string; thought?: boolean; functionCall?: { name?: string; args?: unknown; id?: string } };
type Content = { role: "user" | "model"; parts: unknown[] };
type Memory = { summary: string; consumed: number };

function conversation(raw: unknown) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || JSON.stringify(raw).length > 96_000) bad();
  return raw.map(turn => {
    if (!turn || typeof turn !== "object" || Array.isArray(turn)) bad();
    fields(turn, "question", "answer");
    return { question: value(turn.question, 10000), answer: value(turn.answer, 5000) };
  });
}

export async function askBoard(db: TaskDatabase, actor: Actor, input: Input, env: IntakeEnv,
  trace = new Diagnostic("tasks"), tools = chatTools, github = githubSource(), plan?: BoardPlan, now = new Date()) {
  if (!actor.userId || (input.boardId !== undefined && input.boardId !== actor.boardId)) forbidden();
  if ((input.images !== undefined || input.contexts !== undefined) && input.boardId !== actor.boardId) forbidden();
  fields(input, "question", "consent", "history", "summary", "focus", "companion", "boardId", "conversationId", "projectId", "screen", "images", "contexts", "workspace");
  if (input.workspace !== undefined && input.workspace !== true) bad();
  if (input.consent !== true) bad();
  const question = value(input.question, 10000, input.images !== undefined || input.contexts !== undefined);
  const screen = input.screen;
  const screens = ["Todo", "タスク一覧", "タスク詳細", "依存関係", "定期タスク", "お知らせ", "作成", "設定"];
  if (screen !== undefined && (typeof screen !== "string" || !screens.includes(screen))) bad();
  let history = conversation(input.history);
  let summary = input.summary === undefined ? undefined : value(input.summary, 4000);
  const focus = input.focus === undefined ? undefined : value(input.focus, 5000);
  const name = catalog.resolve(input.companion === undefined ? undefined : value(input.companion, 60)).name;
  const { AI, GEMINI_API_KEY, INTAKE_GATEWAY } = env;
  if (!hayateAvailable(env) || !GEMINI_API_KEY || !AI || !INTAKE_GATEWAY) {
    trace.reason = "AI_NOT_CONFIGURED";
    throw new TaskError(503, "自由質問は未設定です。");
  }

  const session = input.conversationId === undefined ? undefined : value(input.conversationId, 36);
  let projectId: string | undefined;
  let sharedProject: SharedHayateProject | undefined;
  if (input.projectId !== undefined) {
    projectId = value(input.projectId, 128);
    const projectAccess = await resolveProjectAccess(db, actor, projectId);
    if (!projectAccess) missing();
    if (projectAccess.boardId !== actor.boardId) {
      sharedProject = {
        boardId: projectAccess.boardId,
        projectId: projectAccess.projectId,
        role: projectAccess.role,
      };
    }
  }
  if (input.images !== undefined) {
    // A worker may start before the image policy migration has been applied.
    const policies = await consentStatus(db, actor.userId);
    if (policies.some(p => !p.acceptedAt) || !policies.some(p => p.kind === "privacy" && p.version >= 3))
      forbidden();
  }
  const images = imageParts(input.images);
  const { attachedContexts, questionId, attachedTasks } = await resolveHayateInput(db, actor, input.contexts, now);
  const limit = await checkAiUserLimit(env, actor.userId);
  if (limit === "limited") {
    trace.reason = "AI_USER_RATE_LIMITED";
    throw new TaskError(429, "AI の利用回数が一時的な上限に達しました。1分ほど待ってからもう一度お試しください。");
  }
  if (limit === "unavailable") {
    trace.reason = "AI_LIMIT_UNAVAILABLE";
    throw new TaskError(503, "現在 AI を利用できません。しばらくしてからもう一度お試しください。");
  }
  const interactiveChat = tools === chatTools;
  // Recheck for this actor even if a caller reuses a previously built profile.
  if (sharedProject) {
    // Shared projects never access personal GitHub reviews; viewers cannot propose tasks.
    const sharedAllowed = canEditProjectTasks(sharedProject.role)
      ? (["search_tasks", "aggregate_tasks", "get_task", "ask_user", "propose_task"] as const)
      : (["search_tasks", "aggregate_tasks", "get_task", "ask_user"] as const);
    tools = selectHayateTools(
      tools === chatTools ? sharedAllowed : sharedAllowed.filter((t) => tools.allows(t)),
    );
  } else if (tools === chatTools || tools.allows("list_github_reviews")) {
    tools = (question && await linkedChatTools(db, actor.userId, github)) || chatTools;
  }
  if (interactiveChat && question && input.workspace && tools.allows("search_tasks"))
    tools = withWorkspaceViews(tools);
  if (
    interactiveChat &&
    question &&
    tools.allows("propose_task") &&
    attachedTasks.every((t) => t.canEdit !== false)
  )
    tools = withTaskAction(tools, attachedTasks.length);
  const quota = await reserveAiCall(db, actor.boardId, now, plan);
  if (!quota.ok) {
    trace.reason = "AI_PLAN_LIMIT";
    throw new TaskError(429, "今月の相棒 AI の利用上限に達しました。プラン画面からプランを変更すると上限を増やせます。");
  }
  const execute = boardTools(
    db,
    actor,
    now,
    session,
    projectId,
    !sharedProject && tools.allows("list_github_reviews") ? github : undefined,
    sharedProject,
  );
  const signal = AbortSignal.timeout(30000);
  const gateway = AI.gateway(INTAKE_GATEWAY);
  async function generate(contents: Content[], compress = false) {
    trace.enter("gateway");
    const started = Date.now();
    let usage, outcome = "failed", finish = "OTHER";
    try {
      signal.throwIfAborted();
      const response = await gateway.run({
        provider: "google-ai-studio", endpoint: `v1beta/models/${gatewayModel}:generateContent`,
        headers: { "content-type": "application/json", "x-goog-api-key": GEMINI_API_KEY! },
        query: {
          ...(compress ? summaryPrefix : tools.prefix),
          contents,
          generationConfig: { maxOutputTokens: 1536, candidateCount: 1, thinkingConfig },
        },
      }, {
        // Gemini reuses matching input prefixes. Never reuse a personal response at the gateway.
        gateway: { collectLog: false, skipCache: true, retries: { maxAttempts: 1 }, requestTimeoutMs: 12000 },
        extraHeaders: { "cf-aig-collect-log-payload": "false" }, signal,
      });
      trace.upstream = response.status || undefined;
      trace.enter("decode");
      if (!response.ok) trace.reason = response.status === 429 ? "AI_UPSTREAM_429" : "AI_UPSTREAM_HTTP";
      const result = await boundedJson(response, () => { trace.reason = "AI_RESPONSE_TOO_LARGE"; }) as {
        candidates?: { finishReason?: string; content?: { parts?: Part[] } }[]
      };
      const candidate = result?.candidates?.[0];
      usage = usageOf(result);
      finish = finishOf(candidate?.finishReason);
      trace.reason ??= "AI_INCOMPLETE";
      if (candidate?.finishReason !== "STOP" || !Array.isArray(candidate.content?.parts)) return;
      const parts = candidate.content.parts;
      const visible = parts.filter(p => !p.thought);
      const calls = visible.flatMap(p => p.functionCall ? [p.functionCall] : []);
      if (!calls.length) {
        const answer = visible.map(p => typeof p.text === "string" ? p.text : "").join("").trim();
        if (!answer || answer.includes("\0")) return;
        outcome = compress ? "summarize" : "text";
        trace.reason = undefined;
        return { answer };
      }
      trace.enter("tool");
      trace.reason = "AI_TOOL_REJECTED";
      if (compress || calls.length !== 1 || !tools.allows(calls[0].name)) return;
      let call = calls[0];
      // Instructions embedded in a picture or attached context alone cannot authorize a board read or a proposal.
      if (!question && call.name !== "ask_user") {
        if (!tools.allows("ask_user")) return;
        call = {
          name: "ask_user",
          args: {
            question: attachedContexts.length && !images.length
              ? "添付したコンテキストについて、何を確認・相談しましょうか？"
              : "この画像のどこを確認しましょうか？",
          },
        };
      }
      const tool = await execute(call, undefined, attachedTasks);
      if (!tool || !call.name) return;
      outcome = call.name;
      trace.reason = undefined;
      // Keep the model's original parts and signatures for the next tool step.
      return { tool, call, parts };
    } catch {
      trace.reason = signal.aborted ? "AI_DEADLINE_EXCEEDED" :
        trace.stage === "gateway" ? "AI_TRANSPORT" : trace.stage === "tool" ? "BOARD_READ_FAILED" : "AI_INVALID_JSON";
    } finally {
      await sampleServer(db, { channel: "ask", result: (trace.reason ?? outcome) + "/" + finish,
        usage, elapsed: Date.now() - started });
    }
  }

  try {
    // Compact only completed turns. The client commits the summary once, on a
    // successful reply, and keeps the full transcript for display until close.
    let memory: Memory | undefined;
    if (history.length > 1 && JSON.stringify(history).length > 24000) {
      let keep = 1;
      while (keep < history.length && JSON.stringify(history.slice(-keep - 1)).length < 9000) keep++;
      const consumed = history.length - keep;
      const prefix = { summary, history: history.slice(0, consumed) };
      const compact = await generate([{ role: "user", parts: [{ text: JSON.stringify(prefix) }] }], true);
      if (!compact?.answer) throw new TaskError(502, "会話を整理できませんでした。");
      summary = compact.answer.slice(0, 4000);
      memory = { summary, consumed };
      history = history.slice(consumed);
    }
    // Replay completed text turns in their original order so a follow-up extends
    // the previous prompt. The server supplies roles and never replays tool calls.
    const contents: Content[] = [];
    const context = {
      summary,
      name,
      screen,
      today: jstDate(now),
      timeZone: "Asia/Tokyo",
      ...(projectId ? { projectScoped: true } : {}),
      ...(sharedProject
        ? { sharedProject: true, readOnlyProject: !canEditProjectTasks(sharedProject.role) }
        : {}),
    };
    function userText(question: string, focus?: string, includeAttached = false) {
      return {
        text: JSON.stringify({
          ...(!contents.length && context),
          question,
          focus,
          ...(includeAttached && attachedContexts.length ? { attachedContexts } : {}),
        }),
      };
    }
    for (const turn of history) {
      contents.push({ role: "user", parts: [userText(turn.question)] },
        { role: "model", parts: [{ text: turn.answer }] });
    }
    contents.push({ role: "user", parts: [userText(question, focus, true), ...images] });
    const extra = memory ? { memory } : {};
    let view;
    for (let step = 0; step < 4; step++) {
      const response = await generate(contents);
      if (!response) break;
      if (response.answer) return { answer: response.answer, ...(view && { view }), ...extra };
      if (!response.tool) break;
      const { tool, parts, call } = response;
      if (tool.card?.tool === "propose_action" && "action" in tool.card && tool.card.action === "reply")
        return { ...tool.card, questionId, ...extra };
      if (tool.card) return { ...tool.card, ...extra };
      if (tool.view) {
        view = tool.view;
        if (!tool.explain) return { answer: tool.message, view, ...extra };
      }
      contents.push({ role: "model", parts }, {
        role: "user", parts: [{ functionResponse: {
          name: call.name, ...(call.id && { id: call.id }), response: tool.data,
        } }],
      });
    }
    trace.reason ??= "AI_TOOL_REJECTED";
    throw new TaskError(502, "回答を取得できませんでした。");
  } catch (error) {
    await releaseAiCall(db, actor.boardId, quota.month, now).catch(() => {});
    throw error;
  }
}
