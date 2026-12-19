import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("引いて更新できるのはボードの4画面のみ", () => {
  const enabled = runInNewContext(readFileSync("public/live/pull-refresh.js", "utf8") + "\nisPullRefreshPage");
  for (const page of ["todo", "tasks", "schedules", "notices"]) assert.equal(enabled(page), true, page);
  for (const page of ["", "create", "dependencies", "settings", "other"]) assert.equal(enabled(page), false, page);
});
