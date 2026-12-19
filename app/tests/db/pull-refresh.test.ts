import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync("public/live/pull-refresh.js", "utf8");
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
