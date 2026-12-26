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

test("操作は閲覧者・終了・停止・質問種別・担当候補を考慮する", () => {
  const available = runInNewContext(readFileSync("public/live/hayate-actions.js", "utf8") + "\nhayateAvailableActions");
  const pending = { status: "pending", requestUpdatedAt: 1 };
  assert.deepEqual(Array.from(available(pending)), ["assign", "edit", "child"]);
  assert.equal(available({ ...pending, canEdit: false }).length, 0);
  assert.equal(available({ ...pending, status: "completed" }).length, 0);
  const active = { status: "in_progress", handoffCandidates: [{ id: "a" }] };
  assert.deepEqual(Array.from(available(active)), ["pause", "handoff", "child"]);
  assert.deepEqual(Array.from(available({ ...active, paused: true })), ["restart", "child"]);
  const question = { status: "waiting_for_input", latestKind: "question" };
  assert.deepEqual(Array.from(available(question)), ["reply", "child"]);
  assert.equal(available({ ...question, canReply: false }).includes("reply"), false);
  assert.equal(available({ ...question, latestKind: "reply" }).includes("reply"), false);
});
