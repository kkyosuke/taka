import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { and, eq } from "drizzle-orm";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { project } from "../../src/server/db/schema/board.ts";
import { liveSession } from "../../src/server/db/schema/live.ts";
import { projectMember } from "../../src/server/db/schema/sharing.ts";
import { task } from "../../src/server/db/schema/task.ts";
import type { GatewayRun } from "../../src/server/intake-runner/gemini-gateway.ts";
import type { LiveGatewayEnv, LiveSocket } from "../../src/server/live/gateway.ts";
import {
  buildLiveSystemInstruction,
  handleLiveWebSocket,
  liveWsPath,
  type LiveRelayEnv,
} from "../../src/server/live/relay.ts";
import {
  consumeLiveSession,
  createLiveSession,
  LIVE_WS_SUBPROTOCOL,
  LIVE_WS_TICKET_PREFIX,
  signLiveTicket,
  verifyLiveTicket,
} from "../../src/server/live/session.ts";
import {
  addGithub,
  beginGithub,
  finishGithub,
  githubConfig,
} from "../../src/server/integrations/github.ts";
import { generateDay, saveSchedule } from "../../src/server/schedules/service.ts";
import { askBoard } from "../../src/server/tasks/ask.ts";
import { resolveHayateInput } from "../../src/server/tasks/hayate-contexts.ts";
import {
  availableTaskActions,
  boardTools,
  isWaitingForStartTime,
  linkedChatTools,
  sanitizeWorkflowForHayate,
  selectHayateTools,
  withLiveReadOnlyWorkspace,
} from "../../src/server/tasks/hayate-tools.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { recordEvent, saveRequest } from "../../src/server/tasks/service.ts";
import { hayateGroups } from "../../src/shared/hayate-groups.ts";
import { hayate } from "../../src/ui/companions.ts";

const fakeSecret = "s".repeat(32);
const fakeAig = "test-aig-" + "2".repeat(12);
const fakeKey = "test-key-" + "2".repeat(12);

const liveEnv: LiveGatewayEnv = {
  TAKA_STAGE: "dev",
  INTAKE_GATEWAY: "taka-intake-dev",
  CLOUDFLARE_ACCOUNT_ID: "c".repeat(32),
  AI_GATEWAY_TOKEN: fakeAig,
  GEMINI_API_KEY: fakeKey,
  AI_LIMIT: { limit: async () => ({ success: true }) },
};

async function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,name TEXT); INSERT INTO user VALUES ('owner','owner@example.test','Owner'),('editor','editor@example.test','Editor'),('viewer','viewer@example.test','Viewer')",
  );
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = await resolveActor(db, null, async () => "owner");
  const editor = await resolveActor(db, null, async () => "editor");
  const viewer = await resolveActor(db, null, async () => "viewer");
  return { db, owner, editor, viewer, sqlite };
}

type FakeSocket = LiveSocket & {
  sent: Record<string, unknown>[];
  closed: boolean;
  accept(): void;
  emitMessage(data: unknown): void;
  emitClose(code?: number): void;
  emitError(): void;
};

function makeFakeSocket(): FakeSocket {
  const listeners = {
    message: [] as ((ev: { data: string }) => void)[],
    close: [] as ((ev: { code?: number; reason?: string }) => void)[],
    error: [] as (() => void)[],
  };
  return {
    binaryType: "blob",
    sent: [],
    closed: false,
    accept() {},
    send(data: string) {
      this.sent.push(JSON.parse(data) as Record<string, unknown>);
    },
    close() {
      this.closed = true;
    },
    addEventListener(type: "message" | "close" | "error", listener: (ev: never) => void) {
      listeners[type].push(listener as never);
    },
    emitMessage(data: unknown) {
      const payload = typeof data === "string" ? data : JSON.stringify(data);
      for (const fn of listeners.message.slice()) fn({ data: payload });
    },
    emitClose(code = 1000) {
      for (const fn of listeners.close.slice()) fn({ code });
    },
    emitError() {
      for (const fn of listeners.error.slice()) fn();
    },
  };
}

function provider(parts: object[]) {
  const queries: string[] = [];
  const run: GatewayRun = async (request) => {
    queries.push(JSON.stringify(request.query));
    return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [parts.shift()] } }],
    });
  };
  return {
    queries,
    env: {
      TAKA_STAGE: "dev",
      INTAKE_GATEWAY: "taka-intake-dev",
      GEMINI_API_KEY: "test",
      AI_LIMIT: { limit: async () => ({ success: true }) },
      AI: { gateway: () => ({ run }) },
    },
  };
}

async function addMember(
  db: ReturnType<typeof localDatabase>,
  boardId: string,
  projectId: string,
  userId: string,
  role: "admin" | "editor" | "viewer",
) {
  const now = new Date();
  await db.insert(projectMember).values({
    boardId,
    projectId,
    userId,
    role,
    invitedBy: "owner",
    joinedAt: now,
    updatedAt: now,
  });
}

