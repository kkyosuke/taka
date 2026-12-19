import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = ["queue", "hayate"].map(name => readFileSync(`public/live/${name}.js`, "utf8")).join("\n");
const query = runInNewContext(source + "\n(data, input) => hayateRoute(data, input).items ?? []");
test("昨夜はJST18時以上6時未満、回答後は人の判断に含めない", () => {
  const data = { today: "2026-12-21", tasks: [
    { status: "completed", completedAt: "2026-12-20T09:00Z", number: 12 },
    { status: "completed", completedAt: "2026-12-20T21:00Z", number: 13 },
    { status: "waiting_for_input", latestKind: "reply", number: 1 },
  ] };
  assert.deepEqual(query(data, "昨夜"), [data.tasks[0]]);
  assert.equal(query(data, "判断待ち").length, 0);
  assert.deepEqual(query(data, "＃１"), [data.tasks[2]]);
  assert.equal(query(data, " ").length, 0);
});

test("モバイルの挨拶は、停滞を重複表示せず、期限とねぎらいは残す",()=>{
  const mood=runInNewContext(source+"\nhayateReaction");
  const today="2026-12-20", done={status:"completed",completedAt:"2026-12-20T00:00Z"};
  assert.equal(mood({today,tasks:[done]})[0],"celebrate");
  assert.equal(mood({today,tasks:[done,{dueOn:today}]})[0],"watch");
  assert.match(mood({today,tasks:[done,{dueOn:today},{stalled:true}]})[1],/今日が期限/);
  assert.equal(mood({today,tasks:[{stalled:true}]})[0],"rest");
  assert.equal(query({today,tasks:[{stalled:true}]}, "停滞").length, 1);
  assert.equal(mood({today,tasks:[]})[0],"rest");
});

test("文字でも音声でも朝のレポートを呼び出せる",()=>{
  const topic=runInNewContext(source+"\nhayateTopic");
  assert.equal(topic("朝のレポートを見せて"),"morning");
  assert.equal(topic("おはよう！"),"morning");
  assert.equal(topic("今日のハイライト"),"tasks");
  assert.equal(topic("判断待ちは？"),"tasks");
});

test("挨拶・使い方・検索・自由質問を分け、日付の違う集計を混ぜない", () => {
  const route = runInNewContext(source + "\nhayateRoute");
  const data = { today:"2026-12-31", tasks:[
    {title:"期限の確認", number:1, dueOn:"2027-01-01"},
    {title:"公開", number:2, status:"completed", completedAt:"2026-12-30T14:59Z"},
    {number:3, status:"completed", completedAt:"2026-12-29T15:00Z"},
    {number:4, status:"completed", completedAt:"2026-12-30T15:00Z"},
    {number:5, status:"completed", completedAt:"2026-12-29T14:59Z"},
  ] };
  assert.match(route(null,"こんにちは！","ハヤテ").reply,/こんにちは！/);
  assert.match(route(null,"使い方").reply,/タスク/);
  assert.equal(route(null,"資料を探して").kind,"loading");
  assert.match(route(data,"こんにちは！","ハヤテ").reply, /こんにちは！ハヤテです/);
  assert.match(route(data,"ナギ、こんにちは！","ナギ").reply, /こんにちは！ナギです/);
  assert.match(route(data,"ナギの使い方は？","ナギ").reply, /タスク/);
  assert.match(route(data,"ありがとう。").reply, /どういたしまして/);
  assert.match(route(data,"何ができるの？").reply, /タスク/);
  assert.match(route(data,"タスクの作成方法は？").reply, /タスクを作成/);
  assert.equal(route(data,"こんにちは！今日の期限は？").items.length, 0);
  assert.deepEqual(route(data,"明日の期限は？").items,[data.tasks[0]]);
  assert.deepEqual(route(data,"昨日完了したのは？").items,[data.tasks[1],data.tasks[2]]);
  assert.deepEqual(route(data,"期限の確認を探して").items,[data.tasks[0]]);
  assert.deepEqual(route(data,"公開").items,[data.tasks[1]]);
  assert.equal(route(data,"#999").items.length,0);
  for (const q of ["どれから始める？","来週の期限は？","それを詳しく","なぜ止まったの？"])
    assert.equal(route(data,q).kind,"ask");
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
  assert.deepEqual(query({ today: "2026-12-19", tasks }, "再開待ち"), tasks.slice(0, 3));
});
