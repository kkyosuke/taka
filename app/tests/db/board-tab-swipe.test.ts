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
