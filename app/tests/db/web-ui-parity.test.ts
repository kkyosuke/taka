import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { MAX_STEP_DAY_OFFSET, validateStepStarts } from "@taka/mcp/schedules";

function findUnguardedDataLightLines(cssPath: string, needle: RegExp): string[] {
  const lines = readFileSync(cssPath, "utf8").split("\n");
  let depth = 0;
  const mediaDepths: number[] = [];
  const hits: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes("@media") && line.includes("max-width")) {
      mediaDepths.push(depth);
    }
    if (needle.test(line) && mediaDepths.length === 0) {
      hits.push(`${cssPath}:${i + 1}: ${line.trim()}`);
    }
    for (const ch of line) {
      if (ch === "{") depth++;
      if (ch === "}") {
        depth--;
        while (mediaDepths.length > 0 && mediaDepths[mediaDepths.length - 1] >= depth) {
          mediaDepths.pop();
        }
      }
    }
  }
  return hits;
}

class MiniNode {
  tagName: string;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  children: MiniNode[] = [];
  parentElement: MiniNode | null = null;
  style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  hidden = false;
  disabled = false;
  checked = false;
  inert = false;
  open = false;
  scrollTop = 0;
  clientHeight = 400;
  scrollHeight = 400;
  value = "";
  validity = { valid: true, badInput: false };
  private _text = "";
  private _html = "";
  private listeners = new Map<string, Array<(e: unknown) => void>>();
  onclick: ((e?: unknown) => void) | null = null;
  onchange: ((e?: unknown) => void) | null = null;
  oninput: ((e?: unknown) => void) | null = null;
  onsubmit: ((e?: unknown) => void) | null = null;
  onpointerdown: ((e?: unknown) => void) | null = null;
  onpointermove: ((e?: unknown) => void) | null = null;
  onpointerup: ((e?: unknown) => void) | null = null;
  onpointercancel: ((e?: unknown) => void) | null = null;
  onlostpointercapture: ((e?: unknown) => void) | null = null;
  onkeydown: ((e?: unknown) => void) | null = null;
  focused = false;
  rect = { top: 0, left: 0, width: 100, height: 48, right: 100, bottom: 48 };
  classList: {
    set: Set<string>;
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => boolean;
    contains: (cls: string) => boolean;
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const clsSet = new Set<string>();
    this.classList = {
      set: clsSet,
      add: (...cls) => {
        for (const c of cls) if (c) clsSet.add(c);
      },
      remove: (...cls) => {
        for (const c of cls) clsSet.delete(c);
      },
      toggle: (cls, force) => {
        const next = force === undefined ? !clsSet.has(cls) : Boolean(force);
        if (next) clsSet.add(cls);
        else clsSet.delete(cls);
        return next;
      },
      contains: (cls) => clsSet.has(cls),
    };
    const styleObj: Record<string, string> = {};
    this.style = Object.assign(styleObj, {
      setProperty: (k: string, v: string) => {
        styleObj[k] = v;
      },
      removeProperty: (k: string) => {
        delete styleObj[k];
      },
    });
  }

