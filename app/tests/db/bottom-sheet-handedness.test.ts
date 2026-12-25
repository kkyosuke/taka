import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadBottomSheet() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/bottom-sheet.js", "utf8"), {
    window,
  });
  return window.takaBottomSheet as {
    SHEET_DISMISS_DISTANCE: number;
    SHEET_FLING_DISTANCE: number;
    SHEET_FLING_VELOCITY: number;
    normalizeHandedness: (value: unknown) => "right" | "left";
    shouldDismissSheet: (dy: number, velocity?: number) => boolean;
    isEligibleSheet: (el: { matches?: (sel: string) => boolean } | null) => boolean;
  };
}

function loadLaterFlick() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/later.js", "utf8"), {
    window,
    Intl,
  });
  return window.takaLaterFlick as {
    FLICK_OPEN_UP_PX: number;
    shouldOpenSkipFlick: (dx: number, dy: number) => boolean;
    anchorPopupBox: (
      triggerRect: { left: number; right: number; top: number; bottom: number; width: number; height: number },
      popupSize: { width: number; height: number },
      viewport: { width: number; height: number },
    ) => { left: number; top: number; align: "left" | "right" };
    pickFlickOptionIndex: (
      rects: Array<{ left: number; right: number; top: number; bottom: number }>,
      x: number,
      y: number,
      padX?: number,
    ) => number;
  };
}

test("ボトムシートの閉じ判定・対象分離（案D）と利き手正規化が境界値を正しく処理する", () => {
  const {
    SHEET_DISMISS_DISTANCE,
    SHEET_FLING_DISTANCE,
    SHEET_FLING_VELOCITY,
    normalizeHandedness,
    shouldDismissSheet,
    isEligibleSheet,
  } = loadBottomSheet();

  assert.equal(SHEET_DISMISS_DISTANCE, 84);
  assert.equal(SHEET_FLING_DISTANCE, 36);
  assert.equal(SHEET_FLING_VELOCITY, 0.45);

  assert.equal(normalizeHandedness("left"), "left");
  assert.equal(normalizeHandedness("right"), "right");
  assert.equal(normalizeHandedness(""), "right");
  assert.equal(normalizeHandedness("center"), "right");
  assert.equal(normalizeHandedness(null), "right");

  assert.equal(shouldDismissSheet(0, 1), false);
  assert.equal(shouldDismissSheet(-120, 1), false);
  assert.equal(shouldDismissSheet(Number.NaN, 1), false);
  assert.equal(shouldDismissSheet(Number.POSITIVE_INFINITY, 0), false);
  assert.equal(shouldDismissSheet("100" as unknown as number, 0), false);
  assert.equal(shouldDismissSheet(83, 0.2), false);
  assert.equal(shouldDismissSheet(84, 0), true);
  assert.equal(shouldDismissSheet(35, 0.9), false);
  assert.equal(shouldDismissSheet(36, 0.44), false);
  assert.equal(shouldDismissSheet(36, 0.45), true);

  // Heavy sheets are eligible; full-screen editors and quick button-anchored later-popup are excluded.
  assert.equal(isEligibleSheet(null), false);
  assert.equal(isEligibleSheet({ matches: (sel) => sel.includes(".work-dialog") }), true);
  assert.equal(isEligibleSheet({ matches: (sel) => sel.includes(".later-popup") }), false);
  assert.equal(
    isEligibleSheet({ matches: (sel) => sel.includes(".image-editor") || sel.includes(".work-dialog") }),
    false,
  );
});

test("スキップ上フリック期間選択とトリガー位置基準アンカー配置が正しく動作する", () => {
  const { FLICK_OPEN_UP_PX, shouldOpenSkipFlick, anchorPopupBox, pickFlickOptionIndex } = loadLaterFlick();
  assert.equal(FLICK_OPEN_UP_PX, 20);

  // Upward flick requires >= 20px upward and vertical dominance (> 1.1x horizontal).
  assert.equal(shouldOpenSkipFlick(0, -19), false);
  assert.equal(shouldOpenSkipFlick(0, -20), true);
  assert.equal(shouldOpenSkipFlick(20, -20), false);
  assert.equal(shouldOpenSkipFlick(10, -24), true);
  assert.equal(shouldOpenSkipFlick(0, 30), false);

  // Left-side trigger (Skip button) anchors popup directly above it, left-aligned inward.
  const leftAnchor = anchorPopupBox(
    { left: 20, right: 150, top: 680, bottom: 732, width: 130, height: 52 },
    { width: 220, height: 180 },
    { width: 390, height: 844 },
  );
  assert.deepEqual({ ...leftAnchor }, { left: 20, top: 490, align: "left" });

  // Right-side trigger ("あとで" button) aligns right edge inward and drops below if near top.
  const rightTopAnchor = anchorPopupBox(
    { left: 300, right: 368, top: 80, bottom: 112, width: 68, height: 32 },
    { width: 220, height: 180 },
    { width: 390, height: 844 },
  );
  assert.deepEqual({ ...rightTopAnchor }, { left: 148, top: 122, align: "right" });

  // Hit-testing flick option buttons with horizontal forgiveness.
  const rects = [
    { left: 40, right: 140, top: 520, bottom: 564 },
    { left: 150, right: 250, top: 520, bottom: 564 },
  ];
  assert.equal(pickFlickOptionIndex(rects, 90, 540), 0);
  assert.equal(pickFlickOptionIndex(rects, 20, 540, 24), 0);
  assert.equal(pickFlickOptionIndex(rects, 200, 540), 1);
  assert.equal(pickFlickOptionIndex(rects, 90, 620), -1);
});
