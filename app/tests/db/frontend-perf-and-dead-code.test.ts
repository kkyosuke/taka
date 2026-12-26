import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const repoDir = resolve(appDir, "..");

const readApp = (rel: string) => readFileSync(join(appDir, rel), "utf8");
const readRepo = (rel: string) => readFileSync(join(repoDir, rel), "utf8");

test("1. bottom-sheet.js の MutationObserver は非 dialog の DOM 変更で全 dialog 再走査・matchMedia 再生成を行わない", () => {
  const src = readApp("public/live/bottom-sheet.js");
  const observerHolder: { cb: ((records: unknown[]) => void) | null } = { cb: null };
  let queryAllCalls = 0;
  let matchMediaCalls = 0;

  const win: Record<string, unknown> = {};
  const mql = { matches: true, addEventListener() {} };
  const doc = {
    documentElement: { dataset: {} as Record<string, string> },
    body: {
      dataset: {} as Record<string, string>,
      hasAttribute: (a: string) => a === "data-authenticated",
    },
    createElement: () => ({ className: "", innerHTML: "", setAttribute() {} }),
    querySelectorAll(sel: string) {
      if (sel === "dialog") queryAllCalls++;
      return [];
    },
  };
  runInNewContext(src, {
    window: win,
    document: doc,
    localStorage: { getItem: () => "{}" },
    matchMedia() {
      matchMediaCalls++;
      return mql;
    },
    MutationObserver: class {
      constructor(cb: (records: unknown[]) => void) {
        observerHolder.cb = cb;
      }
      observe() {}
    },
    Element: class {},
  });

  assert.ok(observerHolder.cb, "Expected MutationObserver callback to be installed");
  const initialQueryCalls = queryAllCalls;
  const initialMatchCalls = matchMediaCalls;

  // Unrelated text / div insertion must not trigger full dialog scan or new matchMedia calls
  observerHolder.cb([
    { type: "childList", target: { tagName: "DIV" }, addedNodes: [{ nodeType: 1, tagName: "SPAN", querySelectorAll: () => [] }] },
    { type: "attributes", target: { tagName: "DETAILS" } },
  ]);
  assert.equal(queryAllCalls, initialQueryCalls, "Non-dialog mutation must not call document.querySelectorAll('dialog')");
  assert.equal(matchMediaCalls, initialMatchCalls, "Non-dialog mutation must not allocate new MediaQueryList");

  // Eligible dialog opening via attributes & inserted dialog via childList MUST still sync without rescanning
  const makeDialog = () => {
    const toggled: Array<[string, boolean]> = [];
    return {
      toggled,
      nodeType: 1,
      tagName: "DIALOG",
      open: true,
      isConnected: true,
      dataset: {} as Record<string, string>,
      style: { setProperty() {}, removeProperty() {} },
      matches: (sel: string) => sel.includes("dialog.work-dialog"),
      toggleAttribute(name: string, force: boolean) {
        toggled.push([name, force]);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      prepend() {},
    };
  };
  const openedDialog = makeDialog();
  const insertedDialog = makeDialog();
  observerHolder.cb([
    { type: "attributes", target: openedDialog },
    {
      type: "childList",
      target: { tagName: "DIV" },
      addedNodes: [{ nodeType: 1, tagName: "SECTION", querySelectorAll: () => [insertedDialog] }],
    },
  ]);
  assert.equal(openedDialog.dataset.sheetBound, "true");
  assert.equal(insertedDialog.dataset.sheetBound, "true");
  assert.ok(openedDialog.toggled.some(([k, v]) => k === "data-mobile-sheet" && v));
  assert.equal(queryAllCalls, initialQueryCalls, "Targeted dialog sync must not rescan entire document");
  assert.equal(matchMediaCalls, initialMatchCalls, "Targeted dialog sync must reuse cached MediaQueryList");
});

test("2. schedule-calendar.js は #schedules 以外の初期表示でカレンダー API を呼ばず、#schedules 遷移時の取得も 1 回に抑える", () => {
  const src = readApp("public/live/schedule-calendar.js");
  const apiCalls: string[] = [];
  const listeners = new Map<string, Array<() => void>>();
  const loc = { hash: "#todo" };

  const makeEl = (id = "") => {
    const el: Record<string, unknown> = {
      id,
      className: "",
      hidden: false,
      innerHTML: "",
      textContent: "",
      dataset: {} as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {} },
      style: { setProperty() {}, removeProperty() {} },
      children: [] as unknown[],
      setAttribute() {},
      removeAttribute() {},
      toggleAttribute() {},
      addEventListener() {},
      contains: () => false,
      matches: () => false,
      querySelector: (sel: string) => (sel === ":scope > .title" || sel === "#new-plan" ? null : makeEl(sel)),
      querySelectorAll: () => [],
      before() {},
      after() {},
      append() {},
      insertAdjacentHTML() {},
      replaceChildren() {},
      closest: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 480 }),
    };
    return el;
  };
  const byId: Record<string, Record<string, unknown>> = {
    "page-schedules": makeEl("page-schedules"),
    "plans": makeEl("plans"),
    "active": makeEl("active"),
  };
  const win: Record<string, unknown> = {
    addEventListener(type: string, fn: () => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    takaLoading: { scheduleCalendarStage: () => "", scheduleCalendarAgenda: () => "" },
  };
  const doc = {
    activeElement: null,
    body: { hasAttribute: (a: string) => a === "data-authenticated" },
    getElementById: (id: string) => byId[id] ?? null,
    createElement: (tag: string) => makeEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };

  runInNewContext(src, {
    window: win,
    document: doc,
    location: loc,
    localStorage: {
      getItem: (k: string) => (k === "taka.schedules.view.v1" ? "calendar" : null),
      setItem() {},
    },
    liveBoard: {
      api(path: string) {
        apiCalls.push(path);
        return new Promise(() => {});
      },
      overview: () => ({ today: "2026-07-10", schedules: [], tasks: [] }),
    },
    Intl,
    Date,
    Set,
    Map,
    Math,
    Number,
    String,
    Array,
    Object,
    Promise,
    encodeURIComponent,
  });

  assert.equal(apiCalls.length, 0, `Must not fetch calendar on #todo startup, got ${apiCalls.length}`);

  loc.hash = "#schedules";
  for (const fn of listeners.get("hashchange") ?? []) fn();
  assert.equal(apiCalls.length, 1, `Switching to #schedules must trigger exactly 1 fetch, got ${apiCalls.length}`);
});