test("hayateGroups: 今日の定期タスクは stepStartAt を含め、判断待ちは閲覧専用・停止・返信不可・中止を除外する", () => {
  const today = "2027-06-10";
  const stepToday = new Date("2027-06-10T01:00:00Z"); // 10:00 JST
  const stepTomorrow = new Date("2027-06-11T01:00:00Z");
  const groups = hayateGroups({
    today,
    tasks: [
      { id: "step-today", status: "pending", stepStartAt: stepToday },
      { id: "step-tomorrow", status: "pending", stepStartAt: stepTomorrow },
      { id: "q-ok", status: "waiting_for_input", latestKind: "question" },
      { id: "q-readonly", status: "waiting_for_input", latestKind: "question", canEdit: false },
      { id: "q-paused", status: "waiting_for_input", latestKind: "question", paused: true },
      { id: "q-noreply", status: "waiting_for_input", latestKind: "question", canReply: false },
      { id: "q-cancelled", status: "cancelled", latestKind: "question", pendingProposal: true },
      { id: "p-ok", status: "in_progress", pendingProposal: true },
      { id: "p-readonly", status: "in_progress", pendingProposal: true, canEdit: false },
    ],
  });
  assert.deepEqual(
    groups["今日の定期タスク"].map((t) => t.id),
    ["step-today"],
  );
  assert.deepEqual(
    groups["判断待ち"].map((t) => t.id),
    ["q-ok", "p-ok"],
  );
});

test("hayate-tools: date=scheduled、待機/ワークフロー/依存メタ、および Chat/Live の availableTaskActions 検証", async (t) => {
  const { db, owner } = await fixture(t);
  const agentRes = await manage(db, owner, ["agents"], "POST", { name: "WorkerA" });
  assert.ok("id" in agentRes);
  const agent = agentRes;
  const agentActor = { boardId: owner.boardId, agentId: agent.id };
  const proj = await saveProject(db, owner, { name: "定期運用", color: "#205bda" });

  // 2027-06-10 19:00 JST = 2027-06-10T10:00:00Z
  const runAt = new Date("2027-06-10T10:00:00Z");
  const sched = await saveSchedule(
    db,
    agentActor,
    {
      title: "夜次レポート",
      brief: { goal: "翌朝までに配信", work: "集計と送信", done: "送信完了" },
      project_id: proj.id,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 19, minute: 0 },
      workflow: {
        overlap: "parallel",
        depends_on: [],
        steps: ["下書き作成", "翌朝配信"],
        step_agent_ids: [null, null],
        step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
      },
    },
    new Date("2027-06-10T09:00:00Z"),
  );
  await generateDay(db, "2027-06-10", runAt);
  const allRows = await db.select().from(task).where(eq(task.boardId, owner.boardId));
  const parent = allRows.find((r) => r.scheduleId === sched.id)!;
  assert.ok(parent);
  await recordEvent(db, agentActor, parent.id, "claim", { assignedOnly: false }, undefined, runAt);
  const afterParentClaim = await db.select().from(task).where(eq(task.boardId, owner.boardId));
  const step1 = afterParentClaim.find((r) => r.parentId === parent.id && r.flowStep === 0)!;
  assert.ok(step1);

  // Claim and complete step 1 so step 2 is spawned with next-day 09:00 JST stepStartAt
  await recordEvent(db, agentActor, step1.id, "claim", { assignedOnly: false }, undefined, runAt);
  await recordEvent(
    db,
    agentActor,
    step1.id,
    "complete",
    { version: 1, message: "下書き完了" },
    undefined,
    runAt,
  );
  const rowsAfter = await db.select().from(task).where(eq(task.boardId, owner.boardId));
  const step2 = rowsAfter.find((r) => r.parentId === parent.id && r.flowStep === 1)!;
  assert.ok(step2?.stepStartAt);

  // Also create a cancelled scheduled task to verify date="scheduled" excludes cancelled.
  const cancelledTask = await saveRequest(db, owner, {
    title: "中止予定タスク",
    projectId: proj.id,
    requestId: crypto.randomUUID(),
  });
  await db
    .update(task)
    .set({ cancelledAt: new Date("2027-06-10T10:30:00Z"), stepStartAt: step2.stepStartAt })
    .where(eq(task.id, cancelledTask.id));

  const nowBeforeStep2 = new Date("2027-06-10T11:00:00Z"); // 20:00 JST on 06-10
  const runTools = boardTools(db, owner, nowBeforeStep2);

  // 1) date="scheduled" finds step2 on 2027-06-11 JST and excludes cancelledTask
  const scheduledTomorrow = await runTools({
    name: "search_tasks",
    args: { date: "scheduled", from: "2027-06-11", until: "2027-06-12" },
  });
  assert.equal(scheduledTomorrow?.view?.total, 1);
  assert.equal(scheduledTomorrow?.view?.items[0]?.id, step2.id);
  assert.equal(scheduledTomorrow?.view?.items[0]?.waitingForStartTime, true);
  assert.ok(scheduledTomorrow?.view?.items[0]?.stepStartAt);

  // 2) get_task on parent includes sanitized workflow (no raw IDs), childNumbers, taskOrigin="schedule"
  const parentSearch = await runTools({ name: "search_tasks", args: { keyword: "夜次レポート" } });
  const parentItem = parentSearch?.view?.items.find((i) => i.id === parent.id);
  assert.ok(parentItem);
  const parentDetail = await runTools({ name: "get_task", args: { number: parentItem.number } });
  const parentData = parentDetail?.data as {
    found: boolean;
    task: {
      taskOrigin: string;
      workflow?: { overlap: string; steps: string[]; stepStarts?: unknown[] };
      childNumbers?: number[];
    };
  };
  assert.equal(parentData.found, true);
  assert.equal(parentData.task.taskOrigin, "schedule");
  assert.deepEqual(parentData.task.workflow?.steps, ["下書き作成", "翌朝配信"]);
  assert.equal(parentData.task.workflow?.stepStarts?.length, 2);
  assert.equal(JSON.stringify(parentData.task.workflow).includes(agent.id), false);
  assert.equal(parentData.task.childNumbers?.length, 2);

  // 3) get_task on step2 includes flowStep=1, taskOrigin="workflow_step", parentNumber, waitingForStartTime=true
  const step2Item = scheduledTomorrow!.view!.items[0]!;
  const step2Detail = await runTools({ name: "get_task", args: { number: step2Item.number } });
  const step2Data = step2Detail?.data as {
    found: boolean;
    task: {
      taskOrigin: string;
      flowStep: number;
      parentNumber: number;
      waitingForStartTime: boolean;
    };
  };
  assert.equal(step2Data.task.taskOrigin, "workflow_step");
  assert.equal(step2Data.task.flowStep, 1);
  assert.equal(step2Data.task.parentNumber, parentItem.number);
  assert.equal(step2Data.task.waitingForStartTime, true);

  // 4) Live propose_action rejects unavailable action (child on future stepStartAt, pause on pending)
  const badChildLive = await runTools(
    { name: "propose_action", args: { action: "child" } },
    { taskIds: [step2.id] },
  );
  assert.deepEqual(badChildLive?.data, { error: "action_unavailable" });
  const badPauseLive = await runTools(
    { name: "propose_action", args: { action: "pause" } },
    { taskIds: [step2.id] },
  );
  assert.deepEqual(badPauseLive?.data, { error: "action_unavailable" });

  // 5) Chat resolveHayateInput & askBoard: returns rich context + blocks invalid actions
  const resolved = await resolveHayateInput(
    db,
    owner,
    [{ kind: "task", taskId: step2.id }],
    nowBeforeStep2,
  );
  assert.equal(resolved.attachedTasks.length, 1);
  const ctx = resolved.attachedContexts[0];
  assert.equal(ctx?.kind, "task");
  if (ctx?.kind === "task") {
    assert.equal(ctx.taskOrigin, "workflow_step");
    assert.equal(ctx.flowStep, 1);
    assert.equal(ctx.waitingForStartTime, true);
    assert.equal(ctx.parentNumber, parentItem.number);
  }

  // Chat rejects propose_action(child) on future stepStartAt task
  const chatRes = await runTools(
    { name: "propose_action", args: { action: "child" } },
    undefined,
    resolved.attachedTasks,
  );
  assert.equal(chatRes, undefined);

  // Direct helper boundary checks
  assert.equal(
    isWaitingForStartTime({ status: "pending", scheduledAt: null, stepStartAt: step2.stepStartAt }, nowBeforeStep2),
    true,
  );
  assert.equal(
    isWaitingForStartTime({ status: "pending", scheduledAt: null, stepStartAt: step2.stepStartAt }, step2.stepStartAt),
    false,
  );
  assert.equal(
    sanitizeWorkflowForHayate({
      overlap: "parallel",
      steps: ["A"],
      step_agents: ["secret-agent-id"],
      depends_on: ["secret-task-id"],
      step_starts: [null],
    })?.steps[0],
    "A",
  );
  assert.equal(
    JSON.stringify(
      sanitizeWorkflowForHayate({
        overlap: "parallel",
        steps: ["A"],
        step_agents: ["secret-agent-id"],
        depends_on: ["secret-task-id"],
      }),
    ).includes("secret-"),
    false,
  );
  assert.equal(
    availableTaskActions(
      {
        status: "pending",
        canEdit: true,
        canReply: true,
        requestUpdatedAt: new Date(),
        latestKind: null,
        paused: false,
        assignedToOwner: false,
        scheduleId: null,
        stepStartAt: step2.stepStartAt,
      },
      nowBeforeStep2,
    ).includes("child"),
    false,
  );
  assert.equal(
    availableTaskActions(
      {
        status: "pending",
        canEdit: true,
        canReply: true,
        requestUpdatedAt: new Date(),
        latestKind: null,
        paused: false,
        assignedToOwner: false,
        scheduleId: null,
        stepStartAt: step2.stepStartAt,
      },
      step2.stepStartAt,
    ).includes("child"),
    true,
  );
});

