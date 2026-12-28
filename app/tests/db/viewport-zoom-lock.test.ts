import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

type ListenerEntry = {
  type: string;
  fn: (event: Record<string, unknown>) => void;
  options: Record<string, unknown> | undefined;
};

type ZoomLockApi = {
  CALENDAR_PINCH_SELECTOR: string;
  IMAGE_EDITOR_ZOOM_SELECTOR: string;
  DOUBLE_TAP_WINDOW_MS: number;
  DOUBLE_TAP_MAX_DISTANCE_PX: number;
  TAP_MAX_MOVE_PX: number;
  TAP_MAX_DURATION_MS: number;
  classifyZoomTarget: (target: unknown) => { inCalendar: boolean; inImageEditor: boolean };
  classifyTapTarget: (target: unknown) => {
    inImageEditor: boolean;
    inEditable: boolean;
    interactive: Record<string, unknown> | null;
  };
  shouldPreventTouchZoom: (opts: Record<string, unknown> | null) => boolean;
  shouldPreventGestureZoom: (opts: Record<string, unknown> | null) => boolean;
  shouldPreventDoubleTap: (opts: Record<string, unknown> | null) => boolean;
  resetTapState: () => void;
  attach: (doc?: Record<string, unknown>) => boolean;
};

function loadZoomLock(clock?: () => number) {
  const window: Record<string, unknown> = {};
  const sandbox: Record<string, unknown> = { window };
  if (clock) {
    sandbox.Date = { now: clock };
  }
  runInNewContext(readFileSync("public/live/viewport-zoom-lock.js", "utf8"), sandbox);
  return window.takaZoomLock as ZoomLockApi;
}

