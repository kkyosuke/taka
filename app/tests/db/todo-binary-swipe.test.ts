import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadBinarySwipe() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/todo-binary-swipe.js", "utf8"), {
    window,
  });
  return window.takaTodoBinarySwipe as {
    BINARY_SWIPE_THRESHOLD: number;
    compactLabel: (text: string) => string;
    binarySwipeSpec: (
      questionType: string | null | undefined,
      replyOptions: string[] | null | undefined,
      ownerTodo?: boolean,
      paused?: boolean,
    ) => {
      mode: string;
      left: { kind: string; value: string; label: string; tone: string };
      right: { kind: string; value: string; label: string; tone: string };
    } | null;
    classifyBinarySwipe: (
      dx: number,
      dy: number,
    ) => { state: "idle" | "cancel" | "dragging" | "armed"; side: "left" | "right" | null; progress: number };
  };
}

test("binarySwipeSpec は review・permission・2択 choice のみを対象にし、3択・text・自分タスク・停止中は除外する", () => {
  const { binarySwipeSpec, compactLabel } = loadBinarySwipe();

  const review = binarySwipeSpec("review", null);
  assert.ok(review);
  assert.equal(review.mode, "review");
  assert.equal(review.left.value, "request_changes");
  assert.equal(review.right.value, "approve");

  const permission = binarySwipeSpec("permission", null);
  assert.ok(permission);
  assert.equal(permission.mode, "permission");
  assert.equal(permission.left.value, "deny");
  assert.equal(permission.right.value, "allow");

  const choice = binarySwipeSpec("choice", ["案Aで進める", "案Bにする"]);
  assert.ok(choice);
  assert.equal(choice.mode, "choice");
  assert.equal(choice.right.value, "案Aで進める");
  assert.equal(choice.left.value, "案Bにする");

  // Long option labels are compactly truncated for the swipe stamp/cue.
  assert.equal(compactLabel("とても長い選択肢のラベルテキストを短縮表示する"), "とても長い選択肢のラベルテキ…");

  // Exclusions: 3+ choices, 1 choice, blank option, text, legacy null, ownerTodo, paused.
  assert.equal(binarySwipeSpec("choice", ["A", "B", "C"]), null);
  assert.equal(binarySwipeSpec("choice", ["A"]), null);
  assert.equal(binarySwipeSpec("choice", ["A", "   "]), null);
  assert.equal(binarySwipeSpec("text", null), null);
  assert.equal(binarySwipeSpec(null, ["承認", "修正依頼"]), null);
  assert.equal(binarySwipeSpec("review", null, true, false), null);
  assert.equal(binarySwipeSpec("permission", null, false, true), null);
});

test("classifyBinarySwipe は横スワイプのしきい値・縦スクロール優先・上スワイプ干渉防止を正しく判定する", () => {
  const { classifyBinarySwipe, BINARY_SWIPE_THRESHOLD } = loadBinarySwipe();
  assert.equal(BINARY_SWIPE_THRESHOLD, 84);

  assert.deepEqual({ ...classifyBinarySwipe(4, 3) }, { state: "idle", side: null, progress: 0 });
  // Vertical movement dominates -> cancel so scroll and upward send-swipe remain free.
  assert.equal(classifyBinarySwipe(20, -40).state, "cancel");
  assert.equal(classifyBinarySwipe(30, 30).state, "cancel");

  // Dragging below threshold.
  const dragging = classifyBinarySwipe(42, 4);
  assert.equal(dragging.state, "dragging");
  assert.equal(dragging.side, "right");
  assert.equal(dragging.progress, 0.5);

  // Armed right / left at threshold.
  const rightArmed = classifyBinarySwipe(84, 5);
  assert.equal(rightArmed.state, "armed");
  assert.equal(rightArmed.side, "right");
  assert.equal(rightArmed.progress, 1);

  const leftArmed = classifyBinarySwipe(-96, -10);
  assert.equal(leftArmed.state, "armed");
  assert.equal(leftArmed.side, "left");
  assert.equal(leftArmed.progress, 1);
});
