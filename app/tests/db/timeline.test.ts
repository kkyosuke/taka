import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
test("同時刻では番号順、表示元の配列は変更しない",()=>{
  const order = runInNewContext(readFileSync("public/live/timeline.js","utf8")+"\ntimelineEntries");
  const rows = [3,2,1].map(number=>({number,raw:{scheduledAt:"2026-12-21"}}));
  assert.equal(order(rows)[0].number,1);
  assert.equal(rows[0].number,3);
});