test("画面全体の2本指拡大縮小抑止は通常画面を止めつつ、1本指操作・カレンダーピンチ・画像編集ズームを正しく除外する", () => {
  const lock = loadZoomLock();

  assert.equal(lock.CALENDAR_PINCH_SELECTOR, "[data-calendar-stage]");
  assert.equal(lock.IMAGE_EDITOR_ZOOM_SELECTOR, ".image-editor .image-stage");

  // Target classification (elements, text nodes, null)
  const makeEl = (matches: string[]) => ({
    closest: (selector: string) => (matches.includes(selector) ? {} : null),
  });
  assert.deepEqual(
    { ...lock.classifyZoomTarget(makeEl(["[data-calendar-stage]"])) },
    { inCalendar: true, inImageEditor: false },
  );
  assert.deepEqual(
    { ...lock.classifyZoomTarget(makeEl([".image-editor .image-stage"])) },
    { inCalendar: false, inImageEditor: true },
  );
  assert.deepEqual(
    { ...lock.classifyZoomTarget({ nodeType: 3, parentElement: makeEl(["[data-calendar-stage]"]) }) },
    { inCalendar: true, inImageEditor: false },
  );
  assert.deepEqual(
    { ...lock.classifyZoomTarget(null) },
    { inCalendar: false, inImageEditor: false },
  );

  // Touch zoom blocking rules
  assert.equal(
    lock.shouldPreventTouchZoom({
      touchesLength: 2,
      scale: 1,
      inCalendar: false,
      inImageEditor: false,
      cancelable: true,
    }),
    true,
  );
  assert.equal(
    lock.shouldPreventTouchZoom({
      touchesLength: 1,
      scale: 1.2,
      inCalendar: false,
      inImageEditor: false,
      cancelable: true,
    }),
    true,
  );
  // Single-finger normal scroll / tap must never be blocked
  assert.equal(
    lock.shouldPreventTouchZoom({
      touchesLength: 1,
      scale: 1,
      inCalendar: false,
      inImageEditor: false,
      cancelable: true,
    }),
    false,
  );
  assert.equal(
    lock.shouldPreventTouchZoom({
      touchesLength: 1,
      scale: NaN,
      inCalendar: false,
      inImageEditor: false,
      cancelable: true,
    }),
    false,
  );
  // Non-cancelable events are skipped safely
  assert.equal(
    lock.shouldPreventTouchZoom({
      touchesLength: 2,
      scale: 1.4,
      inCalendar: false,
      inImageEditor: false,
      cancelable: false,
    }),
    false,
  );
  // Calendar pinch and image editor are exempted from touch blocking
  assert.equal(
    lock.shouldPreventTouchZoom({
      touchesLength: 2,
      scale: 1.3,
      inCalendar: true,
      inImageEditor: false,
      cancelable: true,
    }),
    false,
  );
  assert.equal(
    lock.shouldPreventTouchZoom({
      touchesLength: 2,
      scale: 1.3,
      inCalendar: false,
      inImageEditor: true,
      cancelable: true,
    }),
    false,
  );
  assert.equal(lock.shouldPreventTouchZoom(null), false);

  // Safari gesture* events: block on normal pages AND over calendar (prevents page zoom while calendar handles touch pinch),
  // but preserve inside image editor.
  assert.equal(lock.shouldPreventGestureZoom({ inImageEditor: false, cancelable: true }), true);
  assert.equal(lock.shouldPreventGestureZoom({ inImageEditor: true, cancelable: true }), false);
  assert.equal(lock.shouldPreventGestureZoom({ inImageEditor: false, cancelable: false }), false);
  assert.equal(lock.shouldPreventGestureZoom(null), false);

  // Attach only activates on authenticated board documents with capture on pinch/gesture listeners
  const listeners: ListenerEntry[] = [];
  const fakeDoc = {
    body: { hasAttribute: (name: string) => name === "data-authenticated" },
    addEventListener: (
      type: string,
      fn: (event: Record<string, unknown>) => void,
      options?: Record<string, unknown>,
    ) => listeners.push({ type, fn, options }),
  };
  const unauthDoc = {
    body: { hasAttribute: () => false },
    addEventListener: () => {
      throw new Error("should not attach on unauthenticated page");
    },
  };
  assert.equal(lock.attach(unauthDoc), false);
  assert.equal(lock.attach(fakeDoc), true);
  assert.equal(lock.attach(fakeDoc), false);
  assert.deepEqual(
    listeners.map((entry) => entry.type),
    ["touchstart", "touchmove", "touchend", "touchcancel", "gesturestart", "gesturechange", "gestureend"],
  );
  for (const captureType of ["touchstart", "touchmove", "gesturestart", "gesturechange", "gestureend"]) {
    const entry = listeners.find((item) => item.type === captureType);
    assert.deepEqual(
      entry?.options ? { ...entry.options } : undefined,
      { passive: false, capture: true },
      `${captureType} must use passive:false, capture:true`,
    );
  }
  const touchEndOpts = listeners.find((item) => item.type === "touchend")?.options;
  const touchCancelOpts = listeners.find((item) => item.type === "touchcancel")?.options;
  assert.deepEqual(touchEndOpts ? { ...touchEndOpts } : undefined, { passive: false });
  assert.deepEqual(touchCancelOpts ? { ...touchCancelOpts } : undefined, { passive: true });
});

