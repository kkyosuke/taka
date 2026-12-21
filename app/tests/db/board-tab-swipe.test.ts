import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync("public/live/board-tab-swipe.js", "utf8");

test("タブ移動は横向きで距離を超えた指に限る", () => {
  const crosses = runInNewContext(source + "\ncrossesBoardTab");
  assert.equal(crosses(-80, 0, 320, -1), true);
  assert.equal(crosses(-79, 0, 320, -1), false);
  assert.equal(crosses(100, 0, 500, 1), true);
  assert.equal(crosses(99, 0, 500, 1), false);
  assert.equal(crosses(130, 100, 390, 1), true);
  assert.equal(crosses(130, 104, 390, 1), false);
  assert.equal(crosses(130, 4, 390, -1), false);
});

test("次のスワイプは直前の到着予定から数え、短い操作で取り消さず両端を越えない", () => {
  const target = runInNewContext(source + "\nboardTabTarget");
  assert.equal(target(1, -150, 3, 390, 5), 2);
  assert.equal(target(1, 150, 3, 390, 5), 0);
  assert.equal(target(1, 35, 2, 390, 5), 1);
  assert.equal(target(1, 115, 105, 390, 5), 1);
  assert.equal(target(4, -150, 0, 390, 5), 4);
  assert.equal(target(0, 150, 0, 390, 5), 0);
});

test("離した位置を起点に確定と取消のどちらも減速し、終点で止まる", () => {
  const settle = runInNewContext(source + "\nsettleTabProgress");
  for (const start of [0, .16, .5, .84, 1, 1.3, 3.8]) {
    for (const end of [0, 1, 2, 4]) {
      for (const velocity of [-.1, 0, .001, .1]) {
        assert.equal(settle(start, end, 0, velocity), start);
        let previous = start;
        for (let ms = 10; ms <= 430; ms += 10) {
          const value = settle(start, end, ms, velocity);
          assert.ok(value >= Math.min(previous, end) && value <= Math.max(previous, end));
          previous = value;
        }
        assert.equal(previous, end);
      }
    }
  }
  assert.ok(settle(.3, 1, 32, .002) > settle(.3, 1, 32, 0));
  assert.equal(settle(.3, 1, 32, -.1), settle(.3, 1, 32, 0));
});
