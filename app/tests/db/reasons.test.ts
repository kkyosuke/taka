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
  const mixed = progress([
    {parentId:1,status:"completed"},{parentId:1,status:"in_progress"},
    {parentId:1,status:"waiting_for_input",latestKind:"question"},
    {parentId:1,status:"waiting_for_input",latestKind:"reply"},
    {parentId:1,status:"pending"},{parentId:1,status:"cancelled"},
  ]);
  const html = chart(mixed.get(1));
  assert.match(html,/1\/5 完了（20%）。完了 1件、進行中 1件、確認待ち 1件、AIの再開待ち 1件、未着手 1件/);
  assert.match(html,/--slice:72deg;--gap:12deg;--child-colors:var\(--child-completed\) 0deg 72deg,var\(--child-in_progress\) 72deg 144deg/);
  assert.match(html,/var\(--child-pending\) 288deg 360deg/);
  assert.match(chart(counts.get(2)),/--gap:0deg;--child-colors:var\(--child-completed\) 0deg 360deg/);
  assert.doesNotMatch(chart(counts.get(2)),/data-child-stage="pending"/);
  assert.equal(progress([{parentId:1,status:"cancelled"}]).size,0);
});