test("ダブルタップ拡大抑止は近接連続タップのみを止め、編集欄・画像編集・長押し・スクロール・離れた連続タップを阻害しない", () => {
  let nowMs = 1000;
  const lock = loadZoomLock(() => nowMs);

  // Pure boundary checks for shouldPreventDoubleTap
  assert.equal(lock.DOUBLE_TAP_WINDOW_MS, 350);
  assert.equal(lock.DOUBLE_TAP_MAX_DISTANCE_PX, 44);
  assert.equal(
    lock.shouldPreventDoubleTap({
      cancelable: true,
      now: 1350,
      lastTap: { x: 100, y: 200, time: 1000 },
      x: 144,
      y: 200,
      inEditable: false,
      inImageEditor: false,
    }),
    true,
  );
  // Just outside 350ms window
  assert.equal(
    lock.shouldPreventDoubleTap({
      cancelable: true,
      now: 1351,
      lastTap: { x: 100, y: 200, time: 1000 },
      x: 100,
      y: 200,
      inEditable: false,
      inImageEditor: false,
    }),
    false,
  );
  // Just outside 44px distance
  assert.equal(
    lock.shouldPreventDoubleTap({
      cancelable: true,
      now: 1200,
      lastTap: { x: 100, y: 200, time: 1000 },
      x: 145,
      y: 200,
      inEditable: false,
      inImageEditor: false,
    }),
    false,
  );
  // Negative clock jump / NaN / null / editable / imageEditor / non-cancelable
  assert.equal(
    lock.shouldPreventDoubleTap({
      cancelable: true,
      now: 999,
      lastTap: { x: 100, y: 200, time: 1000 },
      x: 100,
      y: 200,
      inEditable: false,
      inImageEditor: false,
    }),
    false,
  );
  assert.equal(
    lock.shouldPreventDoubleTap({
      cancelable: true,
      now: 1100,
      lastTap: { x: 100, y: 200, time: 1000 },
      x: 100,
      y: 200,
      inEditable: true,
      inImageEditor: false,
    }),
    false,
  );
  assert.equal(
    lock.shouldPreventDoubleTap({
      cancelable: true,
      now: 1100,
      lastTap: { x: 100, y: 200, time: 1000 },
      x: 100,
      y: 200,
      inEditable: false,
      inImageEditor: true,
    }),
    false,
  );
  assert.equal(
    lock.shouldPreventDoubleTap({
      cancelable: false,
      now: 1100,
      lastTap: { x: 100, y: 200, time: 1000 },
      x: 100,
      y: 200,
      inEditable: false,
      inImageEditor: false,
    }),
    false,
  );
  assert.equal(lock.shouldPreventDoubleTap(null), false);

  // Runtime event sequence checks
  const handlers = new Map<string, (event: Record<string, unknown>) => void>();
  lock.attach({
    body: { hasAttribute: (name: string) => name === "data-authenticated" },
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => handlers.set(type, fn),
  });

  const makeTarget = (opts: {
    editable?: boolean;
    imageEditor?: boolean;
    interactive?: Record<string, unknown> | null;
    labelControl?: Record<string, unknown> | null;
    onClosest?: () => void;
  }) => ({
    closest(selector: string) {
      opts.onClosest?.();
      if (selector === ".image-editor .image-stage") return opts.imageEditor ? {} : null;
      if (selector.includes("textarea")) return opts.editable ? {} : null;
      if (selector === "label") {
        return opts.labelControl ? { control: opts.labelControl } : null;
      }
      if (selector.includes("button")) return opts.interactive ?? null;
      return null;
    },
  });

  const fireTap = (target: Record<string, unknown>, x: number, y: number, holdMs = 30, extra?: {
    moveDx?: number;
    endDx?: number;
    defaultPrevented?: boolean;
    cancelable?: boolean;
  }) => {
    let prevented = false;
    handlers.get("touchstart")!({
      cancelable: true,
      touches: [{ clientX: x, clientY: y }],
      scale: 1,
      target,
      preventDefault() {
        prevented = true;
      },
    });
    if (extra?.moveDx) {
      handlers.get("touchmove")!({
        cancelable: true,
        touches: [{ clientX: x + extra.moveDx, clientY: y }],
        scale: 1,
        target,
        preventDefault() {
          prevented = true;
        },
      });
    }
    nowMs += holdMs;
    handlers.get("touchend")!({
      cancelable: extra?.cancelable ?? true,
      defaultPrevented: extra?.defaultPrevented ?? false,
      touches: [],
      changedTouches: [{ clientX: x + (extra?.endDx ?? extra?.moveDx ?? 0), clientY: y }],
      target,
      preventDefault() {
        prevented = true;
      },
    });
    return prevented;
  };

  // 1. Single tap must NOT traverse DOM via closest() and must NOT preventDefault()
  let singleClosestCalls = 0;
  const plain = makeTarget({ onClosest: () => singleClosestCalls++ });
  assert.equal(fireTap(plain, 120, 220), false);
  assert.equal(singleClosestCalls, 0);

  // 2. Second tap within 350ms and 44px on plain area prevents double-tap zoom
  nowMs += 150;
  assert.equal(fireTap(plain, 126, 224), true);

  // 3. Enabled interactive button prevents double-tap zoom AND triggers click with detail: 1 & tap coordinates
  lock.resetTapState();
  let buttonClicks = 0;
  const enabledBtn = {
    isConnected: true,
    disabled: false,
    matches: () => false,
    getAttribute: () => null,
    click() {
      buttonClicks++;
    },
  };
  const btnTarget = makeTarget({ interactive: enabledBtn });
  assert.equal(fireTap(btnTarget, 80, 120), false);
  nowMs += 120;
  assert.equal(fireTap(btnTarget, 82, 121), true);
  assert.equal(buttonClicks, 1);

  // When MouseEvent & dispatchEvent are available, synthetic tap click must carry detail: 1 and tap coordinates
  const dispatched: Array<{ type: string; init: Record<string, unknown> }> = [];
  class FakeMouseEvent {
    type: string;
    init: Record<string, unknown>;
    constructor(type: string, init: Record<string, unknown>) {
      this.type = type;
      this.init = init;
    }
  }
  const win2: Record<string, unknown> = {};
  let now2 = 2000;
  runInNewContext(readFileSync("public/live/viewport-zoom-lock.js", "utf8"), {
    window: win2,
    Date: { now: () => now2 },
    MouseEvent: FakeMouseEvent,
  });
  const lock2 = win2.takaZoomLock as ZoomLockApi;
  const h2 = new Map<string, (event: Record<string, unknown>) => void>();
  lock2.attach({
    body: { hasAttribute: (name: string) => name === "data-authenticated" },
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => h2.set(type, fn),
  });
  const domBtn = {
    isConnected: true,
    disabled: false,
    dispatchEvent(ev: FakeMouseEvent) {
      dispatched.push({ type: ev.type, init: ev.init });
      return true;
    },
    click() {
      throw new Error("should use dispatchEvent(MouseEvent) when available");
    },
  };
  const domBtnTarget = makeTarget({ interactive: domBtn });
  const fireTap2 = (x: number, y: number) => {
    h2.get("touchstart")!({ cancelable: true, touches: [{ clientX: x, clientY: y }], scale: 1, target: domBtnTarget, preventDefault() {} });
    now2 += 20;
    let prevented = false;
    h2.get("touchend")!({
      cancelable: true,
      defaultPrevented: false,
      touches: [],
      changedTouches: [{ clientX: x, clientY: y }],
      target: domBtnTarget,
      preventDefault() {
        prevented = true;
      },
    });
    return prevented;
  };
  assert.equal(fireTap2(90, 140), false);
  now2 += 100;
  assert.equal(fireTap2(93, 142), true);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, "click");
  assert.deepEqual(
    { ...dispatched[0].init },
    { bubbles: true, cancelable: true, composed: true, detail: 1, clientX: 93, clientY: 142 },
  );

  // 4. Disabled or aria-disabled button prevents zoom WITHOUT firing click()
  lock.resetTapState();
  let disabledClicks = 0;
  const disabledBtn = {
    isConnected: true,
    disabled: true,
    click() {
      disabledClicks++;
    },
  };
  const disabledTarget = makeTarget({ interactive: disabledBtn });
  assert.equal(fireTap(disabledTarget, 80, 120), false);
  nowMs += 100;
  assert.equal(fireTap(disabledTarget, 80, 120), true);
  assert.equal(disabledClicks, 0);

  lock.resetTapState();
  let ariaDisabledClicks = 0;
  const ariaDisabledBtn = {
    isConnected: true,
    disabled: false,
    getAttribute: (name: string) => (name === "aria-disabled" ? "true" : null),
    click() {
      ariaDisabledClicks++;
    },
  };
  const ariaDisabledTarget = makeTarget({ interactive: ariaDisabledBtn });
  assert.equal(fireTap(ariaDisabledTarget, 80, 120), false);
  nowMs += 100;
  assert.equal(fireTap(ariaDisabledTarget, 80, 120), true);
  assert.equal(ariaDisabledClicks, 0);

  // 5. Editable input / textarea and label bound to editable input are NOT blocked
  lock.resetTapState();
  const editableTarget = makeTarget({ editable: true });
  assert.equal(fireTap(editableTarget, 100, 100), false);
  nowMs += 100;
  assert.equal(fireTap(editableTarget, 100, 100), false);

  lock.resetTapState();
  const labelForTextTarget = makeTarget({
    labelControl: { matches: () => true },
    interactive: enabledBtn,
  });
  assert.equal(fireTap(labelForTextTarget, 100, 100), false);
  nowMs += 100;
  assert.equal(fireTap(labelForTextTarget, 100, 100), false);

  // 6. Image editor stage is NOT blocked on double-tap
  lock.resetTapState();
  const editorTarget = makeTarget({ imageEditor: true });
  assert.equal(fireTap(editorTarget, 100, 100), false);
  nowMs += 100;
  assert.equal(fireTap(editorTarget, 100, 100), false);

  // 7. Distant taps (>44px) are NOT treated as double-tap
  lock.resetTapState();
  assert.equal(fireTap(plain, 50, 200), false);
  nowMs += 120;
  assert.equal(fireTap(plain, 140, 200), false);

  // 8. Scroll drag (>10px move) and long press (>350ms) and already-defaultPrevented touchend are NOT blocked
  lock.resetTapState();
  assert.equal(fireTap(plain, 100, 200), false);
  nowMs += 100;
  assert.equal(fireTap(plain, 100, 200, 20, { moveDx: 24 }), false);

  lock.resetTapState();
  assert.equal(fireTap(plain, 100, 200), false);
  nowMs += 100;
  assert.equal(fireTap(plain, 100, 200, 400), false);

  lock.resetTapState();
  buttonClicks = 0;
  assert.equal(fireTap(btnTarget, 80, 120), false);
  nowMs += 100;
  assert.equal(fireTap(btnTarget, 80, 120, 20, { defaultPrevented: true }), false);
  assert.equal(buttonClicks, 0);

  // 9. gestureend prevents default and resets tap history
  lock.resetTapState();
  assert.equal(fireTap(plain, 100, 200), false);
  let gestureEndPrevented = false;
  handlers.get("gestureend")!({
    cancelable: true,
    target: plain,
    preventDefault() {
      gestureEndPrevented = true;
    },
  });
  assert.equal(gestureEndPrevented, true);
  nowMs += 100;
  assert.equal(fireTap(plain, 100, 200), false);
});

