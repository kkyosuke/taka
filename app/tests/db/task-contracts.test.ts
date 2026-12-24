import assert from "node:assert/strict";
import { test } from "node:test";
import { isPatrol, taskFilters } from "../../src/server/tasks/filters.ts";
import { questionFields, replyFields } from "../../src/server/tasks/questions.ts";

const agent = { boardId: "board", agentId: "a" };
const owner = { boardId: "board", userId: "u" };

test("担当限定の絞り込みだけが巡回になり、本人の通常検索では使用できない", () => {
  for (const [key, property] of [
    ["assigned_only", "assigned"], ["mine_only", "mine"], ["awaiting_agent_only", "awaiting"],
  ] as const) {
    const params = new URLSearchParams({ [key]: "true" });
    assert.equal(isPatrol(params), true);
    assert.equal(taskFilters(params, agent)[property], true);
    assert.throws(() => taskFilters(params, owner), {status: 403});
    params.set(key, "false");
    assert.equal(isPatrol(params), false);
    assert.equal(taskFilters(params, owner)[property], false);
  }
  const general = new URLSearchParams("claimable_only=true");
  assert.equal(taskFilters(general, owner).claimable, true);
  assert.equal(isPatrol(general), false);
  for (const key of ["assigned_only", "mine_only", "awaiting_agent_only", "claimable_only", "status", "priority"]) {
    assert.throws(() => taskFilters(new URLSearchParams({[key]: "1"}), agent), {status: 400});
  }
  const empty = taskFilters(new URLSearchParams("status=&priority="), owner);
  assert.equal(empty.status, undefined);
  assert.equal(empty.priority, undefined);
});

test("質問の種類、空のメモ、旧形式の回答を区別する", () => {
  assert.equal(questionFields({}).reviewRequired, false);
  assert.equal(questionFields({ reviewRequired: true }).reviewRequired, true);
  assert.equal(questionFields({ questionType: "review" }).reviewRequired, true);
  assert.equal(questionFields({ questionType: "review", reviewRequired: false }).reviewRequired, false);
  assert.equal(questionFields({ questionType: "text" }).reviewRequired, false);
  assert.equal(questionFields({ questionType: "permission" }).reviewRequired, false);
  assert.equal(questionFields({ questionType: "choice", replyOptions: ["A", "B"] }).reviewRequired, false);
  assert.throws(() => questionFields({ questionType: "text", reviewRequired: true }), { status: 400 });
  assert.throws(() => questionFields({ reviewRequired: null }), { status: 400 });
  assert.throws(() => replyFields({ permissionDecision: "allow" }, "text"), { status: 400 });
  assert.equal(replyFields({ message: "許可" }, "text").permissionDecision, undefined);
  for (const [type, key, decision, label] of [
    ["review", "reviewDecision", "approve", "承認"],
    ["review", "reviewDecision", "request_changes", "修正依頼"],
    ["permission", "permissionDecision", "allow", "許可"],
    ["permission", "permissionDecision", "deny", "拒否"],
  ] as const) {
    const input = { [key]: decision, message: "  " };
    assert.equal(replyFields(input, type).message, label);
    assert.equal(replyFields({...input, message: "補足"}, type).message, "補足");
    assert.throws(() => replyFields(input, "choice"), {status: 400});
    assert.throws(() => replyFields({}, type), {status: 400});
    assert.throws(() => replyFields({[key]: null}, type), {status: 400});
  }
  assert.equal(replyFields({reviewDecision:"approve"}, null).message, "承認");
  assert.throws(() => replyFields({permissionDecision:"allow"}, null), {status: 400});
});
