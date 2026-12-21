import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const state = runInNewContext(readFileSync("public/live/todo-send-swipe.js", "utf8") + "\ntodoSwipeState");

test("上に80px以上、横の1.5倍を超える移動だけが送信可能", () => {
  assert.equal(state(5, 6), "idle");
  assert.equal(state(0, -90), "cancel");
  assert.equal(state(100, 0), "cancel");
  assert.equal(state(0, 79), "lifting");
  assert.equal(state(0, 80), "armed");
  for (const x of [-60, 60]) {
    assert.equal(state(x, 90), "cancel");
    assert.equal(state(x, 91), "armed");
  }
});