test("hayate-contexts & askBoard: 共有プロジェクトの閲覧者タスクでは propose_action を無効化し他プロジェクト番号を漏らさない", async (t) => {
  const { db, owner, viewer } = await fixture(t);
  const sharedProj = await saveProject(db, owner, { name: "共有プロジェクト", color: "#205bda" });
  const privateProj = await saveProject(db, owner, { name: "非公開プロジェクト", color: "#0b7285" });
  await addMember(db, owner.boardId, sharedProj.id, "viewer", "viewer");

  const privateBlocker = await saveRequest(db, owner, {
    title: "非公開の前提作業",
    projectId: privateProj.id,
    requestId: crypto.randomUUID(),
  });
  const sharedTask = await saveRequest(db, owner, {
    title: "共有タスク",
    projectId: sharedProj.id,
    dependencyIds: [privateBlocker.id],
    requestId: crypto.randomUUID(),
  });

  const resolved = await resolveHayateInput(db, viewer, [{ kind: "task", taskId: sharedTask.id }]);
  assert.equal(resolved.attachedTasks.length, 1);
  assert.equal(resolved.attachedTasks[0]?.canEdit, false);
  const ctx = resolved.attachedContexts[0];
  assert.equal(ctx?.kind, "task");
  if (ctx?.kind === "task") {
    assert.equal(ctx.blockedByCount, 1);
    assert.equal(ctx.blockedByNumbers, undefined);
  }

  // askBoard with viewer-only shared task attached does NOT expose propose_action
  const { queries, env } = provider([{ text: "閲覧権限のみのため確認しました。" }]);
  const reply = await askBoard(
    db,
    viewer,
    {
      question: "担当を変えて",
      consent: true,
      boardId: viewer.boardId,
      contexts: [{ kind: "task", taskId: sharedTask.id }],
    },
    env,
  );
  assert.ok("answer" in reply);
  assert.equal(queries[0]?.includes("propose_action"), false);
});

