import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("Todo の長押し許容は斜めも開始点からの距離で測る", () => {
  const deck = readFileSync("../docs/mockups/deck.js", "utf8");
  const inside = runInNewContext(
    deck.slice(deck.indexOf("function withinTodoHold"), deck.indexOf("function setupTodoHawk")) +
      "\nwithinTodoHold",
  );
  assert.equal(inside(-14, 0), true);
  assert.equal(inside(0, 14.1), false);
  assert.equal(inside(10, -9), true);
  assert.equal(inside(10, -10), false);
});

test("下スワイプは画面の高さと上限で判定し、逆方向は閉じない", () => {
  const crosses = runInNewContext(readFileSync("public/live/hayate.js", "utf8") + "\ncrossesAskPull");
  assert.equal(crosses(-140, 600), false);
  assert.equal(crosses(95, 600), false);
  assert.equal(crosses(96, 600), true);
  assert.equal(crosses(119, 844), false);
  assert.equal(crosses(120, 844), true);
});
