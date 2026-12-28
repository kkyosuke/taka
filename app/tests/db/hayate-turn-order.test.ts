import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("新しい会話は確認したボード、利用者、画面に限って開く", () => {
  const source = readFileSync("public/live/hayate.js", "utf8");
  const restart = runInNewContext(source.slice(source.indexOf("function canRestartHayate("),source.indexOf("function hayateFollowUpReady("))+"\ncanRestartHayate");
  const origin = {boardId:"one",userId:"self",url:"#todo"};
  assert.equal(restart(origin,"one","self","#todo"),true);
  assert.equal(restart(null,"one","self","#todo"),false);
  assert.equal(restart(origin,"two","self","#todo"),false);
  assert.equal(restart(origin,"one","other","#todo"),false);
  assert.equal(restart(origin,"one","self","#tasks"),false);
});

test("明示送信後の本文・参照対象が変わった場合や画像の追加時は待機文を送信しない", () => {
  const source = readFileSync("public/live/hayate.js", "utf8");
  const ready = runInNewContext(source.slice(source.indexOf("function hayateFollowUpReady("),source.indexOf("function openHayate("))+"\nhayateFollowUpReady");
  const next = {draft:"続き",keys:["task:1","task:2"]};
  assert.equal(ready(next,"続き",next.keys,false), true);
  assert.equal(ready(undefined,"続き",[],false), false);
  assert.equal(ready(next,"変更",next.keys,false), false);
  assert.equal(ready(next,"続き",next.keys,true), false);
  assert.equal(ready(next,"続き",[...next.keys,"task:3"],false), false);
  assert.equal(ready(next,"続き",["task:2","task:1"],false), false);
});
