import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const query = runInNewContext(readFileSync("public/live/hayate.js", "utf8") + "\nhayateQuery");
test("昨夜はJST18時以上6時未満、回答後は人の判断に含めない", () => {
  const data = { today: "2026-12-21", tasks: [
    { status: "completed", completedAt: "2026-12-20T09:00Z", number: 12 },
    { status: "completed", completedAt: "2026-12-20T21:00Z", number: 13 },
    { status: "waiting_for_input", latestKind: "reply", number: 1 },
  ] };
  assert.deepEqual(query(data, "昨夜")[1], [data.tasks[0]]);
  assert.equal(query(data, "判断待ち")[1].length, 0);
  assert.deepEqual(query(data, "＃１")[1], [data.tasks[2]]);
  assert.equal(query(data, " ")[1].length, 0);
});
