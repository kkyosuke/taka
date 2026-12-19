import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
test("先行タスク、予定時刻、引き受けの順で待ち理由を示す", () => {
  const reason = runInNewContext(readFileSync("public/live/reasons.js","utf8")+"\nwaitingReason");
  const row = {status:"pending", blockedBy:[], assignedAgentId:"a",scheduledAt:"2026-12-21"};
  assert.equal(reason(row,0)[0],"開始時刻待ち");
  assert.equal(reason({...row,blockedBy:["b"]},0)[0],"先行タスク待ち 1件");
  assert.equal(reason(row,Date.parse(row.scheduledAt))[0],"引き受け待ち");
  assert.equal(reason({...row,status:"cancelled"}),null);
});

test("直下の子だけで進捗を計算し、中止と孫は分母から外す", () => {
  const progress = runInNewContext(readFileSync("public/live/reasons.js","utf8")+"\nchildProgress");
  const counts = progress([{parentId:1,status:"completed"},{parentId:1,status:"pending"},
    {parentId:1,status:"cancelled"},{parentId:2,status:"completed"}]);
  const chart = runInNewContext(readFileSync("public/live/reasons.js","utf8")+"\nprogressChart");
  assert.match(chart(counts.get(1)),/1\/2 完了（50%）/);
  assert.match(chart(counts.get(2)),/1\/1 完了（100%）/);
  assert.match(chart({done:1,total:3}),/--slice:120deg;--gap:12deg;--done:120deg/);
  assert.match(chart({done:0,total:1}),/--gap:0deg;--done:0deg/);
  assert.equal(progress([{parentId:1,status:"cancelled"}]).size,0);
});
