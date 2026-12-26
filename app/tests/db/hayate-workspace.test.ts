import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync("public/live/hayate-contexts.js", "utf8");
test("選択は1件だけ差し替え、@添付の順序と最大5件を保つ", () => {
  const pin = runInNewContext(source + "\nhayatePinTask");
  const task = (taskId: string) => ({ kind: "task", taskId });
  const items = ["1","2","3","4","5"].map(task);
  assert.equal(pin(items, task("6")), null);
  const picked = pin(items, task("3"));
  assert.equal(picked[0].pinned, true);
  assert.equal(picked.length, 5);
  assert.equal(picked[0].taskId, "3");
  const changed = pin(picked, task("6"));
  assert.ok(changed);
  assert.equal(changed.length, 5);
  assert.equal(changed[0].taskId, "6");
  assert.deepEqual(Array.from(changed.slice(1)), [items[0], items[1], items[3], items[4]]);
  assert.equal(items.length, 5);
});
