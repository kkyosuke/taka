import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const read = (path: string) => readFileSync(path, "utf8");

test("共通の×はフォームを送信せず、指定されたキャンセルだけを起動する", () => {
  const source = read("public/live/model.js");
  const button = {setAttribute(key:string, value:string) {Object.assign(this,{[key]:value});}};
  const add = runInNewContext(source.slice(source.indexOf("function addDialogDismiss"), source.indexOf("const states =")) + "\naddDialogDismiss",
    {document:{createElement:(tag:string) => {assert.equal(tag,"button"); return button;}}});
  let calls = 0;
  const close = add({prepend:(item:unknown) => assert.equal(item,button)}, () => calls++);
  assert.equal(calls,0);
  assert.equal(close.type,"button");
  assert.equal(close["aria-label"],"閉じる");
  assert.equal(close.textContent,"×");
  close.onclick();
  assert.equal(calls,1);
});

test("保存中は下部キャンセルと右上の×で同じ制限を適用する", () => {
  const panel = read("src/app/account/plan-panel.tsx");
  assert.match(panel,/disabled=\{saving \|\| portalOpening\} close=\{\(\) => chooser\.current\?\.close\(\)\}/);
  assert.match(panel,/disabled=\{saving\} close=\{\(\) => cancelDialog\.current\?\.close\(\)\}/);
  for (const file of ["model","detail"]) {
    const source = read("public/live/"+file+".js");
    assert.match(source,/addDialogDismiss\(\w+, \(\) => cancel\.click\(\)/);
    assert.match(source,/dismiss\.disabled = cancel\.disabled = (choices\.disabled = )?true/);
    assert.match(source,/dismiss\.disabled = cancel\.disabled = false/);
  }
});

test("破棄確認と画像重複確認は編集に戻る・追加しない側を選ぶ", () => {
  assert.match(read("public/live/collaboration.js"), /addDialogDismiss\(guard, \(\) => edit\.click\(\)/);
  assert.match(read("public/live/hayate.js"), /addDialogDismiss\(dialog, \(\) => skip\.click\(\)/);
});
