import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("緊急、超過、複数の後続、今日、優先度、古い質問の順", () => {
  const rank = runInNewContext(readFileSync("public/live/queue.js", "utf8") + "\nrankQuestions");
  const today = "2026-12-20";
  const rows = [
    {}, { priority: "high" }, { dueOn: today }, {}, { overdue: true }, { priority: "urgent" },
    { updatedAt: "2026-12-01" },
  ].map((attrs, id) => ({ raw: { id, updatedAt: today, priority: "normal", ...attrs } }));
  assert.deepEqual(rank(rows, new Map([[3, [1, 2]], [0, [1]]]), today).map((r: typeof rows[number]) => r.raw.id), [5,4,3,2,1,6,0]);
});
