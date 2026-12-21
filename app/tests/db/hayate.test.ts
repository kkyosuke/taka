import { hayateGroups } from "../../src/shared/hayate-groups.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync("public/live/hayate.js", "utf8");
test("返答への飛行は前の返答から始まり、余った幅だけ使って最新の左端に着地する", () => {
  const route = runInNewContext(source + "\nhayateReplyPath");
  for (const [space, expected] of [[-10,0], [0,0], [14,14], [300,44]]) {
    const points: { x: number; y: number }[] = route(160, space);
    assert.equal(points[0].y, -160);
    assert.equal(points[0].x, 0);
    assert.equal(points.at(-1)?.x, 0);
    assert.equal(points.at(-1)?.y, 0);
    assert.equal(Math.max(...points.map(p => p.x)), expected);
    assert.ok(points.every(p => p.y >= -80 || p.x === 0));
  }
  assert.equal(route(0, 60).length, 0);
  assert.equal(route(-10, 60).length, 0);
});

const query = (data: Parameters<typeof hayateGroups>[0], key: keyof ReturnType<typeof hayateGroups>) => hayateGroups(data)[key];
test("昨夜はJST18時以上6時未満、回答後は人の判断に含めない", () => {
  const data = { today: "2026-12-21", tasks: [
    { status: "completed", completedAt: "2026-12-20T09:00Z", number: 12 },
    { status: "completed", completedAt: "2026-12-20T21:00Z", number: 13 },
    { status: "waiting_for_input", latestKind: "reply", number: 1 },
  ] };
  assert.deepEqual(query(data, "昨夜の完了"), [data.tasks[0]]);
  assert.equal(query(data, "判断待ち").length, 0);
});

test("モバイルの挨拶は、停滞を重複表示せず、期限とねぎらいは残す",()=>{
  const mood=runInNewContext(source+"\nhayateReaction", {hayateGroups});
  const today="2026-12-20", done={status:"completed",completedAt:"2026-12-20T00:00Z"};
  assert.equal(mood({today,tasks:[done]})[0],"celebrate");
  assert.equal(mood({today,tasks:[done,{dueOn:today}]})[0],"watch");
  assert.match(mood({today,tasks:[done,{dueOn:today},{stalled:true}]})[1],/今日が期限/);
  assert.equal(mood({today,tasks:[{stalled:true}]})[0],"rest");
  assert.equal(query({today,tasks:[{status:"in_progress",stalled:true}]}, "AIの停滞").length, 1);
  assert.equal(mood({today,tasks:[]})[0],"rest");
});

test("昨日・今日の完了と明日の期限を日本時間で分ける", () => {
  const data = { today:"2026-12-31", tasks:[
    {status:"pending",dueOn:"2027-01-01"},
    {status:"completed", completedAt:"2026-12-30T14:59Z"},
    {status:"completed", completedAt:"2026-12-29T15:00Z"},
    {status:"completed", completedAt:"2026-12-30T15:00Z"},
    {status:"completed", completedAt:"2026-12-29T14:59Z"},
  ] };
  assert.deepEqual(query(data,"今日の期限"),[]);
  assert.deepEqual(query(data,"明日の期限"),[data.tasks[0]]);
  assert.deepEqual(query(data,"昨日の完了"),[data.tasks[1],data.tasks[2]]);
  assert.deepEqual(query(data,"今日の完了"),[data.tasks[3]]);
});

test("再開待ちは返信・引き継ぎ・停止解除を含み、一時停止中と再開後を含まない", () => {
  const tasks = [
    { status: "waiting_for_input", latestKind: "reply" },
    { status: "in_progress", controlKind: "handoff" },
    { status: "in_progress", controlKind: "restart" },
    { status: "in_progress", controlKind: "restart", paused: true },
    { status: "waiting_for_input", latestKind: "question" },
    { status: "in_progress", latestKind: "resume" },
    { status: "completed", controlKind: "restart" },
  ];
  assert.deepEqual(query({ today: "2026-12-19", tasks }, "AIの再開待ち"), tasks.slice(0, 3));
});