test("3. gyro-parallax.js は MediaQueryList・要素をキャッシュし、requestAnimationFrame で描画を束ねて同一値の再書込みを省く", () => {
  const src = readApp("public/live/gyro-parallax.js");
  let matchMediaCalls = 0;
  let setPropCalls = 0;
  let rafQueue: Array<() => void> = [];
  const winListeners = new Map<string, Set<(e: unknown) => void>>();

  const sky = {
    isConnected: true,
    dataset: {} as Record<string, string>,
    style: {
      setProperty() {
        setPropCalls++;
      },
      removeProperty() {},
    },
  };
  const win: Record<string, unknown> = {
    addEventListener(type: string, fn: (e: unknown) => void) {
      let s = winListeners.get(type);
      if (!s) {
        s = new Set();
        winListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb: () => void) {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame() {
      rafQueue = [];
    },
  };
  const doc = {
    hidden: false,
    getElementById: (id: string) => (id === "mobile-sky" ? sky : null),
    querySelector: () => null,
    addEventListener() {},
  };
  const matchMedia = (q: string) => {
    matchMediaCalls++;
    return { matches: q.includes("max-width: 800px"), addEventListener() {} };
  };

  runInNewContext(src, {
    window: win,
    document: doc,
    matchMedia,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    localStorage: { getItem: () => "{}" },
  });
  const api = win.takaGyroParallax as { setEnabled(v: boolean): boolean };
  api.setEnabled(true);
  const callsAfterEnable = matchMediaCalls;

  const handlers = [...(winListeners.get("deviceorientation") ?? [])];
  assert.equal(handlers.length, 1);
  // Burst of 3 orientation events in one frame
  handlers[0]!({ beta: 10, gamma: 0 });
  handlers[0]!({ beta: 20, gamma: 15 });
  handlers[0]!({ beta: 20, gamma: 15 });

  assert.equal(matchMediaCalls, callsAfterEnable, "Orientation events must reuse cached MediaQueryLists");
  assert.equal(setPropCalls, 0, "Style writes must be deferred to requestAnimationFrame");
  assert.equal(rafQueue.length, 1, "Multiple events in one frame must coalesce into 1 rAF callback");
  rafQueue.shift()!();
  assert.equal(setPropCalls, 2, "Flushing rAF writes --sky-tilt-x and --sky-tilt-y once");

  // Same tilt values on next frame should skip redundant CSS custom property writes
  handlers[0]!({ beta: 20, gamma: 15 });
  handlers[0]!({ beta: 20, gamma: 15 });
  if (rafQueue.length) rafQueue.shift()!();
  const afterRepeat = setPropCalls;
  // Converged stationary event
  for (let i = 0; i < 40; i++) {
    handlers[0]!({ beta: 20, gamma: 15 });
    while (rafQueue.length) rafQueue.shift()!();
  }
  const afterConverge = setPropCalls;
  handlers[0]!({ beta: 20, gamma: 15 });
  while (rafQueue.length) rafQueue.shift()!();
  assert.equal(setPropCalls, afterConverge, "Unchanged rounded tilt must not rewrite CSS variables");
  assert.ok(afterConverge >= afterRepeat);
});

test("4. viewport-zoom-lock.js は非キャンセル・1本指タッチで classifyZoomTarget（closest）を呼ばず短絡する", () => {
  const src = readApp("public/live/viewport-zoom-lock.js");
  const docListeners = new Map<string, (e: unknown) => void>();
  const win: Record<string, unknown> = {};
  const doc = {
    body: { hasAttribute: (a: string) => a === "data-authenticated" },
    addEventListener(type: string, fn: (e: unknown) => void) {
      docListeners.set(type, fn);
    },
  };
  runInNewContext(src, { window: win, document: doc });

  const touchMove = docListeners.get("touchmove");
  const gestureStart = docListeners.get("gesturestart");
  assert.ok(touchMove);
  assert.ok(gestureStart);

  let closestCalls = 0;
  let prevented = false;
  const target = {
    closest() {
      closestCalls++;
      return null;
    },
  };

  // Single-finger touchmove (normal scroll): must short-circuit before closest()
  touchMove!({
    cancelable: true,
    touches: [{ identifier: 1 }],
    scale: 1,
    target,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(closestCalls, 0, "Single-finger touchmove must not traverse DOM via closest()");
  assert.equal(prevented, false);

  // Non-cancelable gesturestart must also short-circuit before closest()
  gestureStart!({
    cancelable: false,
    target,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(closestCalls, 0, "Non-cancelable gesturestart must not traverse DOM via closest()");
  assert.equal(prevented, false);

  // Two-finger pinch outside calendar/image editor: still prevents default!
  touchMove!({
    cancelable: true,
    touches: [{ identifier: 1 }, { identifier: 2 }],
    scale: 1.1,
    target,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true, "Two-finger pinch must still be prevented");
  assert.ok(closestCalls > 0);
});

test("5. todo-send-swipe.js は cancelable な touchmove で scrollTop / clientHeight / scrollHeight を読まない", () => {
  const src = readApp("public/live/todo-send-swipe.js");
  const docListeners = new Map<string, Set<(e: unknown) => void>>();
  let layoutReads = 0;
  let scrollTopVal = 100;

  const scrollingElement = {
    get scrollTop() {
      layoutReads++;
      return scrollTopVal;
    },
    get clientHeight() {
      layoutReads++;
      return 600;
    },
    get scrollHeight() {
      layoutReads++;
      return 700;
    },
  };
  const button = {
    disabled: false,
    closest: () => null,
    hasAttribute: () => false,
    form: {
      elements: { namedItem: () => null },
      querySelector: (sel: string) => (sel === "textarea" ? { value: "reply" } : null),
    },
  };
  const card = {
    isConnected: true,
    scrollTop: 0,
    dataset: {} as Record<string, string>,
    style: { setProperty() {}, removeProperty() {} },
    contains: (el: unknown) => el === button,
    closest: () => null,
    matches: () => false,
    getBoundingClientRect: () => ({ left: 0, right: 390, top: 100, bottom: 700 }),
    querySelector: (sel: string) => (sel.includes("submit") ? button : null),
  };
  const cards = {
    contains: (el: unknown) => el === button,
    addEventListener() {},
  };
  const doc = {
    hidden: false,
    scrollingElement,
    documentElement: { hasAttribute: () => false },
    getElementById: (id: string) => (id === "cards" ? cards : null),
    querySelector: () => null,
    addEventListener(type: string, fn: (e: unknown) => void) {
      let s = docListeners.get(type);
      if (!s) {
        s = new Set();
        docListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const sandbox = {
    window: { visualViewport: { scale: 1 }, addEventListener() {} },
    document: doc,
    phone: { matches: true },
    reducedMotion: { matches: false },
    currentPage: "todo",
    detailIsOpen: () => false,
    getSelection: () => ({ isCollapsed: true }),
    matchMedia: (q: string) => ({ matches: q.includes("max-width: 800px") }),
    Math,
  };
  runInNewContext(`${src}\ninstallTodoSendSwipe();`, sandbox);

  const touchTarget = {
    closest: (sel: string) => (sel.includes("#cards .deck") ? card : null),
  };
  for (const fn of docListeners.get("touchstart") ?? []) {
    fn({ touches: [{ identifier: 1, clientX: 100, clientY: 500 }], target: touchTarget });
  }
  const readsAfterStart = layoutReads;
  assert.ok(readsAfterStart > 0, "touchstart checks scroll position once");

  let prevented = false;
  for (const fn of docListeners.get("touchmove") ?? []) {
    fn({
      cancelable: true,
      touches: [{ identifier: 1, clientX: 100, clientY: 460 }],
      preventDefault() {
        prevented = true;
      },
    });
  }
  assert.equal(prevented, true);
  assert.equal(card.dataset.sendSwipe, "lifting");
  assert.equal(layoutReads, readsAfterStart, "Cancelable touchmove must not read scrollTop/clientHeight/scrollHeight");

  // Non-cancelable touchmove STILL reads layout to verify stillAtEnd & scrollUnchanged
  for (const fn of docListeners.get("touchmove") ?? []) {
    fn({
      cancelable: false,
      touches: [{ identifier: 1, clientX: 100, clientY: 440 }],
      preventDefault() {},
    });
  }
  assert.ok(layoutReads > readsAfterStart, "Non-cancelable touchmove must still inspect scroll layout");
  assert.equal(card.dataset.sendSwipe, "lifting");

  // Non-cancelable touchmove when scroll moved cancels the swipe cleanly
  scrollTopVal = 50;
  for (const fn of docListeners.get("touchmove") ?? []) {
    fn({
      cancelable: false,
      touches: [{ identifier: 1, clientX: 100, clientY: 400 }],
      preventDefault() {},
    });
  }
  assert.equal(card.dataset.sendSwipe, undefined, "Non-cancelable touchmove after scrolling must reset swipe");
});

test("6. hayate-views.js は遅延子タスクを 1 パスで日付グルーピングし、tasksById Map で O(1) 参照する", () => {
  const src = readApp("public/live/hayate-views.js");
  assert.match(src, /function hayateGroupDelayedChildren\(/);
  assert.match(src, /const tasksById = new Map\(/);
  assert.doesNotMatch(src, /\(overview\?\.tasks \?\? \[\]\)\.find\(/);

  const { hayateGroupDelayedChildren, hayateDayDelayedChildren } = runInNewContext(
    `${src}\n({ hayateGroupDelayedChildren, hayateDayDelayedChildren })`,
    { Intl, Date, Map, Set, Array, Object, Number },
  ) as {
    hayateGroupDelayedChildren: (
      tasks: unknown[],
      projectId: string | null,
    ) => Map<string, Array<{ task: { id: string; number: number }; time: string }>>;
    hayateDayDelayedChildren: (
      tasks: unknown[],
      day: string,
      projectId: string | null,
      excluded?: Set<string>,
    ) => Array<{ task: { id: string; number: number }; time: string }>;
  };

  const tasks = [
    { id: "t1", number: 2, status: "pending", projectId: "p1", stepStartAt: "2026-07-10T01:00:00Z" },
    { id: "t2", number: 1, status: "pending", projectId: "p1", stepStartAt: "2026-07-10T01:00:00Z" },
    { id: "t3", number: 3, status: "pending", projectId: "p2", stepStartAt: "2026-07-10T02:00:00Z" },
    { id: "t4", number: 4, status: "completed", projectId: "p1", stepStartAt: "2026-07-10T03:00:00Z" },
  ];
  const grouped = hayateGroupDelayedChildren(tasks, "p1");
  assert.deepEqual(
    Array.from(grouped.get("2026-07-10") ?? [], (r) => [r.task.id, r.time]),
    [
      ["t2", "10:00"],
      ["t1", "10:00"],
    ],
  );
  assert.deepEqual(
    Array.from(hayateDayDelayedChildren(tasks, "2026-07-10", "p1", new Set(["t2"])), (r) => r.task.id),
    ["t1"],
  );
});

test("7. 未使用のサーバー・共有・UI エクスポートが除去されている", () => {
  const accessSrc = readApp("src/server/tasks/access.ts");
  assert.doesNotMatch(accessSrc, /export function accessibleTaskPredicate\b/);
  assert.doesNotMatch(accessSrc, /export function accessibleBoardIds\b/);
  assert.doesNotMatch(accessSrc, /export function projectEditGuardSql\b/);

  const collabSrc = readApp("src/server/tasks/collaboration.ts");
  assert.doesNotMatch(collabSrc, /export async function workDetail\b/);

  const sharingSrc = readApp("src/shared/sharing.ts");
  assert.doesNotMatch(sharingSrc, /export function isProjectAccessRole\b/);
  assert.doesNotMatch(sharingSrc, /export function isProjectOwner\b/);

  assert.doesNotMatch(readApp("src/shared/seo.ts"), /export const siteTitle\b/);
  assert.doesNotMatch(
    readApp("src/shared/instruction-learning.ts"),
    /export type InstructionLearningProposalStatus\b/,
  );

  const policySrc = readApp("src/server/plans/policy.ts");
  const policyReExports = (policySrc.match(/export\s+(?:type\s+)?\{[\s\S]*?\}\s+from\s+["'][^"']+["'];/g) ?? []).join("\n");
  for (const dead of [
    "releaseHalfPriceDiscount",
    "isPaidPlanId",
    "paidPlanIds",
    "LiveVoicePlanPolicy",
    "PaidPlanId",
    "PlanDefinition",
    "PlanDiscount",
    "PlanUsageState",
    "PlanUsageStatus",
  ]) {
    assert.doesNotMatch(policyReExports, new RegExp(`\\b${dead}\\b`), `plans/policy.ts dead re-export: ${dead}`);
  }

  const boardSrc = readApp("src/ui/board.ts");
  for (const dead of ["agentIconCatalog", "agentIconPresetIds", "defaultAgentColor", "inferAgentIconPreset", "isAgentIconPreset"]) {
    assert.doesNotMatch(boardSrc, new RegExp(`\\b${dead}\\b`), `ui/board.ts dead icon export: ${dead}`);
  }
});

test("8. 未使用 CSS セレクタと未使用 adminStat ビルダーが除去され、共通スピナー定義は維持される", () => {
  const boardCss = readApp("public/live/board.css");
  assert.doesNotMatch(boardCss, /\[data-quick-fields\]/);
  assert.doesNotMatch(boardCss, /\.request-modes\b/);
  assert.doesNotMatch(boardCss, /\.learning-btn-secondary\b/);

  assert.doesNotMatch(readApp("public/live/ambience.css"), /\.s-share-head\b/);

  const loadingCss = readApp("public/live/loading-ui.css");
  assert.doesNotMatch(loadingCss, /\.taka-sk--inline\b/);
  assert.doesNotMatch(loadingCss, /\.taka-inline-spinner\b/);
  assert.doesNotMatch(loadingCss, /\.taka-sk-admin-stat\b/);
  assert.match(loadingCss, /@keyframes taka-inline-spin/);
  assert.match(loadingCss, /\.taka-busy-btn\[data-busy="true"\]::after/);

  const loadingJs = readApp("public/live/loading-ui.js");
  assert.doesNotMatch(loadingJs, /\badminStat\b/);

  assert.doesNotMatch(readRepo("docs/mockups/app.css"), /\.mobile-open-heading\b/);
});

test("9. 未使用変数・到達不能ブランチ・未使用ミューテーションキーが整理されている", () => {
  assert.doesNotMatch(readApp("public/live/requests.js"), /catch \(error\)/);
  assert.doesNotMatch(
    readApp("tests/mutations/menu-icons-design.mjs"),
    /"(boardCss|indexHtml|instructionsJs|settingsLandingCss)"/,
  );
  assert.doesNotMatch(
    readApp("tests/mutations/web-ui-parity.mjs"),
    /\b(workflowCss|boardTs):/,
  );
});