test("Live Voice 共有プロジェクト: editor/viewer のセッション作成・チケット検証・権限降格・退出シナリオ", async (t) => {
  const { db, owner, editor, viewer } = await fixture(t);
  const sharedProj = await saveProject(db, owner, { name: "共有ライブ案件", color: "#205bda" });
  await addMember(db, owner.boardId, sharedProj.id, "editor", "editor");
  await addMember(db, owner.boardId, sharedProj.id, "viewer", "viewer");
  const sharedTask = await saveRequest(db, owner, {
    title: "共有プロジェクトの確認タスク",
    projectId: sharedProj.id,
    requestId: crypto.randomUUID(),
  });
  await saveRequest(db, owner, {
    title: "オーナー個人の秘密タスク",
    requestId: crypto.randomUUID(),
  });

  // 1) Ticket verification rejects tampered shared project tickets
  const baseTicket = {
    sid: "s1",
    uid: "editor",
    bid: editor.boardId,
    cid: hayate.id,
    vp: hayate.voice.preset,
    pid: sharedProj.id,
    sbid: owner.boardId,
    srole: "editor" as const,
    gh: false,
    dur: 60,
    exp: Date.now() + 10_000,
  };
  assert.ok(verifyLiveTicket(signLiveTicket(baseTicket, fakeSecret), fakeSecret));
  assert.equal(
    verifyLiveTicket(signLiveTicket({ ...baseTicket, pid: undefined }, fakeSecret), fakeSecret),
    undefined,
  );
  assert.equal(
    verifyLiveTicket(signLiveTicket({ ...baseTicket, sbid: editor.boardId }, fakeSecret), fakeSecret),
    undefined,
  );
  assert.equal(
    verifyLiveTicket(signLiveTicket({ ...baseTicket, gh: true }, fakeSecret), fakeSecret),
    undefined,
  );
  assert.equal(
    verifyLiveTicket(
      signLiveTicket({ ...baseTicket, srole: "owner" as unknown as "editor" }, fakeSecret),
      fakeSecret,
    ),
    undefined,
  );

  // 2) Viewer (even with GitHub linked) gets gh=false and read-only workspace tools on shared project
  const ghCfg = githubConfig({
    BETTER_AUTH_URL: "https://taka.example.test",
    BETTER_AUTH_SECRET: "local".repeat(10),
    TAKA_GITHUB_CLIENT_ID: "demo-client",
    TAKA_GITHUB_CLIENT_SECRET: "example".repeat(4),
    TAKA_GITHUB_APP_SLUG: "demo",
  })!;
  await addGithub(db, "viewer");
  const ghSession = { userId: "viewer", sessionId: "gh-s1" };
  const authUrl = new URL((await beginGithub(db, ghCfg, ghSession))!);
  authUrl.searchParams.set("code", "sample");
  assert.equal(
    await finishGithub(db, ghCfg, ghSession, authUrl.searchParams, async (input) =>
      Response.json(String(input).endsWith("/user") ? { id: 99, login: "viewer-gh" } : { access_token: "viewer-tok" }),
    ),
    "connected",
  );
  const viewerGh = { config: ghCfg };
  assert.ok(await linkedChatTools(db, "viewer", viewerGh));
  const viewerGrant = await createLiveSession(
    db,
    viewer,
    { consent: true, boardId: viewer.boardId, projectId: sharedProj.id, workspace: true },
    liveEnv,
    fakeSecret,
    undefined,
    viewerGh,
  );
  const verifiedViewer = verifyLiveTicket(viewerGrant.ticket, fakeSecret);
  assert.equal(verifiedViewer?.sbid, owner.boardId);
  assert.equal(verifiedViewer?.srole, "viewer");
  assert.equal(verifiedViewer?.gh, false);

  const viewerUpstream = makeFakeSocket();
  const viewerClient = makeFakeSocket();
  const viewerServer = makeFakeSocket();
  const relayEnv: LiveRelayEnv = {
    ...liveEnv,
    BETTER_AUTH_SECRET: fakeSecret,
    BETTER_AUTH_URL: "https://taka.example.test",
    WEB_LIMIT: { limit: async () => ({ success: true }) },
  };
  const viewerReq = new Request(`https://taka.example.test${liveWsPath}`, {
    method: "GET",
    headers: {
      upgrade: "websocket",
      origin: "https://taka.example.test",
      "CF-Connecting-IP": "127.0.0.1",
      "sec-websocket-protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}${viewerGrant.ticket}`,
    },
  });
  const viewerRes = await handleLiveWebSocket(viewerReq, relayEnv, {
    createDb: () => db,
    connect: async () => viewerUpstream,
    createPair: () => ({ 0: viewerClient, 1: viewerServer }),
    createUpgradeResponse: () => new Response("ok", { status: 200 }),
  });
  assert.equal(viewerRes.status, 200);
  const setupMsg = viewerUpstream.sent[0] as {
    setup: {
      systemInstruction: { parts: { text: string }[] };
      tools: { functionDeclarations: { name: string }[] }[];
    };
  };
  const viewerToolNames = setupMsg.setup.tools[0]!.functionDeclarations.map((d) => d.name);
  assert.ok(viewerToolNames.includes("search_tasks"));
  assert.ok(viewerToolNames.includes("show_task"));
  assert.ok(viewerToolNames.includes("get_selected_tasks"));
  assert.equal(viewerToolNames.includes("propose_task"), false);
  assert.equal(viewerToolNames.includes("propose_action"), false);
  assert.equal(viewerToolNames.includes("propose_bulk"), false);
  assert.equal(viewerToolNames.includes("list_github_reviews"), false);
  assert.match(setupMsg.setup.systemInstruction.parts[0]!.text, /閲覧権限/);

  // Viewer searches tasks -> sees ONLY shared project task, NOT owner's private task
  viewerUpstream.emitMessage({ setupComplete: {} });
  viewerUpstream.emitMessage({
    toolCall: { functionCalls: [{ id: "c1", name: "search_tasks", args: {} }] },
  });
  await new Promise((r) => setTimeout(r, 40));
  const viewerToolResp = viewerUpstream.sent.find((m) => "toolResponse" in m) as {
    toolResponse: { functionResponses: { response: { total: number; items: { title: string }[] } }[] };
  };
  assert.equal(viewerToolResp.toolResponse.functionResponses[0]?.response.total, 1);
  assert.equal(
    viewerToolResp.toolResponse.functionResponses[0]?.response.items[0]?.title,
    "共有プロジェクトの確認タスク",
  );
  viewerServer.emitClose(1000);
  await new Promise((r) => setTimeout(r, 20));

  // 3) Editor starts Live Voice, then gets downgraded mid-session -> propose_task blocked; then removed -> search blocked
  const editorGrant = await createLiveSession(
    db,
    editor,
    { consent: true, boardId: editor.boardId, projectId: sharedProj.id, workspace: true },
    liveEnv,
    fakeSecret,
  );
  const editorUpstream = makeFakeSocket();
  const editorClient = makeFakeSocket();
  const editorServer = makeFakeSocket();
  const editorReq = new Request(`https://taka.example.test${liveWsPath}`, {
    method: "GET",
    headers: {
      upgrade: "websocket",
      origin: "https://taka.example.test",
      "CF-Connecting-IP": "127.0.0.1",
      "sec-websocket-protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}${editorGrant.ticket}`,
    },
  });
  const editorRes = await handleLiveWebSocket(editorReq, relayEnv, {
    createDb: () => db,
    connect: async () => editorUpstream,
    createPair: () => ({ 0: editorClient, 1: editorServer }),
    createUpgradeResponse: () => new Response("ok", { status: 200 }),
  });
  assert.equal(editorRes.status, 200);
  const editorSetup = editorUpstream.sent[0] as {
    setup: { tools: { functionDeclarations: { name: string }[] }[] };
  };
  const editorTools = editorSetup.setup.tools[0]!.functionDeclarations.map((d) => d.name);
  assert.ok(editorTools.includes("propose_task"));
  assert.ok(editorTools.includes("propose_action"));
  assert.equal(editorTools.includes("list_github_reviews"), false);

  editorUpstream.emitMessage({ setupComplete: {} });
  // Downgrade editor -> viewer mid-session
  await db
    .update(projectMember)
    .set({ role: "viewer" })
    .where(and(eq(projectMember.projectId, sharedProj.id), eq(projectMember.userId, "editor")));
  editorUpstream.emitMessage({
    toolCall: {
      functionCalls: [{ id: "e1", name: "propose_task", args: { title: "新規案", description: "詳細" } }],
    },
  });
  await new Promise((r) => setTimeout(r, 40));
  const downgradeResp = editorUpstream.sent.find(
    (m) =>
      "toolResponse" in m &&
      (m.toolResponse as { functionResponses: { id: string }[] }).functionResponses[0]?.id === "e1",
  ) as { toolResponse: { functionResponses: { response: { error?: string } }[] } };
  assert.equal(downgradeResp.toolResponse.functionResponses[0]?.response.error, "action_unavailable");

  // Remove editor from project mid-session
  await db
    .delete(projectMember)
    .where(and(eq(projectMember.projectId, sharedProj.id), eq(projectMember.userId, "editor")));
  editorUpstream.emitMessage({
    toolCall: { functionCalls: [{ id: "e2", name: "search_tasks", args: {} }] },
  });
  await new Promise((r) => setTimeout(r, 40));
  const removedResp = editorUpstream.sent.find(
    (m) =>
      "toolResponse" in m &&
      (m.toolResponse as { functionResponses: { id: string }[] }).functionResponses[0]?.id === "e2",
  ) as { toolResponse: { functionResponses: { response: { error?: string } }[] } };
  assert.equal(removedResp.toolResponse.functionResponses[0]?.response.error, "project_unavailable");
  editorServer.emitClose(1000);
  await new Promise((r) => setTimeout(r, 20));

  // 4) Revocation between ticket issuance and WebSocket connect -> 404 PROJECT_NOT_FOUND & session settled
  await addMember(db, owner.boardId, sharedProj.id, "editor", "editor");
  const revokeGrant = await createLiveSession(
    db,
    editor,
    { consent: true, boardId: editor.boardId, projectId: sharedProj.id },
    liveEnv,
    fakeSecret,
  );
  const revokeTicket = verifyLiveTicket(revokeGrant.ticket, fakeSecret)!;
  await db
    .delete(projectMember)
    .where(and(eq(projectMember.projectId, sharedProj.id), eq(projectMember.userId, "editor")));
  const consumeRevoked = await consumeLiveSession(db, revokeTicket, 60_000);
  assert.deepEqual(consumeRevoked, { ok: false, reason: "project_unavailable" });
  const [settledRow] = await db
    .select({ actualSeconds: liveSession.actualSeconds })
    .from(liveSession)
    .where(eq(liveSession.id, revokeGrant.sessionId));
  assert.equal(settledRow?.actualSeconds, 0);

  // Also check archived shared project fails cleanly
  await addMember(db, owner.boardId, sharedProj.id, "editor", "editor");
  const archGrant = await createLiveSession(
    db,
    editor,
    { consent: true, boardId: editor.boardId, projectId: sharedProj.id },
    liveEnv,
    fakeSecret,
  );
  await db.update(project).set({ archivedAt: new Date() }).where(eq(project.id, sharedProj.id));
  const archRes = await handleLiveWebSocket(
    new Request(`https://taka.example.test${liveWsPath}`, {
      method: "GET",
      headers: {
        upgrade: "websocket",
        origin: "https://taka.example.test",
        "CF-Connecting-IP": "127.0.0.1",
        "sec-websocket-protocol": `${LIVE_WS_SUBPROTOCOL}, ${LIVE_WS_TICKET_PREFIX}${archGrant.ticket}`,
      },
    }),
    relayEnv,
    {
      createDb: () => db,
      connect: async () => makeFakeSocket(),
      createPair: () => ({ 0: makeFakeSocket(), 1: makeFakeSocket() }),
    },
  );
  assert.equal(archRes.status, 404);

  // Helper unit checks
  const roProfile = withLiveReadOnlyWorkspace(selectHayateTools(["search_tasks", "get_task"]));
  assert.equal(roProfile.allows("show_task"), true);
  assert.equal(roProfile.allows("get_selected_tasks"), true);
  assert.equal(roProfile.allows("propose_action"), false);
  assert.equal(roProfile.allows("propose_bulk"), false);
  const sysText = buildLiveSystemInstruction(hayate, { sharedProject: true, readOnlyProject: true });
  assert.match(sysText, /共有プロジェクト/);
  assert.match(sysText, /閲覧権限/);
  void sharedTask;
});

