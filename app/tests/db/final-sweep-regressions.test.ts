import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("plan-editor はプロジェクト未設定（null）の定期予定でも削除済み AI・元メンバー担当を保持する", () => {
  const src = readFileSync("public/live/plan-editor.js", "utf8");
  const injected = src.replace(
    "const initialAssignees = buildAssignees(initialProjectId, currentAssignee);",
    "window.__testBuildAssignees = buildAssignees; return; const initialAssignees = buildAssignees(initialProjectId, currentAssignee);",
  );
  const windowObj: Record<string, unknown> = {};
  const ctx: Record<string, unknown> = {
    window: windowObj,
    liveBoard: {
      overview: () => ({
        projects: [{ id: "p1", name: "案件A", canEditTasks: true, shared: false }],
        agents: [{ id: "a-active", name: "現役AI" }],
        tasks: [],
      }),
      availableAgents: () => [{ id: "a-active", name: "現役AI" }],
      availableMembers: () => [],
    },
    workDialog: () => ({
      querySelector: () => ({ innerHTML: "" }),
    }),
    escapeHtml: (s: unknown) => String(s ?? ""),
  };
  runInNewContext(injected, ctx);
  const editPlan = ctx.editPlan as (plan: Record<string, unknown>) => void;

  // 1. タグなし定期予定の担当 AI が削除済みの場合、「担当 AI（削除済み）」が先頭に追加され allowBlank=true になる
  editPlan({
    id: "s1",
    projectId: null,
    sharedProject: false,
    assignedToOwner: false,
    assigneeAgentId: "a-deleted",
    canEdit: true,
    rule: { frequency: "daily", hour: 9, minute: 0 },
  });
  const buildDeleted = windowObj.__testBuildAssignees as (
    projId: string,
    preferred: string,
  ) => { list: Array<{ id: string; name: string }>; selected: string; allowBlank: boolean };
  const resDeleted = buildDeleted("", "a-deleted");
  assert.equal(resDeleted.allowBlank, true, "tag-less schedule with deleted AI must set allowBlank=true");
  assert.equal(resDeleted.list[0].id, "");
  assert.equal(resDeleted.list[0].name, "担当 AI（削除済み）");
  assert.equal(resDeleted.selected, "", "selected must preserve deleted AI placeholder rather than falling back to active agent");

  // 2. タグなし定期予定の人担当が元メンバー（一覧外）の場合、「…（変更しない）」が先頭に追加される
  editPlan({
    id: "s2",
    projectId: null,
    sharedProject: false,
    assignedToOwner: true,
    assignedToMe: false,
    assigneeUserId: "u-former",
    assigneeUserName: "退会太郎",
    canEdit: true,
    rule: { frequency: "daily", hour: 9, minute: 0 },
  });
  const buildFormer = windowObj.__testBuildAssignees as (
    projId: string,
    preferred: string,
  ) => { list: Array<{ id: string; name: string }>; selected: string; allowBlank: boolean };
  const resFormer = buildFormer("", "__user__:u-former");
  assert.equal(resFormer.allowBlank, true, "tag-less schedule with unlisted human assignee must set allowBlank=true");
  assert.equal(resFormer.list[0].id, "");
  assert.match(resFormer.list[0].name, /退会太郎（変更しない）/);
  assert.equal(resFormer.selected, "");
});