  get className() {
    return [...this.classList.set].join(" ");
  }
  set className(v: string) {
    this.classList.set.clear();
    for (const c of String(v).split(/\s+/)) if (c) this.classList.set.add(c);
  }
  get id() {
    return this.attributes.get("id") || "";
  }
  set id(v: string) {
    this.attributes.set("id", v);
  }
  get isConnected() {
    return true;
  }
  get textContent(): string {
    if (this.children.length > 0 && !this._text) {
      return this.children.map((c) => c.textContent).join("");
    }
    return this._text;
  }
  set textContent(v: string) {
    this._text = String(v ?? "");
    this.children = [];
  }
  get innerHTML() {
    return this._html;
  }
  set innerHTML(v: string) {
    this._html = String(v ?? "");
    this.children = [];
  }
  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v));
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k: string) {
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel];
    }
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attributes.delete(k);
  }
  hasAttribute(k: string) {
    return this.attributes.has(k);
  }
  toggleAttribute(k: string, force?: boolean) {
    const next = force === undefined ? !this.attributes.has(k) : Boolean(force);
    if (next) this.attributes.set(k, "");
    else this.attributes.delete(k);
    return next;
  }
  append(...nodes: Array<MiniNode | string>) {
    for (const n of nodes) {
      if (typeof n === "string") {
        this._text += n;
      } else if (n) {
        n.parentElement = this;
        this.children.push(n);
      }
    }
  }
  prepend(...nodes: Array<MiniNode | string>) {
    for (const n of nodes.reverse()) {
      if (n instanceof MiniNode) {
        n.parentElement = this;
        this.children.unshift(n);
      }
    }
  }
  replaceChildren(...nodes: Array<MiniNode | string>) {
    this.children = [];
    this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  matches(selector: string): boolean {
    for (const part of selector.split(",").map((s) => s.trim())) {
      if (!part) continue;
      if (part === "[inert]") {
        if (this.inert || this.attributes.has("inert")) return true;
        continue;
      }
      if (part === ".outgoing") {
        if (this.classList.contains("outgoing")) return true;
        continue;
      }
      if (part.startsWith(".")) {
        if (this.classList.contains(part.slice(1))) return true;
        continue;
      }
      if (part.startsWith("#")) {
        if (this.id === part.slice(1)) return true;
        continue;
      }
      const tagAttrMatch = /^([a-zA-Z0-9_-]+)\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(part);
      if (tagAttrMatch) {
        const val = this.getAttribute(tagAttrMatch[2]);
        if (
          this.tagName === tagAttrMatch[1].toUpperCase() &&
          val !== null &&
          (tagAttrMatch[3] === undefined || val === tagAttrMatch[3])
        ) {
          return true;
        }
        continue;
      }
      const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(part);
      if (attrMatch) {
        const val = this.getAttribute(attrMatch[1]);
        if (val !== null && (attrMatch[2] === undefined || val === attrMatch[2])) return true;
        continue;
      }
      if (part.toUpperCase() === this.tagName) return true;
    }
    return false;
  }
  closest(selector: string): MiniNode | null {
    if (this.matches(selector)) return this;
    let cur: MiniNode | null = this.parentElement;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(selector: string): MiniNode[] {
    const out: MiniNode[] = [];
    const walk = (n: MiniNode) => {
      for (const c of n.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((f) => f !== fn));
  }
  dispatchEvent(ev: { type?: string } & Record<string, unknown>) {
    const type = String(ev.type || "");
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
    return true;
  }
  focus() {
    this.focused = true;
  }
  scrollIntoView() {}
  setPointerCapture() {}
  getBoundingClientRect() {
    return { ...this.rect };
  }
}

test("CSS 夜間ルール分離: PC 幅でカレンダーとドロップダウンに夜空配色が漏れず、モバイルのタップ領域と cascade 順が正しい", () => {
  const boardUnguarded = findUnguardedDataLightLines(
    "public/live/board.css",
    /body:has\(>\s*#mobile-sky\[data-light="night"\]\)/,
  );
  assert.deepEqual(
    boardUnguarded,
    [],
    "schedule calendar night-mode block must be wrapped inside @media (max-width: 800px)",
  );

  const choiceUnguarded = findUnguardedDataLightLines(
    "public/live/project-choice.css",
    /body:has\(>\s*#mobile-sky\[data-light=night\]\)/,
  );
  assert.deepEqual(
    choiceUnguarded,
    [],
    "project-choice night-mode panel override must be wrapped inside @media (max-width: 800px)",
  );

  const boardCss = readFileSync("public/live/board.css", "utf8");
  assert.match(boardCss, /\.sched-cal-error\s*\{/);
  assert.match(boardCss, /\.sched-cal-retry\s*\{/);
  assert.match(
    boardCss,
    /@media \(max-width: 800px\)\s*\{[\s\S]*\.sched-cal-nav button\[data-cal-shift\],\s*\.sched-cal-zoom-pills button\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/,
  );
  const baseCalCellIdx = boardCss.indexOf(".sched-cal-cell,\n.sched-cal-week-day {");
  const reducedCalCellIdx = boardCss.indexOf(
    "@media (prefers-reduced-motion: reduce) {\n  .sched-cal-cell,\n  .sched-cal-week-day {",
  );
  assert.ok(
    baseCalCellIdx > 0 && reducedCalCellIdx > baseCalCellIdx,
    "calendar cell reduced-motion transition reset must appear after base rule",
  );
  assert.match(
    boardCss,
    /& \.sched-cal-week-day:not\(\[aria-pressed="true"\]\):not\(\[data-today="true"\]\)\s*\{\s*background:\s*#1d3257;/,
  );
  assert.match(
    boardCss,
    /& \.sched-cal-week-day\[data-today="true"\]:not\(\[aria-pressed="true"\]\)\s*\{\s*background:\s*#1b3460;/,
  );

  const workflowCss = readFileSync("public/live/workflow.css", "utf8");
  const baseHandleIdx = workflowCss.indexOf(".plan-form .plan-steps .step-handle { order:-1;");
  const mobileMediaIdx = workflowCss.indexOf("@media (max-width:800px) {\n  .plan-form .plan-steps li > button");
  assert.ok(baseHandleIdx > 0 && mobileMediaIdx > baseHandleIdx, "mobile step-handle rule must appear after base rule");
  assert.match(workflowCss, /\.plan-steps \.step-agent-warning/);
  assert.match(workflowCss, /\.run-stops \.stop-wait/);
});

test("reasons.js / dependencygraph.js / dependencies.js / queue.js の整合性: 非公開先行待ち・owner準備状態・stepStartAtメモ化・キュー時刻タイブレーク", () => {
  const waitingReason = runInNewContext(readFileSync("public/live/reasons.js", "utf8") + "\nwaitingReason") as (
    t: Record<string, unknown>,
    now?: number,
  ) => [string, string] | null;
  assert.deepEqual(
    Array.from(
      waitingReason({
        status: "pending",
        blockedBy: [],
        hasPrivateBlocker: true,
        assignedAgentId: "a1",
      }) ?? [],
    ),
    ["先行タスク待ち", "先行タスクの完了が必要です"],
  );
  // Visible blockers still take priority over generic private-blocker label
  assert.equal(
    waitingReason({
      status: "pending",
      blockedBy: ["b1"],
      hasPrivateBlocker: true,
    })?.[0],
    "先行タスク待ち 1件",
  );

  const { dependencyStatus } = runInNewContext(
    readFileSync("../docs/mockups/dependencygraph.js", "utf8") + "\n({ dependencyStatus })",
    { awaitsAgentResume: () => false },
  ) as {
    dependencyStatus: (task: Record<string, unknown>, preview?: string) => [string, string];
  };
  assert.deepEqual(
    Array.from(
      dependencyStatus({
        id: "t1",
        state: 0,
        blocked: new Set(),
        row: { readiness: "owner", raw: { assignedToMe: true } },
      }),
    ),
    ["自分のタスク", "ready"],
  );
  assert.deepEqual(
    Array.from(
      dependencyStatus({
        id: "t2",
        state: 0,
        blocked: new Set(),
        row: { readiness: "owner", raw: { assignedToMe: false, assignedUserName: "花子" } },
      }),
    ),
    ["花子のタスク", "ready"],
  );

  // dependencies.js memoization key includes raw?.stepStartAt
  const depsSrc = readFileSync("../docs/mockups/dependencies.js", "utf8");
  assert.match(depsSrc, /raw\?\.scheduledAt,\s*raw\?\.stepStartAt/);

  // queue.js tie-break uses Math.max(updatedAt, scheduledAt, stepStartAt)
  const rankQuestions = runInNewContext(readFileSync("public/live/queue.js", "utf8") + "\nrankQuestions") as (
    waiting: Array<{ raw: Record<string, unknown> }>,
    downstream: Map<string, unknown[]>,
    today: string,
  ) => Array<{ raw: { id: string } }>;
  const sorted = rankQuestions(
    [
      {
        raw: {
          id: "delayed-later",
          number: 1,
          priority: "normal",
          updatedAt: "2026-12-20T00:00:00Z",
          stepStartAt: "2026-12-20T09:00:00Z",
        },
      },
      {
        raw: {
          id: "earlier-ready",
          number: 2,
          priority: "normal",
          updatedAt: "2026-12-20T05:00:00Z",
          scheduledAt: "2026-12-20T06:00:00Z",
        },
      },
    ],
    new Map(),
    "2026-12-20",
  );
  assert.deepEqual(
    sorted.map((r) => r.raw.id),
    ["earlier-ready", "delayed-later"],
  );
});

test("app-badge.js / undo-bar.js / morning.js / desk-monitor.js: 失敗再試行・復帰再同期・onDismiss転送・最新overview・卓上モニター除外とAI名解決", async () => {
  // 1. app-badge.js: failure does NOT poison lastCount, visibilitychange resets cache
  const calls: string[] = [];
  let failNext = true;
  let visibility = "hidden";
  const docListeners = new Map<string, Array<() => void>>();
  const badgeWindow: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/app-badge.js", "utf8"), {
    window: badgeWindow,
    document: {
      get visibilityState() {
        return visibility;
      },
      addEventListener: (type: string, fn: () => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
    },
    navigator: {
      async setAppBadge(n: number) {
        if (failNext) {
          failNext = false;
          throw new Error("transient");
        }
        calls.push("set:" + n);
      },
      async clearAppBadge() {
        calls.push("clear");
      },
    },
  });
  const badge = badgeWindow.takaAppBadge as { sync: (n: number) => Promise<number> };
  await badge.sync(3); // throws transiently
  assert.deepEqual(calls, []);
  await badge.sync(3); // must retry same count!
  assert.deepEqual(calls, ["set:3"]);
  await badge.sync(3); // cached now -> suppressed
  assert.deepEqual(calls, ["set:3"]);
  visibility = "visible";
  for (const fn of docListeners.get("visibilitychange") ?? []) fn();
  await badge.sync(3); // re-applied after visibilitychange visible
  assert.deepEqual(calls, ["set:3", "set:3"]);

  // 2. undo-bar.js: showSnackbar forwards options.onDismiss(reason)
  const undoBody = new MiniNode("body");
  const undoWin: Record<string, unknown> = { addEventListener: () => {} };
  runInNewContext(readFileSync("public/live/undo-bar.js", "utf8"), {
    window: undoWin,
    document: {
      body: undoBody,
      activeElement: null,
      createElement: (tag: string) => new MiniNode(tag),
      addEventListener: () => {},
    },
    setTimeout,
    clearTimeout,
  });
  const takaUndo = undoWin.takaUndo as {
    show: (opts: { message: string; duration?: number; onDismiss?: (r: string) => void; onUndo?: () => void }) => {
      undo: () => boolean;
      commit: () => boolean;
    } | null;
  };
  const reasons: string[] = [];
  const h1 = takaUndo.show({
    message: "取り消しテスト",
    duration: 5000,
    onDismiss: (reason) => reasons.push(reason),
  });
  assert.ok(h1);
  assert.equal(h1.undo(), true);
  assert.deepEqual(reasons, ["undo"]);
  const h2 = takaUndo.show({
    message: "確定テスト",
    duration: 5000,
    onDismiss: (reason) => reasons.push(reason),
  });
  assert.ok(h2);
  assert.equal(h2.commit(), true);
  assert.deepEqual(reasons, ["undo", "commit"]);

  // 3. morning.js: Radio button opens with fresh liveBoard.overview()
  const openedWith: unknown[] = [];
  const playOnOpen: boolean[] = [];
  const noticeList = new MiniNode("div");
  const radioBtn = new MiniNode("button");
  const dismissBtn = new MiniNode("button");
  const morningPanel = new MiniNode("aside");
  morningPanel.id = "morning-report";
  const origQuery = morningPanel.querySelector.bind(morningPanel);
  morningPanel.querySelector = (sel: string) => {
    if (sel === "[data-morning-radio]") return radioBtn;
    if (sel === "[data-morning-dismiss]") return dismissBtn;
    return origQuery(sel);
  };
  const staleData = {
    boardId: "b1",
    today: "2026-12-26",
    tasks: [{ id: "old", createdAt: "2026-12-25T10:00:00Z", title: "旧データ" }],
  };
  const freshData = {
    boardId: "b1",
    today: "2026-12-26",
    tasks: [{ id: "new", createdAt: "2026-12-25T10:00:00Z", title: "最新データ" }],
  };
  const morningCtx: Record<string, unknown> = {
    $: (sel: string) => (sel === "#morning-report" ? morningPanel : sel === "#notice-page-list" ? noticeList : null),
    hayateGroups: () => ({
      "昨夜の完了": [],
      "判断待ち": [],
      "AIの停滞": [],
      "今日の定期タスク": [],
    }),
    liveBoard: { overview: () => freshData },
    window: { takaRadioMode: { open: (d: unknown, options: { playOnOpen: boolean }) => { openedWith.push(d); playOnOpen.push(options.playOnOpen); } } },
    Date: class extends Date {
      static override now() {
        return Date.parse("2026-12-26T08:00:00+09:00");
      }
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    document: { createElement: (tag: string) => new MiniNode(tag) },
  };
  runInNewContext(readFileSync("public/live/morning.js", "utf8") + "\nshowMorning(staleData, () => {});", {
    ...morningCtx,
    staleData,
  });
  radioBtn.onclick?.({isTrusted:true});
  assert.equal(openedWith.length, 1);
  assert.equal(openedWith[0], freshData);
  radioBtn.onclick?.({isTrusted:false});
  assert.deepEqual(playOnOpen, [true, false]);

  // 4. desk-monitor.js: excludes paused, sleeping delayed-workflow parent, unreplyable questions; resolves agentName & sharedAgents
  const deskWin: Record<string, unknown> = { addEventListener: () => {} };
  runInNewContext(readFileSync("public/live/desk-monitor.js", "utf8"), { window: deskWin });
  const { summarizeDeskTasks } = deskWin.takaDeskMonitor as {
    summarizeDeskTasks: (
      overview: unknown,
      snoozed?: string[],
    ) => {
      inProgressCount: number;
      waitingCount: number;
      highlights: Array<{ id: string; agentName: string }>;
    };
  };
  const futureIso = new Date(Date.now() + 3_600_000).toISOString();
  const deskSummary = summarizeDeskTasks({
    agents: [{ id: "a1", name: "Codex", recentlyActive: true }],
    sharedAgents: [{ id: "sa1", name: "SharedBot" }],
    tasks: [
      { id: "run-active", title: "通常進行中", status: "in_progress", agentId: "sa1" },
      { id: "run-agent-name", title: "名前直指定", status: "in_progress", agentName: "DirectBot" },
      { id: "run-paused", title: "一時停止中", status: "in_progress", paused: true, agentId: "a1" },
      { id: "parent-sleeping", title: "翌日待ち親", status: "in_progress", agentId: "a1" },
      { id: "child-future", parentId: "parent-sleeping", status: "pending", stepStartAt: futureIso },
      { id: "parent-awake", title: "別子稼働中の親", status: "in_progress", agentId: "a1" },
      { id: "child-future-2", parentId: "parent-awake", status: "pending", stepStartAt: futureIso },
      { id: "child-running", parentId: "parent-awake", status: "in_progress" },
      { id: "q-ok", status: "waiting_for_input", latestKind: "question", latestEventId: "e1" },
      { id: "q-paused", status: "waiting_for_input", latestKind: "question", latestEventId: "e2", paused: true },
      { id: "q-readonly", status: "waiting_for_input", latestKind: "question", latestEventId: "e3", canReply: false },
    ],
  });
  assert.equal(deskSummary.inProgressCount, 4);
  assert.equal(deskSummary.waitingCount, 1);
  assert.deepEqual(
    deskSummary.highlights.map((h) => [h.id, h.agentName]),
    [
      ["run-active", "SharedBot"],
      ["run-agent-name", "DirectBot"],
      ["parent-awake", "Codex"],
    ],
  );
});

test("timeline.js: 途中工程中止の後続中止表示・待機バッジ・日付跨ぎ時刻・更新時スクロールとフォーカス保持", () => {
  const tlCtx = runInNewContext(
    readFileSync("public/live/timeline.js", "utf8") +
      "\n({ attachRunSteps, runStops, timelineSlot, scheduleTimeline })",
    {
      formatTime: (iso: string) => {
        const d = new Date(Date.parse(iso) + 9 * 3600000);
        return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
      },
      waitingReason: (raw: { stepStartAt?: string }) =>
        raw.stepStartAt ? ["開始時刻待ち", "予定時刻になると着手できます"] : null,
      escapeHtml: (s: string) => String(s ?? ""),
      link: (row: { id: string }) => "#schedules/" + row.id,
      statusTag: (k: number) => `<span class="tag">${k}</span>`,
      icon: () => "<svg/>",
      arrow: "›",
      $: () => null,
    },
  ) as {
    attachRunSteps: (rows: unknown[]) => void;
    runStops: (row: unknown) => string;
    timelineSlot: (group: unknown[], idx: number, today?: string) => string;
  };

  // Cancelled step 0 propagates 中止 to ungenerated step 1 & step 2
  const cancelledRun = {
    id: "p1",
    k: 1,
    title: "夜間バッチ",
    raw: {
      blockedBy: [],
      scheduledAt: "2026-12-25T19:00:00+09:00",
      runWorkflow: { depends_on: [], steps: ["抽出", "集計", "配信"] },
    },
    stops: [] as Array<{ fallback: string; waitingBadge?: string }>,
  };
  tlCtx.attachRunSteps([
    cancelledRun,
    { id: "c0", k: 4, title: "抽出", raw: { parentId: "p1", flowStep: 0, status: "cancelled" } },
  ]);
  assert.equal(cancelledRun.stops[1].fallback, "集計 · 中止");
  assert.equal(cancelledRun.stops[2].fallback, "配信 · 中止");

  // Generated pending delayed step renders waitingBadge
  const waitingRun = {
    id: "p2",
    k: 1,
    title: "翌日ワークフロー",
    raw: {
      blockedBy: [],
      scheduledAt: "2026-12-25T19:00:00+09:00",
      runWorkflow: {
        depends_on: [],
        steps: ["準備", "翌朝配信"],
        step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
      },
    },
    stops: [] as Array<{ fallback: string; waitingBadge?: string }>,
  };
  tlCtx.attachRunSteps([
    waitingRun,
    { id: "w0", k: 3, title: "準備", raw: { parentId: "p2", flowStep: 0, status: "completed" } },
    {
      id: "w1",
      k: 0,
      title: "翌朝配信",
      raw: { parentId: "p2", flowStep: 1, status: "pending", stepStartAt: "2026-12-26T09:00:00+09:00" },
    },
  ]);
  assert.equal(waitingRun.stops[1].waitingBadge, "開始時刻待ち");
  assert.match(tlCtx.runStops(waitingRun), /class="stop-wait">開始時刻待ち<\/small>/);

  // Cross-day run shows full date+time instead of .slice(-5)
  const crossDayHtml = tlCtx.timelineSlot([waitingRun], 0, "2026-12-26");
  assert.match(crossDayHtml, />12\/25 19:00<\/time>/);
  const sameDayHtml = tlCtx.timelineSlot([waitingRun], 0, "2026-12-25");
  assert.match(sameDayHtml, />19:00<\/time>/);

  // scheduleTimeline preserves scrollTop and link focus across updates
  const plansHost = new MiniNode("div");
  const panel = new MiniNode("details");
  panel.id = "day-timeline";
  const oldList = new MiniNode("div");
  oldList.className = "timeline-list";
  oldList.scrollTop = 140;
  const focusedLink = new MiniNode("a");
  focusedLink.setAttribute("href", "#schedules/p2");
  oldList.append(focusedLink);
  panel.append(oldList);
  plansHost.append(panel);

  const newList = new MiniNode("div");
  newList.className = "timeline-list";
  const nextLink = new MiniNode("a");
  nextLink.setAttribute("href", "#schedules/p2");
  newList.append(nextLink);
  const origInnerHtmlDesc = Object.getOwnPropertyDescriptor(MiniNode.prototype, "innerHTML")!;
  Object.defineProperty(panel, "innerHTML", {
    get() {
      return origInnerHtmlDesc.get!.call(this);
    },
    set(v: string) {
      origInnerHtmlDesc.set!.call(this, v);
      this.append(newList);
    },
  });

  const tlDomCtx = runInNewContext(readFileSync("public/live/timeline.js", "utf8") + "\nscheduleTimeline", {
    $: (sel: string) => (sel === "#plans" ? plansHost : sel === "#day-timeline" ? panel : null),
    document: { activeElement: focusedLink, createElement: (t: string) => new MiniNode(t) },
    formatTime: (iso: string) => iso.slice(5, 16).replace("T", " "),
    escapeHtml: (s: string) => String(s ?? ""),
    link: (row: { id: string }) => "#schedules/" + row.id,
    statusTag: () => "",
    icon: () => "",
    arrow: "",
  }) as (runs: unknown[], today?: string) => void;
  tlDomCtx([waitingRun], "2026-12-26");
  assert.equal(newList.scrollTop, 140);
  assert.equal(nextLink.focused, true);
});

test("schedule-calendar.js: 共有プロジェクトの本来の状態表示・エラー時の再読み込みUI・フォーカス復元", () => {
  const calWin: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/schedule-calendar.js", "utf8"), { window: calWin });
  const cal = calWin.takaScheduleCalendar as {
    statusLabel: (item: Record<string, unknown>) => string;
  };
  assert.equal(cal.statusLabel({ sharedProject: true, kind: "task", status: "in_progress" }), "共有・進行中");
  assert.equal(cal.statusLabel({ sharedProject: true, kind: "task", status: "waiting_for_input" }), "共有・確認待ち");
  assert.equal(cal.statusLabel({ sharedProject: true, kind: "planned", status: "planned" }), "共有・予定");
  assert.equal(cal.statusLabel({ sharedProject: false, kind: "task", status: "completed" }), "完了");

  const src = readFileSync("public/live/schedule-calendar.js", "utf8");
  assert.match(src, /if \(fetchError && !calendarData\)/);
  assert.match(src, /errBox\.setAttribute\("role", "alert"\)/);
  assert.match(src, /retry\.className = "sched-cal-retry"/);
  assert.match(src, /restoreFocus\(\);/);
  assert.match(src, /全\$\{stepCount\}工程/);
});

test("todo-binary-swipe.js / todo-send-swipe.js / later.js: スワイプ二重操作防止と長押し解放の誤確定抑止", () => {
  const binarySrc = readFileSync("public/live/todo-binary-swipe.js", "utf8");
  assert.match(binarySrc, /deck\.dataset\.sendSwipe \|\| deck\.dataset\.binaryPending/);
  assert.match(binarySrc, /drag\.deck\.dataset\.sendSwipe \|\| drag\.deck\.dataset\.binaryPending/);

  // Functional check on todo-send-swipe.js eligible() via touchstart
  const cards = new MiniNode("div");
  cards.id = "cards";
  const deck = new MiniNode("article");
  deck.className = "deck";
  const form = new MiniNode("form");
  form.className = "reply";
  const submitBtn = new MiniNode("button");
  submitBtn.setAttribute("type", "submit");
  (submitBtn as unknown as { form: MiniNode }).form = form;
  form.append(submitBtn);
  deck.append(form);
  cards.append(deck);

  const docListeners = new Map<string, Array<(e: unknown) => void>>();
  runInNewContext(readFileSync("public/live/todo-send-swipe.js", "utf8") + "\ninstallTodoSendSwipe()", {
    document: {
      hidden: false,
      documentElement: { hasAttribute: () => false },
      scrollingElement: { scrollTop: 0, clientHeight: 800, scrollHeight: 800 },
      getElementById: (id: string) => (id === "cards" ? cards : null),
      querySelector: () => null,
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener: () => {},
    },
    window: { visualViewport: { scale: 1 }, addEventListener: () => {} },
    phone: { matches: true },
    reducedMotion: { matches: false },
    currentPage: "todo",
    detailIsOpen: () => false,
    getSelection: () => ({ isCollapsed: true }),
    Element: MiniNode,
  });

  // Override querySelector for '.reply button[type="submit"]' and '.hayate-task-confirm[open], #cards .deck'
  deck.matches = (sel: string) => sel.includes(".deck") && !sel.includes(".hayate-task-confirm");
  const target = new MiniNode("p");
  const textarea = new MiniNode("textarea");
  textarea.value = "了解しました";
  form.append(textarea);
  (form as unknown as { elements: { namedItem: () => null } }).elements = { namedItem: () => null };
  deck.append(target);
  target.closest = (sel: string) => (sel.includes("#cards .deck") ? deck : null);
  deck.querySelector = (sel: string) => (sel.includes('type="submit"') ? submitBtn : null);
  form.querySelector = (sel: string) => (sel === "textarea" ? textarea : null);

  const fireTouchStart = () => {
    docListeners.set("touchmove", []);
    for (const fn of docListeners.get("touchstart") ?? []) {
      fn({ touches: [{ identifier: 1, clientX: 100, clientY: 500 }], target });
    }
    return (docListeners.get("touchmove") ?? []).length > 0;
  };

  // Eligible normally
  assert.equal(fireTouchStart(), true);
  // Blocked when binaryPending is set
  deck.dataset.binaryPending = "true";
  assert.equal(fireTouchStart(), false);
  delete deck.dataset.binaryPending;
  // Blocked when binarySwipeState is active
  deck.dataset.binarySwipeState = "dragging";
  assert.equal(fireTouchStart(), false);
  delete deck.dataset.binarySwipeState;
  // Blocked when submit button is inside inert form
  form.inert = true;
  assert.equal(fireTouchStart(), false);
  form.inert = false;
  assert.equal(fireTouchStart(), true);

  // later.js: long-press (asFlick=false) without moving to hot option must NOT auto-commit
  const laterSrc = readFileSync("public/live/later.js", "utf8");
  assert.match(laterSrc, /activeFlick = \{ \.\.\.opened, rects, asFlick: Boolean\(asFlick\), hotIndex: -1 \};/);
  assert.match(laterSrc, /if \(idx >= 0 && \(flick\.asFlick \|\| flick\.hotIndex >= 0\)\)/);
});

test("detail.js / model.js / plan-editor.js / board.ts: 関連リンク省略・未来stepStartAt制限・工程中止警告・formatTime年跨ぎ・SSOT検証・可変高DnD", () => {
  // 1. detail.js: taskLinks omits empty sections when IDs are missing from rows; taskControls hides child for future stepStartAt
  const detailCtx = runInNewContext(
    readFileSync("public/live/detail.js", "utf8") + "\n({ taskLinks, taskControls })",
    {
      document: { querySelector: () => ({ addEventListener: () => {} }) },
      rows: [{ id: "visible-1", title: "見える子", k: 0 }],
      currentPage: "tasks",
      link: (r: { id: string }) => "#tasks/" + r.id,
      statusTag: (k: number) => `<span>${k}</span>`,
      formatTime: (iso: string) => iso,
      icon: () => "<svg/>",
    },
  ) as {
    taskLinks: (t: Record<string, unknown>) => string;
    taskControls: (t: Record<string, unknown>) => string;
  };
  const linksHtml = detailCtx.taskLinks({
    parentId: "missing-parent",
    dependencyIds: ["missing-dep"],
    childIds: ["visible-1"],
    retryOf: null,
    retryId: null,
    cancelledAt: null,
  });
  assert.doesNotMatch(linksHtml, /親タスク/);
  assert.doesNotMatch(linksHtml, /先行タスク/);
  assert.match(linksHtml, /サブタスク.*見える子/);

  const futureIso = new Date(Date.now() + 3_600_000).toISOString();
  const pastIso = new Date(Date.now() - 3_600_000).toISOString();
  const futureControls = detailCtx.taskControls({
    status: "pending",
    scheduleId: null,
    stepStartAt: futureIso,
    assignedToOwner: false,
  });
  assert.doesNotMatch(futureControls, /data-command="child"/);
  const readyControls = detailCtx.taskControls({
    status: "pending",
    scheduleId: null,
    stepStartAt: pastIso,
    assignedToOwner: false,
  });
  assert.match(readyControls, /data-command="child"/);

  const detailSrc = readFileSync("public/live/detail.js", "utf8");
  assert.match(detailSrc, /readOnly\s*\?\s*"開始時刻になると着手できます。"\s*:\s*"開始時刻になると着手できます。担当 AI を指定しておけます。"/);
  assert.match(detailSrc, /<div><dt>実行予定<\/dt><dd>\$\{row\.due\}（日本時間）<\/dd><\/div>/);
  assert.match(detailSrc, /\(target\.nextElementSibling\?\.querySelector\("button"\) \|\| input\)\.focus\(\);/);
  assert.match(detailSrc, /この工程を中止すると、同じ実行回の後続工程は自動生成されません。/);

  // 2. model.js: formatTime h23 + cross-year, owner assignee notice copy, binary-swipe-state guard, cross-day timeline
  const modelSrc = readFileSync("public/live/model.js", "utf8");
  const formatTimeBlock = modelSrc.slice(
    modelSrc.indexOf("const timeFormatter ="),
    modelSrc.indexOf("window.takaBoard ="),
  );
  const formatTime = runInNewContext(formatTimeBlock + "\nformatTime") as (iso: string) => string;
  const nowYear = new Date(Date.now() + 9 * 3600000).getUTCFullYear();
  const sameYearStr = formatTime(`${nowYear}-06-15T15:05:00Z`); // 6/16 00:05 JST
  assert.equal(sameYearStr, "6/16 00:05");
  const prevYearStr = formatTime(`${nowYear - 1}-06-15T15:05:00Z`);
  assert.equal(prevYearStr, `${nowYear - 1}/6/16 00:05`);

  assert.match(modelSrc, /item\.eligibility === "owner" && item\.assignee && item\.assignee !== "自分"/);
  assert.match(modelSrc, /\$\("#cards \[data-binary-swipe-state\]"\)/);
  assert.match(modelSrc, /const waitLabel = typeof waitingReason === "function"/);
  assert.match(modelSrc, /nextStartBoundaryAt <= Date\.now\(\)/);
  assert.match(modelSrc, /const timelineRuns = \[\.\.\.today, \.\.\.crossDayActive\];/);

  // 3. board.ts & plan-editor.js SSOT step_starts validation + variable-height DnD + deleted agent warning
  const boardTs = readFileSync("src/ui/board.ts", "utf8");
  assert.match(boardTs, /import \{[\s\S]*MAX_STEP_DAY_OFFSET[\s\S]*validateStepStarts[\s\S]*\} from "@taka\/mcp\/schedule-values";/);
  assert.match(boardTs, /takaScheduleValidation:\s*Object\.freeze\(\{[\s\S]*MAX_STEP_DAY_OFFSET[\s\S]*validateStepStarts[\s\S]*\}\)/);
  assert.equal(MAX_STEP_DAY_OFFSET, 30);
  assert.match(
    validateStepStarts([{ day_offset: 0, hour: 18, minute: 0 }], { frequency: "daily", hour: 19, minute: 0 }) ?? "",
    /親の予定時刻以降/,
  );
  assert.match(
    validateStepStarts(
      [{ day_offset: 1, hour: 10, minute: 0 }, { day_offset: 1, hour: 9, minute: 0 }],
      { frequency: "daily", hour: 19, minute: 0 },
    ) ?? "",
    /子タスク 1 以降/,
  );
  assert.equal(validateStepStarts([{ day_offset: 1, hour: 9, minute: 0 }], { frequency: "daily", hour: 19, minute: 0 }), null);

  const planEditorSrc = readFileSync("public/live/plan-editor.js", "utf8");
  assert.match(
    planEditorSrc,
    /if \(typeof document !== "undefined" && document\.querySelector\?\.\("\.work-dialog\[open\] \.plan-form"\)\) return;/,
  );
  assert.match(planEditorSrc, /window\.takaScheduleValidation\?\.validateStepStarts/);
  assert.match(planEditorSrc, /window\.takaScheduleValidation\?\.MAX_STEP_DAY_OFFSET \?\? 30/);
  assert.match(planEditorSrc, /if \(isHuman\) window\.takaToast\?\.hide\("plan-editor-steps"\);/);
  assert.match(planEditorSrc, /window\.takaToast\?\.error\(error\.message \|\| "定期予定を保存できませんでした。"/);
  assert.match(planEditorSrc, /row\.toggleAttribute\("data-deleted-step-agent", isDeleted\);/);
  assert.match(planEditorSrc, /const leadingEdge = clampedDy < 0 \? tops\[from\] \+ clampedDy : tops\[from\] \+ height \+ clampedDy;/);
});

test("スキップ押下中とあとで確認を開いた間だけ自動更新を保留する", () => {
  const model = readFileSync("public/live/model.js", "utf8");
  const guard = model.slice(model.indexOf("function editingBoard()"), model.indexOf("function syncAfterSave()"));
  for (const match of ["#cards [data-skip-hold]", ".later-popup[open]", ""]) {
    const blocked = runInNewContext(guard + "\nBoolean(editingBoard())", {
      sending: false, document: { activeElement: null },
      $: (selector: string) => selector.split(", ").includes(match),
    });
    assert.equal(blocked, !!match);
  }
});