test("ハヤテの編集案は選択内で番号が一意のときだけ開き、許可した変更だけを引き継ぐ", () => {
  const src = readFileSync("public/live/hayate-actions.js", "utf8");
  const { hayateActionTarget, hayateEditSuggestion } = runInNewContext(
    `${src}\n({ hayateActionTarget, hayateEditSuggestion })`,
  );
  const items = [{ number: 1 }, { number: 2 }];
  const edit = { action: "edit", number: 2, title: "確認", dueOn: null, projectId: "other" };
  assert.equal(hayateActionTarget(items, edit), items[1]);
  assert.equal(hayateActionTarget(items, { action: "edit" }), null);
  assert.equal(hayateActionTarget([items[0]], edit), null);
  assert.equal(hayateActionTarget([...items, { number: 2 }], edit), null);
  assert.equal(hayateActionTarget(items, { action: "pause", number: 2 }), null);
  const suggestion = hayateEditSuggestion(edit, 2);
  assert.deepEqual({ ...suggestion.changes }, { title: "確認", dueOn: null });
  assert.ok(suggestion.lines.includes("期限　解除"));
  assert.equal(hayateEditSuggestion({ action: "edit" }, 2), undefined);
  assert.equal(hayateEditSuggestion({ action: "edit", fromLookup:true }, 2).heading, "日付・依頼を編集");
  assert.equal(hayateEditSuggestion({ tool:"propose_action", action:"edit" }, 2).heading, "日付・依頼を編集");
  assert.equal(hayateEditSuggestion({ action: "pause", title: "確認" }, 2), undefined);
});

