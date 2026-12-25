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

test("ボトムシートの閉じ判定と利き手正規化が境界値・不正値を正しく処理する", () => {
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

  // Handedness defaults safely to "right".
  assert.equal(normalizeHandedness("left"), "left");
  assert.equal(normalizeHandedness("right"), "right");
  assert.equal(normalizeHandedness(""), "right");
  assert.equal(normalizeHandedness("center"), "right");
  assert.equal(normalizeHandedness(null), "right");

  // Drag dismiss thresholds (distance or fast fling).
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

  // Sheet eligibility excludes full-screen editors and discard confirmations.
  assert.equal(isEligibleSheet(null), false);
  assert.equal(
    isEligibleSheet({ matches: (sel) => sel.includes(".work-dialog") }),
    true,
  );
  assert.equal(
    isEligibleSheet({ matches: (sel) => sel.includes(".image-editor") || sel.includes(".work-dialog") }),
    false,
  );
});
