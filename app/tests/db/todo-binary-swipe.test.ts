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
    exitMotion: (dx: number, velocity: number, width: number) => {
      from: string; to: string; duration: number; easing: string;
    };
    compactLabel: (text: string) => string;
    binarySwipeSpec: (
      questionType: string | null | undefined,
      replyOptions: string[] | null | undefined,
      ownerTodo?: boolean,
      paused?: boolean,
    ) => {
      mode: string;
      left: { kind: string; value: string; label: string; tone: string; approval?: boolean };
      right: { kind: string; value: string; label: string; tone: string; approval?: boolean };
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
  assert.equal(review.right.approval, true);
  assert.equal(review.left.approval, undefined);
  assert.equal(binarySwipeSpec("permission", null)?.right.approval, undefined);
  assert.equal(binarySwipeSpec("choice", ["approve", "承認"])?.right.approval, undefined);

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

test("カードの退場は離した位置と傾きを引き継ぎ、同じ向きに速く払ったときだけ加速する", () => {
  const { exitMotion } = loadBinarySwipe();
  for (const side of [-1, 1]) {
    const dx = side * 124;
    const held = exitMotion(dx, 0, 390);
    const flick = exitMotion(dx, side * 2, 390);
    assert.equal(flick.from, `translate3d(${dx}px,0,0) rotate(${9 * Math.tanh(dx / 190)}deg)`);
    assert.equal(flick.from, held.from);
    assert.ok(flick.to.startsWith(`translate3d(${side * 468}px,`));
    assert.ok(flick.duration < held.duration);
    assert.notEqual(flick.easing, held.easing);
    assert.equal(exitMotion(dx, -side * 3, 390).duration, held.duration);
    assert.ok(exitMotion(side * 470, side * 5, 390).to.startsWith(`translate3d(${side * 550}px,`));
    assert.equal(exitMotion(dx, side * 12, 390).duration, 160);
    assert.equal(exitMotion(dx, 0, 800).duration, 320);
  }
});

test("Todo カードは左右スワイプガイド（.todo-binary-cue）を表示せず、ライト／ダーク両対応の整理されたボタン UI を保つ", () => {
  const binaryJs = readFileSync("public/live/todo-binary-swipe.js", "utf8");
  const boardCss = readFileSync("public/live/board.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");

  assert.doesNotMatch(binaryJs, /cue\.className\s*=\s*"todo-binary-cue"/);
  assert.doesNotMatch(binaryJs, /スワイプで判断/);
  assert.doesNotMatch(boardCss, /\.todo-binary-cue\b/);
  assert.match(binaryJs, /stamp\.className\s*=\s*"todo-swipe-stamp"/);

  // Unified segmented tray & grouped Skip/Send bar in light mode
  assert.match(boardCss, /\.review-decision__choices\s*\{[^}]*background:\s*#eff4fc;/);
  assert.match(boardCss, /#cards \.deck \.reply\s*\{[^}]*border-top:\s*1px solid #e5edf8;/);
  assert.match(boardCss, /#cards \.deck \.reply \.skip\s*\{[^}]*border-radius:\s*14px;/);
  assert.match(boardCss, /#cards \.deck \.reply button\[type="submit"\]\s*\{[^}]*border-radius:\s*14px;/);

  // Cohesive dark mode styling for decision choices, reply options, and Skip/Send buttons
  assert.match(ambienceCss, /& \.review-decision__choices\s*\{[^}]*background:\s*#0f1f3a;/);
  assert.match(ambienceCss, /& \.reply-options button\s*\{[^}]*background:\s*#1a3157;/);
  assert.match(ambienceCss, /& \.reply \.skip\s*\{[^}]*background:\s*#1b3155;/);

  // Mobile submit buttons MUST keep an opaque background-color alongside gradients, and
  // self-assigned owner Todo cards MUST preserve their emerald #0b7a61 submit CTA in light & dark modes.
  assert.match(
    boardCss,
    /#cards \.deck \.reply button\[type="submit"\]\s*\{[^}]*background-color:\s*#1b4ec4;[^}]*background-image:\s*linear-gradient/,
  );
  assert.match(
    boardCss,
    /#cards \.deck \.owner-complete-form button\[type="submit"\]\.owner-complete-submit,\s*\.owner-complete-form \.owner-complete-submit\s*\{[^}]*background-color:\s*#0b7a61;[^}]*background-image:\s*none;/,
  );
  assert.match(
    ambienceCss,
    /& \.reply button\[type=submit\]\s*\{[^}]*background-color:\s*#2056cf;[^}]*background-image:\s*linear-gradient/,
  );
  assert.match(
    ambienceCss,
    /& \.owner-complete-form button\[type=submit\]\.owner-complete-submit\s*\{[^}]*background-color:\s*#0b7a61;[^}]*background-image:\s*none;/,
  );
});
