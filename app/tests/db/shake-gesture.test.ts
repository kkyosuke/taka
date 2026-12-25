import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadShake() {
  const window: Record<string, unknown> = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  runInNewContext(readFileSync("public/live/shake-gesture.js", "utf8"), {
    window,
  });
  return window.takaShake as {
    normalizeShakeAction: (v: unknown) => string;
    accelMagnitude: (a: unknown) => number;
    createShakeDetector: (opts?: Record<string, unknown>) => {
      feed: (accel: { x: number; y: number; z: number }, now: number) => boolean;
      reset: () => void;
    };
  };
}

test("シェイク検知は行動正規化・加速度しきい値・複数ピーク時間窓・クールダウンを正しく判定する", () => {
  const { normalizeShakeAction, accelMagnitude, createShakeDetector } = loadShake();

  assert.equal(normalizeShakeAction("undo"), "undo");
  assert.equal(normalizeShakeAction("hayate"), "hayate");
  assert.equal(normalizeShakeAction("off"), "off");
  assert.equal(normalizeShakeAction("invalid"), "off");
  assert.equal(normalizeShakeAction(null), "off");

  assert.equal(accelMagnitude(null), 0);
  assert.equal(accelMagnitude({ x: 3, y: 4, z: 0 }), 5);
  assert.equal(accelMagnitude({ x: Infinity, y: 0, z: 0 }), 0);

  const det = createShakeDetector({ threshold: 17, peaks: 2, windowMs: 650, cooldownMs: 1800 });
  // Below threshold does not trigger
  assert.equal(det.feed({ x: 10, y: 10, z: 0 }, 1000), false);
  // First strong peak does not trigger alone
  assert.equal(det.feed({ x: 20, y: 0, z: 0 }, 1200), false);
  // Peak after window expired resets and does not trigger
  assert.equal(det.feed({ x: 20, y: 0, z: 0 }, 2000), false);
  // Second strong peak within 650ms triggers!
  assert.equal(det.feed({ x: -20, y: 0, z: 0 }, 2300), true);
  // Cooldown suppresses immediate re-trigger
  assert.equal(det.feed({ x: 22, y: 0, z: 0 }, 2600), false);
  assert.equal(det.feed({ x: -22, y: 0, z: 0 }, 2800), false);
  // After cooldown, 2 peaks trigger again
  assert.equal(det.feed({ x: 22, y: 0, z: 0 }, 4200), false);
  assert.equal(det.feed({ x: -22, y: 0, z: 0 }, 4400), true);
});
