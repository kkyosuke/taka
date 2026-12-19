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

test("モバイルの挨拶は、停滞を重複表示せず、期限とねぎらいは残す",()=>{
  const mood=runInNewContext(readFileSync("public/live/hayate.js","utf8")+"\nhayateReaction");
  const today="2026-12-20", done={status:"completed",completedAt:"2026-12-20T00:00Z"};
  assert.equal(mood({today,tasks:[done]})[0],"celebrate");
  assert.equal(mood({today,tasks:[done,{dueOn:today}]})[0],"watch");
  assert.match(mood({today,tasks:[done,{dueOn:today},{stalled:true}]})[1],/今日が期限/);
  assert.equal(mood({today,tasks:[{stalled:true}]})[0],"rest");
  assert.equal(query({today,tasks:[{stalled:true}]}, "停滞")[1].length, 1);
  assert.equal(mood({today,tasks:[]})[0],"rest");
});

test("文字でも音声でも朝のレポートを呼び出せる",()=>{
  const topic=runInNewContext(readFileSync("public/live/hayate.js","utf8")+"\nhayateTopic");
  assert.equal(topic("朝のレポートを見せて"),"morning");
  assert.equal(topic("おはよう！"),"morning");
  assert.equal(topic("今日のハイライト"),"tasks");
  assert.equal(topic("判断待ちは？"),"tasks");
});