test("detail.js は structuredReport.details（タスク本体とイベント履歴）も loadTaskMessageRenderer へ渡す", async () => {
  const passedValues: unknown[] = [];
  const fakeDialog = {
    dataset: {} as Record<string, string>,
    hidden: false,
    innerHTML: "",
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const taskPayload = {
    id: "t1",
    number: 12,
    title: "構造化報告タスク",
    status: "completed",
    version: 2,
    assignmentVersion: 1,
    assignedToOwner: false,
    assignedUserId: null,
    ownerCompletedAt: null,
    hayate: null,
    hayateDecision: null,
    requestUpdatedAt: null,
    stepStartAt: null,
    description: "依頼本文",
    message: "完了要約\n\n詳細 https://example.com/final",
    ownerCompletionNote: null,
    structuredReport: {
      summary: "完了要約",
      details: "詳細 https://example.com/final\n```jiku\nstate A\n```",
    },
    events: [
      {
        id: "ev1",
        kind: "complete",
        occurredAt: "2026-08-10T10:00:00Z",
        body: "イベント要約\n\nイベント詳細 https://example.com/event",
        structuredReport: {
          summary: "イベント要約",
          details: "イベント詳細 https://example.com/event",
        },
      },
    ],
    canEdit: true,
    canReply: false,
    projectRole: "owner",
  };
  const ctx: Record<string, unknown> = {
    document: {
      title: "",
      querySelector: () => fakeDialog,
    },
    window: { takaLoading: { detail: () => "" } },
    location: { hash: "#tasks/t1" },
    dialog: fakeDialog,
    scrollTo: () => {},
    detailIsOpen: () => true,
    goBack: () => {},
    taskCode: () => "#12",
    statusTag: () => "",
    actionIcons: { back: "", edit: "" },
    liveBoard: {
      api: async () => taskPayload,
      sync: async () => true,
    },
    loadTaskMessageRenderer: async (values: unknown[]) => {
      passedValues.push(...values);
      // Stop right after capturing passedValues before full DOM rendering.
      fakeDialog.hidden = true;
      return (v: string) => v;
    },
  };
  const detailSrc = readFileSync("public/live/detail.js", "utf8");
  runInNewContext(detailSrc, ctx);
  const openTask = ctx.openTask as (row: Record<string, unknown>, origin: string) => Promise<void>;
  await openTask(
    {
      id: "t1",
      title: "構造化報告タスク",
      k: "completed",
      raw: {
        version: 2,
        status: "completed",
        assignmentVersion: 1,
        assignedToOwner: false,
        assignedUserId: null,
        ownerCompletedAt: null,
        hayate: null,
        hayateDecision: null,
        requestUpdatedAt: null,
        stepStartAt: null,
      },
    },
    "タスク",
  );
  assert.ok(
    passedValues.includes(taskPayload.structuredReport.details),
    "task.structuredReport.details must be passed to loadTaskMessageRenderer",
  );
  assert.ok(
    passedValues.includes(taskPayload.events[0].structuredReport.details),
    "event.structuredReport.details must be passed to loadTaskMessageRenderer",
  );
});

test("hayate-live startMicCapture は古い getUserMedia 解決時に新セッションの stream を上書きせず全トラックを解放する", async () => {
  const gumResolvers: Array<(stream: { getTracks: () => Array<{ stop: () => void }> }) => void> = [];
  let stream1Stopped = 0;
  let stream2Stopped = 0;
  let throwAudioCtx = false;
  let stream3Stopped = 0;

  const dialog = {
    open: true,
    dataset: {} as Record<string, string>,
    classList: { toggle: () => {} },
    querySelector: (sel: string) =>
      sel === "form"
        ? { before: () => {}, hidden: false }
        : null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const leaf: Record<string, unknown> = {
    textContent: "",
    innerHTML: "",
    disabled: false,
    hidden: false,
    dataset: {} as Record<string, string>,
    onclick: null as (() => void) | null,
    setAttribute: () => {},
    addEventListener: () => {},
    focus: () => {},
    classList: { toggle: () => {} },
    replaceChildren: () => {},
    append: () => {},
    querySelectorAll: () => [],
  };
  leaf.querySelector = () => leaf;
  const makeNode = () => ({
    className: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    dataset: {} as Record<string, string>,
    setAttribute: () => {},
    append: () => {},
    replaceChildren: () => {},
    querySelector: () => leaf,
    querySelectorAll: () => [],
    addEventListener: () => {},
    classList: { toggle: () => {} },
  });
  const ctx: Record<string, unknown> = {
    window: {
      AudioContext: class {
        state = "running";
        constructor() {
          if (throwAudioCtx) {
            dialog.open = false;
            throw new Error("audio ctx failed");
          }
        }
        createMediaStreamSource() {
          return { connect() {}, disconnect() {} };
        }
        close() {
          return Promise.resolve();
        }
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      takaPulse: () => {},
    },
    document: {
      hidden: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      createElement: () => makeNode(),
    },
    navigator: {
      mediaDevices: {
        getUserMedia: () =>
          new Promise((resolve) => {
            gumResolvers.push(resolve);
          }),
      },
    },
    location: { origin: "https://taka.example.test" },
    localStorage: {
      getItem: () => "1",
      setItem: () => {},
    },
    WebSocket: class {
      static OPEN = 1;
      readyState = 1;
      addEventListener() {}
      close() {}
      send() {}
    },
    liveBoard: {
      api: async () => ({
        sessionId: "s1",
        maxDurationSec: 180,
        wsPath: "/live/ws",
        ticket: "ticket-token",
      }),
    },
    escapeHtml: (s: unknown) => String(s ?? ""),
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
  };

  const liveSrc = readFileSync("public/live/hayate-live.js", "utf8");
  runInNewContext(liveSrc, ctx);
  const createHayateLiveController = ctx.createHayateLiveController as (opts: Record<string, unknown>) => {
    open: () => void;
    stop: (opts?: Record<string, unknown>) => void;
  };
  const ctrl = createHayateLiveController({
    dialog,
    companion: { id: "hayate", name: "ハヤテ", voice: { label: "爽やか", preset: "zephyr" } },
    getBoard: async () => ({ boardId: "b1", hayateUsesLiveVoice: true }),
    onStateChange: () => {},
  });

  // Session 1 starts and blocks on getUserMedia #1
  ctrl.open();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(gumResolvers.length, 1);

  // Session 2 supersedes Session 1 and resolves getUserMedia #2 first
  ctrl.stop({ silent: true });
  ctrl.open();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(gumResolvers.length, 2);

  gumResolvers[1]({
    getTracks: () => [{ stop: () => { stream2Stopped++; } }],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(stream2Stopped, 0, "active session 2 mic track must remain open");

  // Stale getUserMedia #1 resolves late: must stop stream1 ONLY, NOT clobber stream2!
  gumResolvers[0]({
    getTracks: () => [{ stop: () => { stream1Stopped++; } }],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(stream1Stopped, 1, "stale stream1 track must be stopped immediately");
  assert.equal(stream2Stopped, 0, "stale resolution must not stop active stream2");

  // Stopping active session 2 must still stop stream2 (proves stream reference was not nulled!)
  ctrl.stop({ silent: true });
  assert.equal(stream2Stopped, 1, "stopping session 2 must release stream2 tracks");

  // If AudioContext throws after getUserMedia succeeds, stream3 must still be stopped!
  throwAudioCtx = true;
  ctrl.open();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(gumResolvers.length, 3);
  dialog.open = false;
  gumResolvers[2]({
    getTracks: () => [{ stop: () => { stream3Stopped++; } }],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(stream3Stopped, 1, "stream3 must be released if dialog closed before getUserMedia resolved");

  // Also test AudioContext throwing while dialog is still open
  ctrl.stop({ silent: true });
  dialog.open = true;
  let stream4Stopped = 0;
  ctrl.open();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(gumResolvers.length, 4);
  gumResolvers[3]({
    getTracks: () => [{ stop: () => { stream4Stopped++; } }],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(stream4Stopped, 1, "stream4 must be released if AudioContext setup throws");
});

test("shake-gesture は加速度センサーのみ端末で静止姿勢（iOS 縦持ち・横向き・平置き・null）を誤検知せず、実シェイクのみ反応する", () => {
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  let hayateOpened = 0;
  const body = {
    hasAttribute: (attr: string) => attr === "data-authenticated",
  };
  const windowObj: Record<string, unknown> = {
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    removeEventListener: () => {},
    openHayate: () => {
      hayateOpened++;
    },
    takaPulse: () => {},
  };
  const doc = {
    hidden: false,
    body,
    activeElement: null,
    querySelector: () => null,
  };
  runInNewContext(readFileSync("public/live/shake-gesture.js", "utf8"), {
    window: windowObj,
    document: doc,
    localStorage: { getItem: () => "{}" },
    Date,
    setTimeout,
    clearTimeout,
  });
  const shake = windowObj.takaShake as { setAction: (a: string) => void };
  shake.setAction("hayate");
  const handlers = listeners.get("devicemotion") ?? [];
  assert.equal(handlers.length, 1);

  const fireGravity = (g: { x: number | null; y: number | null; z: number | null }) => {
    handlers[0]({ acceleration: { x: null, y: null, z: null }, accelerationIncludingGravity: g });
  };

  // 1. iOS upright portrait (y = -9.81) stationary -> must NOT trigger
  fireGravity({ x: 0, y: -9.81, z: 0 });
  fireGravity({ x: 0, y: -9.81, z: 0 });
  assert.equal(hayateOpened, 0, "stationary iOS portrait (y=-9.81) must not false-trigger shake");

  // 2. Flat on table (z = +9.81) and landscape (x = -9.81) and all-null -> must NOT trigger
  fireGravity({ x: 0, y: 0, z: 9.81 });
  fireGravity({ x: -9.81, y: 0, z: 0 });
  fireGravity({ x: null, y: null, z: null });
  fireGravity({ x: null, y: null, z: null });
  assert.equal(hayateOpened, 0, "stationary flat/landscape/null readings must not trigger shake");

  // 3. Real shake (|g| = 30 -> |30 - 9.81| = 20.19 >= 17) twice -> MUST trigger
  fireGravity({ x: 0, y: -30, z: 0 });
  fireGravity({ x: 0, y: 30, z: 0 });
  assert.equal(hayateOpened, 1, "genuine gravity-fallback shake peaks must trigger configured action");
});

test("reasons.js waitingReason は hasPrivateBlocker=true の共有タスクを「先行タスク待ち」として返す", () => {
  const ctx: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/reasons.js", "utf8"), ctx);
  const waitingReason = ctx.waitingReason as (t: Record<string, unknown>, now?: number) => [string, string] | null;

  const ownerBlocked = waitingReason({
    status: "pending",
    blockedBy: [],
    hasPrivateBlocker: true,
    assignedToOwner: true,
    assignedToMe: true,
  });
  assert.deepEqual(Array.from(ownerBlocked ?? []), ["先行タスク待ち", "先行タスクの完了が必要です"]);

  const aiBlocked = waitingReason({
    status: "pending",
    blockedBy: [],
    hasPrivateBlocker: true,
    assignedToOwner: false,
    assignedAgentId: "a1",
  });
  assert.deepEqual(Array.from(aiBlocked ?? []), ["先行タスク待ち", "先行タスクの完了が必要です"]);
});

test("oauth/authorize/page.tsx は制限中ユーザーの resolveActor 403 TaskError をキャッチして 500 にしない", () => {
  const src = readFileSync("src/app/oauth/authorize/page.tsx", "utf8");
  assert.match(src, /import \{ TaskError \} from "@\/server\/tasks\/validation"/);
  assert.match(
    src,
    /try\s*\{\s*owner = await resolveActor\(db, null, async \(\) => session\.user\.id\);\s*\}\s*catch\s*\(\w+\)\s*\{\s*if\s*\(\w+ instanceof TaskError && \w+\.status === 403\)/,
  );
});

test("admin.js request() は非 JSON 5xx 応答で SyntaxError を露出せず、401/403 遷移時にエラー状態へ落とさない", async () => {
  let replacedTo = "";
  let reloaded = 0;
  let nextResponse!: { ok: boolean; status: number; json: () => Promise<unknown> };

  const adminSrc = readFileSync("public/live/admin.js", "utf8") + "\n;globalThis.__adminLive = adminLive;";
  const ctx: Record<string, unknown> = {
    window: { addEventListener: () => {} },
    document: { hidden: false, addEventListener: () => {} },
    location: {
      replace: (url: string) => {
        replacedTo = url;
      },
      reload: () => {
        reloaded++;
      },
    },
    fetch: async () => nextResponse,
    setInterval: () => 1,
    URLSearchParams,
    Date,
    Promise,
  };
  runInNewContext(adminSrc, ctx);
  const adminLive = ctx.__adminLive as {
    diagnose: (id: string) => Promise<unknown>;
  };

  // 1. 502 HTML non-JSON error -> clean Japanese message, never SyntaxError
  nextResponse = {
    ok: false,
    status: 502,
    json: async () => {
      throw new SyntaxError("Unexpected token '<'");
    },
  };
  await assert.rejects(
    adminLive.diagnose("diag-1"),
    (err: unknown) => {
      assert.equal((err as { name?: string })?.name, "Error");
      assert.equal((err as { message?: string })?.message, "管理情報を取得できませんでした。");
      return true;
    },
  );

  // 2. 401 redirect -> calls location.replace("/login") and stays pending without throwing
  nextResponse = {
    ok: false,
    status: 401,
    json: async () => {
      throw new SyntaxError("Unexpected end of JSON input");
    },
  };
  let settled401 = false;
  const p401 = adminLive.diagnose("diag-2").then(
    () => {
      settled401 = true;
    },
    () => {
      settled401 = true;
    },
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(replacedTo, "/login");
  assert.equal(settled401, false, "401 redirect must not fall through to json() or reject before navigation");
  void p401;

  // 3. 403 reload -> calls location.reload() and stays pending without throwing
  nextResponse = {
    ok: false,
    status: 403,
    json: async () => ({ error: "forbidden" }),
  };
  let settled403 = false;
  const p403 = adminLive.diagnose("diag-3").then(
    () => {
      settled403 = true;
    },
    () => {
      settled403 = true;
    },
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(reloaded, 1);
  assert.equal(settled403, false, "403 reload must not reject and flash error state before reload");
  void p403;
});

test("morning.js は朝の報告に未配線の .hayate-pick ボタンを出力せず、チャット内 hayateLinks の選択ボタンは維持する", () => {
  const hayateSrc = readFileSync("public/live/hayate.js", "utf8");
  const hayateLinksMatch = hayateSrc.match(/function hayateLinks[\s\S]*?\n\}/);
  assert.ok(hayateLinksMatch, "hayateLinks must exist in hayate.js");
  const morningSrc = readFileSync("public/live/morning.js", "utf8");

  const ctx: Record<string, unknown> = {
    escapeHtml: (s: unknown) =>
      String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c)),
    link: (t: { id: string }) => `#tasks/${t.id}`,
    hayateTaskStatus: () => "確認待ち",
    formatTime: () => "09:00",
    hayateGroups: () => ({
      "昨夜の完了": [],
      "判断待ち": [{ id: "t1", number: 7, title: "朝の確認タスク", status: "waiting_for_input", updatedAt: "2026-08-10T00:00:00Z" }],
      "AIの停滞": [],
      "今日の定期タスク": [],
    }),
  };
  runInNewContext(`${hayateLinksMatch[0]}\n${morningSrc}`, ctx);
  const hayateLinks = ctx.hayateLinks as (items: unknown[], opts?: { pickable?: boolean }) => string;
  const morningText = ctx.morningText as (data: unknown) => string;

  const chatHtml = hayateLinks([
    { id: "t1", number: 7, title: "チャット検索結果", status: "waiting_for_input", updatedAt: "2026-08-10T00:00:00Z" },
  ]);
  assert.match(chatHtml, /class="hayate-pick"/, "hayateLinks default must preserve bulk-select .hayate-pick button in chat");

  assert.match(chatHtml, /aria-label="タスク #7 をチャットに追加" title="チャットに追加" aria-pressed="false">\s*<svg aria-hidden="true"/);
  assert.match(chatHtml, /class="pick-add"/);
  assert.match(chatHtml, /class="pick-check"/);
  assert.match(chatHtml, /<\/a>\s*<button type="button" class="hayate-pick"/);
  assert.doesNotMatch(chatHtml, /›/, "the action replaces the old detail chevron");

  const morningHtml = morningText({});
  assert.match(morningHtml, /href="#tasks\/t1"/, "morningText must still render task link");
  assert.doesNotMatch(
    morningHtml,
    /class="hayate-pick"/,
    "morningText must NOT render unwired .hayate-pick button inside #morning-report",
  );
  assert.doesNotMatch(
    morningHtml,
    /class="hayate-result"/,
    "morningText must NOT emit chat-scoped .hayate-result markup whose grid rules break inside #morning-report",
  );
});

test("相談カードは未追加なら右、追加済みなら左へ84px以上、縦の1.25倍超で確定", () => {
  const source = readFileSync("public/live/hayate.js", "utf8");
  const fn = source.match(/function hayateFlickReady[\s\S]*?\n\}/);
  assert.ok(fn);
  const ready = runInNewContext("(" + fn[0] + ")");
  for (const selected of [false, true]) {
    const sign = selected ? -1 : 1;
    assert.equal(ready(sign * 84, 0, selected), true);
    assert.equal(ready(sign * 83, 0, selected), false);
    assert.equal(ready(sign * -100, 0, selected), false);
    assert.equal(ready(sign * 100, -80, selected), false);
    assert.equal(ready(sign * 100, 79, selected), true);
  }
});