test("ボード HTML の viewport メタタグと CSS touch-action・入力フォントサイズが iPhone Safari の拡大縮小を許可しない", () => {
  const indexHtml = readFileSync("../docs/mockups/index.html", "utf8");
  assert.match(indexHtml, /minimum-scale=1,maximum-scale=1,user-scalable=no/);

  const boardCss = readFileSync("public/live/board.css", "utf8");
  const hayateCss = readFileSync("public/live/hayate.css", "utf8");
  const todoGreetingCss = readFileSync("public/live/todo-greeting.css", "utf8");
  const todoFlightCss = readFileSync("public/live/todo-flight.css", "utf8");
  const workflowCss = readFileSync("public/live/workflow.css", "utf8");
  const imageEditorCss = readFileSync("public/live/image-editor.css", "utf8");
  const filtersCss = readFileSync("../docs/mockups/filters.css", "utf8");
  const instructionsCss = readFileSync("public/live/instructions.css", "utf8");

  for (const [name, css] of [
    ["board.css", boardCss],
    ["hayate.css", hayateCss],
    ["todo-greeting.css", todoGreetingCss],
    ["todo-flight.css", todoFlightCss],
    ["workflow.css", workflowCss],
    ["image-editor.css", imageEditorCss],
  ] as const) {
    assert.equal(css.includes("pinch-zoom"), false, `${name} must not allow pinch-zoom`);
    assert.doesNotMatch(
      css,
      /touch-action\s*:\s*manipulation/,
      `${name} must use pan-x pan-y instead of manipulation (which re-enables pinch-zoom)`,
    );
  }

  // Global authenticated touch-action & text-size-adjust must exist outside @media (max-width: 800px) (landscape iPhone!)
  const firstMediaIdx = boardCss.indexOf("@media (max-width: 800px)");
  assert.ok(firstMediaIdx > 0);
  const topBoardCss = boardCss.slice(0, firstMediaIdx);
  assert.match(topBoardCss, /-webkit-text-size-adjust:\s*100%;/);
  assert.match(topBoardCss, /body\[data-authenticated\]\s+\*/);
  assert.match(topBoardCss, /touch-action:\s*pan-x pan-y;/);
  assert.match(topBoardCss, /font-size:\s*max\(16px,\s*1em\);/);

  // Specific inputs/textareas that previously could fall under 16px on iPhone Safari
  assert.match(filtersCss, /\.task-filter-bar__query\s+input\s*\{[^}]*font-size:\s*16px;/);
  assert.match(boardCss, /\.radio-briefing__draft\s+textarea\s*\{[^}]*font-size:\s*16px;/);
  assert.match(
    instructionsCss,
    /#board-instructions\s+textarea\s*\{[^}]*font-size:\s*max\(16px,\s*calc\(16px\s*\*\s*var\(--taka-text-scale,\s*1\)\)\);/,
  );
});