test("確定の依頼と、未確定の説明や通常の相談を区別する", () => {
  const src = readFileSync("public/live/hayate-actions.js", "utf8");
  const asks = runInNewContext(src + "\nhayateRequestsConfirmation");
  for (const text of ["画面から確定をお願いします。", "確定して下さい", "「変更を確定」を押してください", "確定ボタンをタップしてね"]) {
    assert.equal(asks(text), true, text);
  }
  for (const text of ["会場は未確定です。", "確定していません。", "確定する必要はありません。", "開始と期限が未設定です。"]) {
    assert.equal(asks(text), false, text);
  }
});

test("日程の入力途中は空欄と区別し、作業内容の変更は表示した範囲に限る", () => {
  const src = readFileSync("public/live/requests.js", "utf8");
  const { validateRequestStartInputs, mergeRequestDescription } = runInNewContext(
    src + "\n({ validateRequestStartInputs, mergeRequestDescription })",
    { window: { takaTaskStart: { compose: () => ({value:null}), parse: () => null, validateAgainstDueOn: () => null } } },
  );
  const blank = { value:"", validity:{ valid:true } };
  const partial = { value:"", validity:{ valid:false } };
  const fields = { startDate:blank, startTime:blank, dueOn:blank };
  assert.equal(validateRequestStartInputs(fields).error, null);
  for (const key of Object.keys(fields)) {
    const result = validateRequestStartInputs({ ...fields, [key]:partial });
    assert.ok(result.error);
    assert.equal(result.focusEl, partial);
  }
  assert.equal(mergeRequestDescription("前の文章", "新しい文章"), "新しい文章");
  assert.equal(mergeRequestDescription("掲載\n📅末尾", "追記済み", 2), "追記済み\n📅末尾");
  assert.equal(mergeRequestDescription("先頭と末尾", "", 3), "末尾");
});

