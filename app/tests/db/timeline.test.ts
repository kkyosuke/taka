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

test("同じ分の実行回は時差表記が異なっても1枠にまとめ、次の分とは分ける", () => {
  const group = runInNewContext(readFileSync("public/live/timeline.js", "utf8") + "\ntimelineGroups");
  const run = (number: number, scheduledAt: string) => ({ number, raw: { scheduledAt } });
  const rows = [
    run(3, "2026-12-21T07:01:00+09:00"),
    run(2, "2026-12-21T07:00:00+09:00"),
    run(1, "2026-12-20T22:00:00Z"),
    run(4, "2026-12-21T07:00:59+09:00"),
  ];
  const groups = group(rows);
  assert.equal(groups.length, 2);
  assert.deepEqual([...groups[0]], [rows[2], rows[1], rows[3]]);
  assert.deepEqual([...groups[1]], [rows[0]]);
  assert.equal(group([]).length, 0);
});

test("明示的な先行と前回待ちを区別し、同じ親の工程だけを番号で対応付ける", () => {
  const attach = runInNewContext(readFileSync("public/live/timeline.js","utf8")+"\nattachRunSteps");
  const run = {id:"today",raw:{blockedBy:["external","previous"],runWorkflow:{
    depends_on:["external"], steps:["調査","報告"],
  }}, stops:[] as {label:string;task?:{id:string};fallback:string}[]};
  attach([run, {id:"external",raw:{}}, {id:"previous",raw:{}},
    {id:"child",raw:{parentId:"today",flowStep:0}},
    {id:"other",raw:{parentId:"previous",flowStep:1}}]);
  assert.deepEqual(Array.from(run.stops, s => [s.label,s.task?.id]),
    [["先行","external"],["前回待ち","previous"],["工程 1","child"],["工程 2",undefined]]);
  assert.equal(run.stops[3].fallback,"報告 · 未生成");
});

test("予定の親の開始条件と、子の作成順を切り分ける", () => {
  const preview = runInNewContext(readFileSync("public/live/timeline.js","utf8")+"\nplanPreview", {
    escapeHtml: (s: string) => s.replaceAll("<", "&lt;"),
  });
  const empty = { overlap:"parallel", depends_on:[], steps:[] };
  assert.equal(preview(null), "");
  assert.equal(preview(empty), "");
  const waiting = preview({ ...empty, overlap:"serial", depends_on:["a","b"] });
  assert.match(waiting, /先行タスク2件の完了を待つ、前回の完了を待つ/);
  assert.doesNotMatch(waiting, /実行フロー|順番に実行/);
  const single = preview({ ...empty, steps:["<img>"] });
  assert.match(single, /01.*&lt;img>/);
  assert.doesNotMatch(single, /<img>|順番に実行|開始条件/);
  const full = preview({ ...empty, steps:Array.from({length:20}, (_, i) => "処理" + i) });
  assert.match(full, /順番に実行/);
  assert.match(full, /09.*処理8.*10.*処理9.*20.*処理19/);
  assert.doesNotMatch(full, /並行|前回|完了/);
  const timed = preview({
    ...empty,
    steps: ["準備", "集計", "翌日確認", "フォロー"],
    step_starts: [null, { day_offset: 0, hour: 21, minute: 0 }, { day_offset: 1 }, { day_offset: 3, hour: 9, minute: 30 }],
  });
  assert.match(timed, /開始 · 当日 21:00〜/);
  assert.match(timed, /開始 · 翌日 00:00〜/);
  assert.match(timed, /開始 · 3日後 09:30〜/);
  assert.equal((timed.match(/step-start-meta/g) ?? []).length, 3);
});

test("タイムラインの工程には生成済みの開始時刻と未生成の相対開始タイミングを表示する", () => {
  const attach = runInNewContext(readFileSync("public/live/timeline.js", "utf8") + "\nattachRunSteps", {
    formatTime: (iso: string) => iso.slice(5, 16).replace("T", " "),
  });
  const run = {
    id: "run-1",
    k: 1,
    raw: {
      blockedBy: [],
      runWorkflow: {
        depends_on: [],
        steps: ["準備", "集計", "翌日報告"],
        step_starts: [null, { day_offset: 0, hour: 21, minute: 0 }, { day_offset: 1, hour: 9, minute: 0 }],
      },
    },
    stops: [] as { label: string; task?: { id: string }; startLabel?: string; fallback: string }[],
  };
  attach([
    run,
    { id: "c0", raw: { parentId: "run-1", flowStep: 0, stepStartAt: null } },
    { id: "c1", raw: { parentId: "run-1", flowStep: 1, stepStartAt: "2026-05-01T21:00:00+09:00" } },
  ]);
  assert.equal(run.stops[0].startLabel, undefined);
  assert.equal(run.stops[1].startLabel, "05-01 21:00〜");
  assert.equal(run.stops[2].startLabel, "翌日 09:00〜");
  assert.equal(run.stops[2].fallback, "翌日報告 · 翌日 09:00〜 · 未生成");
});
