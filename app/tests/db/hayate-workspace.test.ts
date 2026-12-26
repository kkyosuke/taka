import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync("public/live/hayate-contexts.js", "utf8");
test("選択は1件だけ差し替え、@添付の順序と最大5件を保つ", () => {
  const pin = runInNewContext(source + "\nhayatePinTask");
  const task = (taskId: string) => ({ kind: "task", taskId });
  const items = ["1","2","3","4","5"].map(task);
  assert.equal(pin(items, task("6")), null);
  const picked = pin(items, task("3"));
  assert.equal(picked[0].pinned, true);
  assert.equal(picked.length, 5);
  assert.equal(picked[0].taskId, "3");
  const changed = pin(picked, task("6"));
  assert.ok(changed);
  assert.equal(changed.length, 5);
  assert.equal(changed[0].taskId, "6");
  assert.deepEqual(Array.from(changed.slice(1)), [items[0], items[1], items[3], items[4]]);
  assert.equal(items.length, 5);
});

test("操作は閲覧者・終了・停止・質問種別・担当候補を考慮する", () => {
  const available = runInNewContext(readFileSync("public/live/hayate-actions.js", "utf8") + "\nhayateAvailableActions");
  const pending = { status: "pending", requestUpdatedAt: 1 };
  assert.deepEqual(Array.from(available(pending)), ["assign", "edit", "child"]);
  assert.equal(available({ ...pending, canEdit: false }).length, 0);
  assert.equal(available({ ...pending, status: "completed" }).length, 0);
  const active = { status: "in_progress", handoffCandidates: [{ id: "a" }] };
  assert.deepEqual(Array.from(available(active)), ["pause", "handoff", "child"]);
  assert.deepEqual(Array.from(available({ ...active, paused: true })), ["restart", "child"]);
  const question = { status: "waiting_for_input", latestKind: "question" };
  assert.deepEqual(Array.from(available(question)), ["reply", "child"]);
  assert.equal(available({ ...question, canReply: false }).includes("reply"), false);
  assert.equal(available({ ...question, latestKind: "reply" }).includes("reply"), false);
});

test("複数選択の解除・上限と、選択中のタスクを開いたときの保持", () => {
  const pin = runInNewContext(source + "\nhayatePinTask");
  const task = (taskId: string) => ({ kind:"task", taskId });
  const items = ["1","2","3","4"].map(id => ({ ...task(id), pinned:true }));
  const added = pin(items, task("5"), true);
  assert.equal(added.length, 5);
  assert.equal(pin(added, task("6"), true), null);
  assert.equal(pin(added, task("2")), added);
  const removed = pin(added, task("2"), true);
  assert.deepEqual(Array.from(removed, (t:{ taskId:string }) => t.taskId), ["5","1","3","4"]);
  assert.equal(pin(added, task("6")).length, 1);
});

test("全件共通の操作とプロジェクト共通の担当候補のみを選べる", () => {
  const { action, agents, next } = runInNewContext(readFileSync("public/live/hayate-actions.js", "utf8") +
    "\n({ action:hayateCommonAction, agents:hayateCommonAgents, next:hayateSuggestions })");
  const a = {status:"pending", projectId:"a"};
  const b = {status:"pending", projectId:"b"};
  const active = {status:"in_progress"};
  assert.equal(action([a,b]), "assign");
  assert.equal(action([a,active]), undefined);
  assert.equal(action([a,{ ...b, canEdit:false }]), undefined);
  assert.equal(action([active, active]), "pause");
  assert.equal(action([{...active, paused:true}]), "restart");
  const common = {id:"both"};
  assert.deepEqual(agents([a,b], (id:string) => [common,{id}]), [common]);
  assert.equal(next({ total:0 })[0][0], "条件を広げる");
  assert.equal(next({ total:2, items:[a,b] })[0][0], "担当を相談");
  assert.equal(next({ total:2, more:true, items:[active] })[0][0], "続きを見る");
});

test("予定表は選択日とプロジェクトの両方で絞り、別の予定を表示しない", () => {
  const items = runInNewContext(readFileSync("public/live/hayate-views.js", "utf8") + "\nhayateDayItems");
  const plans = new Map([["a", {projectId:"p"}],["b", {projectId:"q"}]]);
  const entries = [{scheduleId:"a"}, {scheduleId:"b"}, {scheduleId:"missing"}];
  const data = {days:{"2028-02-29":entries}};
  assert.deepEqual(items(data, "2028-02-29", plans, "p"), [entries[0]]);
  assert.equal(items(data, "2028-02-29", plans, "").length, 3);
  assert.equal(items(data, "2028-03-01", plans, "p").length, 0);
});

test("返信は元の質問と一致する場合だけ開き、質問が変わった場合と識別できない場合を拒否する", () => {
  const current = runInNewContext(readFileSync("public/live/hayate-actions.js", "utf8") + "\nhayateSameQuestion");
  assert.equal(current({ latestEventId: "new" }, "new"), true);
  assert.equal(current({ latestEventId: "new" }, "old"), false);
  assert.equal(current({ latestEventId: "new" }, undefined), false);
  assert.equal(current({}, undefined), false);
});

test("確認済みの判断だけを成果・実行・提案ごとに区別し、通常返信や未知の値は通知しない", () => {
  const decide = runInNewContext(readFileSync("public/live/hayate-actions.js", "utf8") + "\nhayateDecision");
  for (const [value, subject, message, positive] of [
    ["approve", undefined, "成果を承認しました", true],
    ["request_changes", undefined, "成果の修正を依頼しました", false],
    ["allow", undefined, "実行を許可しました", true],
    ["deny", undefined, "実行を拒否しました", false],
    ["approve", "タスク分解案", "タスク分解案を承認しました", true],
    ["reject", "引き継ぎ案", "引き継ぎ案を却下しました", false],
    ["reject", "追加タスクの提案", "追加タスクの提案を却下しました", false],
  ]) assert.deepEqual({ ...decide(value, subject) }, { message, positive });
  for (const value of [undefined, "", "toString", "reject"]) assert.equal(decide(value), undefined);
  assert.equal(decide("deny", "タスク分解案"), undefined);
});