test("クライアント純粋関数: hayateTaskStatus・hayateAvailableActions・hayateDayItems・hayateDayDelayedChildren", () => {
  const reasonsSrc = readFileSync("public/live/reasons.js", "utf8");
  const contextsSrc = readFileSync("public/live/hayate-contexts.js", "utf8");
  const actionsSrc = readFileSync("public/live/hayate-actions.js", "utf8");
  const viewsSrc = readFileSync("public/live/hayate-views.js", "utf8");

  const statusLabels = {
    pending: "未着手",
    in_progress: "進行中",
    waiting_for_input: "確認待ち",
    completed: "完了",
    cancelled: "中止",
  };
  const awaitsAgentResume = (t: { status: string; latestKind?: string }) =>
    t.status === "waiting_for_input" && t.latestKind === "reply";

  const { hayateTaskStatus, hayateContextFromTask } = runInNewContext(
    `${reasonsSrc}\n${contextsSrc}\n({ hayateTaskStatus, hayateContextFromTask })`,
    { statusLabels, awaitsAgentResume },
  );

  const now = Date.parse("2027-06-10T10:00:00Z");
  assert.equal(
    hayateTaskStatus({ status: "pending", stepStartAt: "2027-06-11T00:00:00Z" }, now),
    "開始時刻待ち",
  );
  assert.equal(
    hayateTaskStatus({ status: "pending", hasPrivateBlocker: true }, now),
    "先行タスク待ち",
  );
  assert.equal(
    hayateTaskStatus({ status: "pending", blockedBy: ["a", "b"] }, now),
    "先行タスク待ち 2件",
  );
  assert.equal(
    hayateTaskStatus({ status: "in_progress", paused: true, stalled: true }, now),
    "一時停止中",
  );
  assert.equal(
    hayateTaskStatus({ status: "in_progress", stalled: true }, now),
    "報告遅れ",
  );
  assert.equal(
    hayateTaskStatus({ status: "waiting_for_input", latestKind: "reply", resumeOverdue: true }, now),
    "再開が遅れています",
  );
  assert.equal(
    hayateTaskStatus({ status: "waiting_for_input", latestKind: "reply" }, now),
    "AIの再開待ち",
  );

  // Standalone fallback (when reasons.js waitingReason is not loaded) must still classify blockers & start waits
  const { hayateTaskStatus: standaloneHayateTaskStatus } = runInNewContext(
    `${contextsSrc}\n({ hayateTaskStatus })`,
    { statusLabels, awaitsAgentResume },
  );
  assert.equal(
    standaloneHayateTaskStatus({ status: "pending", hasPrivateBlocker: true }, now),
    "先行タスク待ち",
  );
  assert.equal(
    standaloneHayateTaskStatus({ status: "pending", blockedBy: ["a"] }, now),
    "先行タスク待ち 1件",
  );
  assert.equal(
    standaloneHayateTaskStatus({ status: "pending", stepStartAt: "2027-06-11T00:00:00Z" }, now),
    "開始時刻待ち",
  );
  assert.equal(
    standaloneHayateTaskStatus({ status: "in_progress", hasPrivateBlocker: true }, now),
    "進行中",
  );

  const ctx = hayateContextFromTask({
    id: "t1",
    number: 12,
    title: "翌朝工程",
    status: "pending",
    stepStartAt: "2027-06-11T00:00:00Z",
    hasPrivateBlocker: true,
    stalled: false,
    assignedToOwner: false,
  });
  assert.equal(ctx.stepStartAt, "2027-06-11T00:00:00Z");
  assert.equal(ctx.hasPrivateBlocker, true);

  // hayateAvailableActions blocks child on future stepStartAt and allows once reached
  const hayateAvailableActions = runInNewContext(`${actionsSrc}\nhayateAvailableActions`);
  assert.equal(
    hayateAvailableActions({ status: "pending", stepStartAt: "2027-06-11T00:00:00Z" }, now).includes("child"),
    false,
  );
  assert.equal(
    hayateAvailableActions({ status: "pending", stepStartAt: "2027-06-10T09:00:00Z" }, now).includes("child"),
    true,
  );

  // hayateDayItems uses item.projectId fallback and hayateDayDelayedChildren filters by JST date + project
  const { hayateDayItems, hayateDayDelayedChildren } = runInNewContext(
    `${viewsSrc}\n({ hayateDayItems, hayateDayDelayedChildren })`,
  );
  const directItems = hayateDayItems(
    { days: { "2027-06-11": [{ scheduleId: "deleted", projectId: "p1" }, { scheduleId: "other", projectId: "p2" }] } },
    "2027-06-11",
    new Map(),
    "p1",
  );
  assert.equal(directItems.length, 1);
  assert.equal(directItems[0].scheduleId, "deleted");

  const delayed = hayateDayDelayedChildren(
    [
      { id: "c1", number: 5, title: "朝9時工程", status: "pending", projectId: "p1", stepStartAt: "2027-06-11T00:00:00Z" },
      { id: "c2", number: 6, title: "朝7時工程", status: "pending", projectId: "p1", stepStartAt: "2027-06-10T22:00:00Z" }, // 2027-06-11 07:00 JST
      { id: "c3", number: 7, title: "別プロジェクト", status: "pending", projectId: "p2", stepStartAt: "2027-06-11T00:00:00Z" },
      { id: "c4", number: 8, title: "進行中", status: "in_progress", projectId: "p1", stepStartAt: "2027-06-11T00:00:00Z" },
      { id: "c5", number: 9, title: "重複除外", status: "pending", projectId: "p1", stepStartAt: "2027-06-11T01:00:00Z" },
    ],
    "2027-06-11",
    "p1",
    new Set(["c5"]),
  );
  assert.deepEqual(
    Array.from(delayed, (r: { task: { id: string }; time: string }) => [r.task.id, r.time]),
    [
      ["c2", "07:00"],
      ["c1", "09:00"],
    ],
  );
});

