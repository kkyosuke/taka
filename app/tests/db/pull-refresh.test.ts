import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync("public/live/pull-refresh.js", "utf8");
const tabs = readFileSync("public/live/board-tab-swipe.js", "utf8");
test("引いて更新できるのはボードの4画面のみ", () => {
  const enabled = runInNewContext(source + "\nisPullRefreshPage");
  for (const page of ["todo", "tasks", "schedules", "notices"]) assert.equal(enabled(page), true, page);
  for (const page of ["", "create", "dependencies", "settings", "other"]) assert.equal(enabled(page), false, page);
});

test("下に引くほど抵抗が増し、長く引いても本文が画面外へ飛ばない", () => {
  const distance = runInNewContext(source + "\npullDistance");
  assert.equal(distance(-10), 0);
  assert.equal(distance(0), 0);
  const steps = [0, 32, 64, 96].map(dy => distance(dy));
  const gains = steps.slice(1).map((y, i) => y - steps[i]);
  assert.ok(32 > gains[0] && gains[0] > gains[1] && gains[1] > gains[2] && gains[2] > 0);
  assert.ok(distance(64) >= 44);
  assert.ok(distance(2000) <= 120);
  assert.equal(distance(0, 46), 46);
  assert.ok(distance(16, 46) > 46);
});

test("縦引きと横タブの開始条件は重ならず、方向が曖昧な間は待つ", () => {
  const axis = runInNewContext(tabs + "\nboardSwipeAxis");
  assert.equal(axis(3, 0), "");
  assert.equal(axis(-4, 0), "horizontal");
  assert.equal(axis(2, 0, true), "horizontal");
  assert.equal(axis(0, 5), "");
  assert.equal(axis(5, -6), "vertical");
  assert.equal(axis(-50, 40), "");
  assert.equal(axis(-51, 40), "horizontal");
  assert.equal(axis(40, 47), "");
  assert.equal(axis(-40, 48), "vertical");
});

test("下方向が確定した後は横ぶれを無視し、上下の移動だけで更新の準備と解除を判定する", () => {
  const phase = runInNewContext(tabs + "\n" + source + "\npullPhase");
  assert.equal(phase(0, 5, false), "");
  assert.equal(phase(-50, 50, false), "");
  assert.equal(phase(100, 70, false), "cancel");
  assert.equal(phase(0, -10, false), "cancel");
  assert.equal(phase(0, 6, false), "pulling");
  assert.equal(phase(0, 64, false), "armed");
  assert.equal(phase(-100, 64, true), "armed");
  assert.equal(phase(100, 63, true), "pulling");
  assert.equal(phase(2, 0, true), "cancel");
});
