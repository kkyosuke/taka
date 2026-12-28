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
  const own = {status:"pending", blockedBy:[], assignedToOwner:true, scheduledAt:"2026-12-21"};
  assert.equal(reason(own, 0)?.[0], "開始時刻待ち");
  assert.equal(reason({...own, blockedBy:["b"]}, Date.parse(own.scheduledAt))?.[0], "先行タスク待ち 1件");
  assert.equal(reason(own, Date.parse(own.scheduledAt))?.[0], "自分のタスク");
  assert.equal(reason({status:"pending", blockedBy:[], assignedToOwner:true, scheduledAt:null}, 0)?.[0], "自分のタスク");
  const stepChild = {status:"pending", blockedBy:[], assignedAgentId:"a", scheduledAt:null, stepStartAt:"2026-12-22T00:00:00Z"};
  assert.equal(reason(stepChild, Date.parse(stepChild.stepStartAt) - 1)?.[0], "開始時刻待ち");
  assert.equal(reason(stepChild, Date.parse(stepChild.stepStartAt))?.[0], "引き受け待ち");
  assert.equal(reason({...stepChild, blockedBy:["dep-1"]}, Date.parse(stepChild.stepStartAt) - 1)?.[0], "先行タスク待ち 1件");
  assert.equal(reason({...stepChild, assignedAgentId:null, hayate:"manual"}, Date.parse(stepChild.stepStartAt) - 1)?.[0], "開始時刻待ち");
  assert.equal(reason({...stepChild, assignedAgentId:null, hayate:"manual"}, Date.parse(stepChild.stepStartAt))?.[0], "担当待ち");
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

test("下辺を子タスクごとに区切り、完了分だけ左から塗り、内訳を読み上げる", () => {
  const { childProgress, progressChart } = runInNewContext(
    readFileSync("public/live/reasons.js", "utf8") + "\n({ childProgress, progressChart })",
  );
  const counts = childProgress([
    { parentId: 1, status: "pending" },
    { parentId: 1, status: "completed" },
    { parentId: 1, status: "waiting_for_input", latestKind: "reply" },
    { parentId: 1, status: "cancelled" },
    { parentId: 1, status: "completed" },
    { parentId: 2, status: "in_progress" },
  ]);
  const bar = (id: number): string => progressChart(counts.get(id), "border");
  const segments = (id: number) =>
    Array.from(bar(id).matchAll(/<i(?: class="(finished)")?><\/i>/g), m => !!m[1]);
  assert.deepEqual(segments(1), [true, true, false, false]);
  assert.match(bar(1), /子タスク 2\/4 完了（50%）。完了 2件、AIの再開待ち 1件、未着手 1件/);
  assert.deepEqual(segments(2), [false]);
  assert.equal(bar(3), "");
});

test("開始時刻待ちだけを順序を保って分離し、先行待ちと開始済みを残す", () => {
  const split = runInNewContext(readFileSync("public/live/reasons.js", "utf8") + "\nsplitStartWait");
  const startAt = "2030-01-01T00:00:00Z";
  const pending = { status: "pending", blockedBy: [] };
  const rows = [
    { raw: { ...pending, startAt } },
    { raw: pending },
    { raw: { ...pending, startAt, hasPrivateBlocker: true } },
    { raw: { ...pending, stepStartAt: startAt } },
    { raw: { ...pending, scheduledAt: startAt, blockedBy: ["a"] } },
    { raw: { ...pending, scheduledAt: startAt } },
  ];
  const before = split(rows, Date.parse(startAt) - 1);
  assert.deepEqual([...before.waiting], [rows[0], rows[3], rows[5]]);
  assert.deepEqual([...before.regular], [rows[1], rows[2], rows[4]]);
  assert.deepEqual([...split(rows, Date.parse(startAt)).regular], rows);
});
