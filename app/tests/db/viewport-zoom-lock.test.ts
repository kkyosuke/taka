import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadZoomLock() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/viewport-zoom-lock.js", "utf8"), { window });
  return window.takaZoomLock as {
    CALENDAR_PINCH_SELECTOR: string;
    IMAGE_EDITOR_ZOOM_SELECTOR: string;
    classifyZoomTarget: (target: unknown) => { inCalendar: boolean; inImageEditor: boolean };
    shouldPreventTouchZoom: (opts: Record<string, unknown> | null) => boolean;
    shouldPreventGestureZoom: (opts: Record<string, unknown> | null) => boolean;
    attach: (doc?: Record<string, unknown>) => boolean;
  };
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

  // Attach only activates on authenticated board documents
  const listeners: string[] = [];
  const fakeDoc = {
    body: { hasAttribute: (name: string) => name === "data-authenticated" },
    addEventListener: (type: string) => listeners.push(type),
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
  assert.deepEqual(listeners, ["touchstart", "touchmove", "gesturestart", "gesturechange"]);
});

test("ボード HTML の viewport メタタグと CSS touch-action がブラウザ標準のピンチ拡大を許可しない", () => {
  const indexHtml = readFileSync("../docs/mockups/index.html", "utf8");
  assert.match(indexHtml, /maximum-scale=1,user-scalable=no/);

  const boardCss = readFileSync("public/live/board.css", "utf8");
  const hayateCss = readFileSync("public/live/hayate.css", "utf8");
  assert.equal(boardCss.includes("pinch-zoom"), false);
  assert.equal(hayateCss.includes("pinch-zoom"), false);
  assert.match(boardCss, /touch-action:\s*pan-x pan-y;/);
});
