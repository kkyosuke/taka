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

test("オーブの実寸で円の内外と素早いスワイプを区別する", () => {
  const deck = readFileSync("../docs/mockups/deck.js", "utf8");
  const keep = runInNewContext(
    deck.slice(deck.indexOf("function withinTodoHold"), deck.indexOf("function setupTodoHawk")) +
      "\nwithinOrbHold",
  );
  const rect = { left: 10, top: 20, width: 76, height: 76 };
  assert.equal(keep(rect, 86, 58, 38, 0, 250), true);
  assert.equal(keep(rect, 87, 58, 5, 0, 250), false);
  assert.equal(keep(rect, 78, 88, 6, 6, 200), false);
  assert.equal(keep(rect, 80, 58, 32, 0, 160), false);
  assert.equal(keep(rect, 48, 90, 0, 32, 160), false);
  assert.equal(keep(rect, 80, 58, 32, 0, 161), true);
  assert.equal(keep(rect, 79, 58, 31, 0, 50), true);
});
