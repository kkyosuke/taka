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

test("通常返信と判断の送信表示は準備・確定・中断・送信中で切り替わる", () => {
  const label = runInNewContext(readFileSync("public/live/todo-send-swipe.js", "utf8") + "\ntodoSendLabel");
  assert.equal(label(""), "送信");
  assert.equal(label("", "armed"), "↑ 離して送信");
  for (const action of ["承認", "修正依頼", "拒否", "許可"]) {
    assert.equal(label(action), action + "する");
    assert.equal(label(action, "lifting"), "↑ 上にスワイプ");
    assert.equal(label(action, "armed"), "↑ 離して" + action);
    assert.equal(label(action, "sending"), "送信中…");
  }
});