test("hayate-live.js: サーバーからの closed 通知で ended 状態と終了理由を表示し、直後の ws close で上書きしない", async () => {
  const liveSrc = readFileSync("public/live/hayate-live.js", "utf8");
  const states: string[] = [];
  type FakeWsHandle = {
    emit(type: string, ev: unknown): void;
  };
  const createdSockets: FakeWsHandle[] = [];
  type MockChild = {
    textContent: string;
    hidden: boolean;
    onclick: unknown;
    focus(): void;
    replaceChildren(): void;
    append(): void;
    querySelector(): MockChild;
  };
  const stageChildren: Record<string, MockChild> = {};
  function makeChild(): MockChild {
    return {
      textContent: "",
      hidden: false,
      onclick: null,
      focus() {},
      replaceChildren() {},
      append() {},
      querySelector() {
        return makeChild();
      },
    };
  }
  const stageEl = {
    className: "",
    hidden: true,
    dataset: {} as Record<string, string>,
    innerHTML: "",
    setAttribute() {},
    querySelector(sel: string) {
      return (stageChildren[sel] ??= makeChild());
    },
  };
  const formEl = {
    before() {},
  };
  const dialogEl = {
    open: true,
    dataset: {} as Record<string, string>,
    querySelector(sel: string) {
      return sel === "form" ? formEl : null;
    },
    close() {
      this.open = false;
    },
  };
  class FakeBrowserWS {
    static OPEN = 1;
    readyState = 1;
    listeners: Record<string, ((ev: unknown) => void)[]> = { message: [], error: [], close: [] };
    constructor() {
      createdSockets.push({
        emit: (type: string, ev: unknown) => this.emit(type, ev),
      });
    }
    addEventListener(type: string, fn: (ev: unknown) => void) {
      (this.listeners[type] ??= []).push(fn);
    }
    emit(type: string, ev: unknown) {
      for (const fn of (this.listeners[type] ?? []).slice()) fn(ev);
    }
    send() {}
    close() {
      this.readyState = 3;
    }
  }
  const createController = runInNewContext(`${liveSrc}\ncreateHayateLiveController`, {
    window: { addEventListener() {}, removeEventListener() {} },
    document: {
      hidden: false,
      createElement: () => stageEl,
      addEventListener() {},
      removeEventListener() {},
    },
    location: { origin: "https://taka.example.test" },
    navigator: {
      mediaDevices: {
        async getUserMedia() {
          return { getTracks: () => [{ stop() {} }] };
        },
      },
    },
    WebSocket: FakeBrowserWS,
    liveBoard: {
      async api() {
        return {
          sessionId: "live-1",
          ticket: "signed.ticket",
          wsPath: "/api/tasks/live",
          maxDurationSec: 60,
          companion: { voiceLabel: "ハヤテ", voicePreset: "Puck" },
        };
      },
      overview: () => ({ liveVoicePolicy: { maxDurationSec: 60, monthlyLimitSec: 180, remainingSec: 180 } }),
    },
    escapeHtml: (s: string) => s,
    setInterval,
    clearInterval,
  });
  const controller = createController({
    dialog: dialogEl,
    companion: { id: "hayate", name: "ハヤテ", voice: { label: "ハヤテ", preset: "Puck" } },
    getBoard: async () => ({ boardId: "b1", hayateUsesLiveVoice: true }),
    getProjectId: () => "",
    getSelection: () => [],
    unpin: () => {},
    screen: "Todo",
    onStateChange: (next: string) => states.push(next),
  });
  controller.open({ skipConfirm: true });
  await new Promise((r) => setTimeout(r, 20));
  const ws = createdSockets[0];
  assert.ok(ws);
  ws.emit("message", {
    data: JSON.stringify({ type: "ready", workspace: true, maxDurationSec: 60 }),
  });
  assert.equal(states.at(-1), "listening");
  ws.emit("message", {
    data: JSON.stringify({
      type: "closed",
      reason: "idle_timeout",
      message: "しばらく発話がなかったため音声会話を終了しました。",
    }),
  });
  assert.equal(states.at(-1), "ended");
  assert.equal(stageEl.dataset.liveState, "ended");
  assert.equal(
    stageChildren[".hayate-live-status"]?.textContent,
    "しばらく発話がなかったため音声会話を終了しました。",
  );
  assert.match(stageEl.innerHTML, /data-live-retry/);
  assert.match(stageEl.innerHTML, /data-live-cancel/);
  // Server closes socket immediately after sending closed frame -> must stay ended (not fail or idle)
  ws.emit("close", { code: 1000 });
  ws.emit("error", {});
  assert.equal(states.at(-1), "ended");
  assert.equal(stageEl.dataset.liveState, "ended");
  controller.stop();
  assert.equal(states.at(-1), "idle");
});
