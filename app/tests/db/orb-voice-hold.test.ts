import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadOrbVoiceHold() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/hayate.js", "utf8"), {
    window,
  });
  return window.takaOrbVoiceHold as {
    ORB_VOICE_HOLD_MS: number;
    ORB_VOICE_DRIFT_PX: number;
    shouldArmOrbVoiceHold: (holdPointer: unknown) => boolean;
    classifyOrbVoiceHoldMove: (dx: number, dy: number) => "charging" | "cancel";
    canStartOrbVoiceHold: (
      orbHoldAction: "live" | "ptt",
      hasLive: boolean,
      hasSpeechRecognition: boolean,
    ) => boolean;
    shouldCancelOrbVoiceHoldOnPointerCancel: (
      holdPointer: unknown,
      hasActiveTouch: boolean,
    ) => boolean;
  };
}

test("オーブ 2 段階長押し判定は主ポインタ条件・座標検証・指ぶれ境界を正しく処理する", () => {
  const {
    ORB_VOICE_HOLD_MS,
    ORB_VOICE_DRIFT_PX,
    shouldArmOrbVoiceHold,
    classifyOrbVoiceHoldMove,
    canStartOrbVoiceHold,
    shouldCancelOrbVoiceHoldOnPointerCancel,
  } = loadOrbVoiceHold();

  assert.equal(ORB_VOICE_HOLD_MS, 420);
  assert.equal(ORB_VOICE_DRIFT_PX, 28);

  // Valid hold pointers: primary touch/pen or primary left mouse button with finite coordinates.
  assert.equal(
    shouldArmOrbVoiceHold({ id: 1, pointerType: "touch", button: 0, isPrimary: true, x: 195, y: 780 }),
    true,
  );
  assert.equal(
    shouldArmOrbVoiceHold({ id: 2, pointerType: "pen", button: 0, isPrimary: true, x: 0, y: 0 }),
    true,
  );
  assert.equal(
    shouldArmOrbVoiceHold({ id: 3, pointerType: "mouse", button: 0, isPrimary: true, x: 120, y: 340 }),
    true,
  );

  // Rejected hold pointers: nullish, non-primary, non-left mouse button, or non-finite coordinates.
  assert.equal(shouldArmOrbVoiceHold(null), false);
  assert.equal(shouldArmOrbVoiceHold(undefined), false);
  assert.equal(
    shouldArmOrbVoiceHold({ id: 4, pointerType: "touch", button: 0, isPrimary: false, x: 100, y: 100 }),
    false,
  );
  assert.equal(
    shouldArmOrbVoiceHold({ id: 5, pointerType: "mouse", button: 2, isPrimary: true, x: 100, y: 100 }),
    false,
  );
  assert.equal(
    shouldArmOrbVoiceHold({ id: 6, pointerType: "touch", button: 0, isPrimary: true, x: Number.NaN, y: 100 }),
    false,
  );
  assert.equal(
    shouldArmOrbVoiceHold({ id: 7, pointerType: "touch", button: 0, isPrimary: true, x: 100, y: Number.POSITIVE_INFINITY }),
    false,
  );

  // Charging drift tolerance boundary (radius = 28px).
  assert.equal(classifyOrbVoiceHoldMove(0, 0), "charging");
  assert.equal(classifyOrbVoiceHoldMove(28, 0), "charging");
  assert.equal(classifyOrbVoiceHoldMove(0, -28), "charging");
  assert.equal(classifyOrbVoiceHoldMove(19, 20), "charging"); // hypot = 27.586
  assert.equal(classifyOrbVoiceHoldMove(20, 20), "cancel"); // hypot = 28.284
  assert.equal(classifyOrbVoiceHoldMove(28.1, 0), "cancel");
  assert.equal(classifyOrbVoiceHoldMove(0, -29), "cancel");

  // Stage-2 voice hold arms only when the resolved target mode is actually usable.
  assert.equal(canStartOrbVoiceHold("live", true, false), true);
  assert.equal(canStartOrbVoiceHold("live", false, true), false);
  assert.equal(canStartOrbVoiceHold("ptt", false, true), true);
  assert.equal(canStartOrbVoiceHold("ptt", true, false), false);
  assert.equal(canStartOrbVoiceHold("ptt", false, false), false);

  // Android Chrome can emit pointercancel when dialog.showModal() makes the orb inert or
  // at long-press contextmenu while the physical finger is still touching the screen.
  assert.equal(shouldCancelOrbVoiceHoldOnPointerCancel({ pointerType: "touch" }, true), false);
  assert.equal(shouldCancelOrbVoiceHoldOnPointerCancel({ pointerType: "touch" }, false), true);
  assert.equal(shouldCancelOrbVoiceHoldOnPointerCancel({ pointerType: "mouse" }, true), true);
  assert.equal(shouldCancelOrbVoiceHoldOnPointerCancel({ pointerType: "pen" }, true), true);
  assert.equal(shouldCancelOrbVoiceHoldOnPointerCancel(null, true), true);

  // Regression guards: form.inert restore, Stage-2 contextmenu suppression, touch-action: none on orb.
  const source = readFileSync("public/live/hayate.js", "utf8");
  assert.match(source, /if \(wasInert && flight\.length && !returning\) form\.inert = true;/);
  assert.match(source, /window\.addEventListener\("contextmenu"/);
  assert.match(source, /if \(!shouldCancelOrbVoiceHoldOnPointerCancel\(hold, hasActiveTouch\)\) return;/);

  const hayateCss = readFileSync("public/live/hayate.css", "utf8");
  assert.match(hayateCss, /nav \.home \.home-icon \{[^}]*?touch-action:none;/);
});
