import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadGyroParallax() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/gyro-parallax.js", "utf8"), {
    window,
  });
  return window.takaGyroParallax as {
    MAX_TILT_DEG: number;
    DEADZONE_DEG: number;
    computeTiltParallax: (
      beta: unknown,
      gamma: unknown,
      baseline?: { beta: number; gamma: number } | null,
    ) => { x: number; y: number };
    smoothTilt: (
      prev: { x: number; y: number },
      target: { x: number; y: number },
      alpha?: number,
    ) => { x: number; y: number };
    shouldEnableGyroParallax: (opts: Record<string, unknown> | null) => boolean;
  };
}

test("ジャイロ連動パララックスの角度クランプ・デッドゾーン・平滑化・有効条件が境界値を正しく扱う", () => {
  const { MAX_TILT_DEG, DEADZONE_DEG, computeTiltParallax, smoothTilt, shouldEnableGyroParallax } =
    loadGyroParallax();

  assert.equal(MAX_TILT_DEG, 30);
  assert.equal(DEADZONE_DEG, 1.5);

  // Non-finite inputs return neutral zero
  assert.deepEqual({ ...computeTiltParallax(null, 10) }, { x: 0, y: 0 });
  assert.deepEqual({ ...computeTiltParallax(10, NaN) }, { x: 0, y: 0 });
  assert.deepEqual({ ...computeTiltParallax(Infinity, 10) }, { x: 0, y: 0 });

  // Deadzone suppresses micro jitter (<= 1.5 deg), passes just above deadzone
  assert.deepEqual({ ...computeTiltParallax(46.5, 1.5, { beta: 45, gamma: 0 }) }, { x: 0, y: 0 });
  const aboveDeadzone = computeTiltParallax(48, 3, { beta: 45, gamma: 0 });
  assert.ok(aboveDeadzone.x > 0 && aboveDeadzone.y > 0);

  // Clamps to [-1, 1] beyond MAX_TILT_DEG
  assert.deepEqual({ ...computeTiltParallax(120, -90, { beta: 45, gamma: 0 }) }, { x: -1, y: 1 });
  assert.deepEqual({ ...computeTiltParallax(-60, 90, { beta: 45, gamma: 0 }) }, { x: 1, y: -1 });

  // Mid-range proportional tilt
  const mid = computeTiltParallax(60, 15, { beta: 45, gamma: 0 });
  assert.ok(mid.x > 0.4 && mid.x < 0.6);
  assert.ok(mid.y > 0.4 && mid.y < 0.6);

  // Smoothing interpolates cleanly toward target
  const smoothed = smoothTilt({ x: 0, y: 0 }, { x: 1, y: -1 }, 0.25);
  assert.deepEqual({ ...smoothed }, { x: 0.25, y: -0.25 });

  // Enablement guards
  const ok = {
    enabled: true,
    mobile: true,
    reducedMotion: false,
    hidden: false,
    hasOpenDialog: false,
  };
  assert.equal(shouldEnableGyroParallax(ok), true);
  assert.equal(shouldEnableGyroParallax({ ...ok, enabled: false }), false);
  assert.equal(shouldEnableGyroParallax({ ...ok, mobile: false }), false);
  assert.equal(shouldEnableGyroParallax({ ...ok, reducedMotion: true }), false);
  assert.equal(shouldEnableGyroParallax({ ...ok, hidden: true }), false);
  assert.equal(shouldEnableGyroParallax({ ...ok, hasOpenDialog: true }), false);
  assert.equal(shouldEnableGyroParallax(null), false);
});
