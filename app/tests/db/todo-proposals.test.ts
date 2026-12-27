import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync("public/live/collaboration.js", "utf8");
const task = { id: "source", agentId: "a", version: 4, status: "in_progress" };
const work = { agentId: "a", targetId: "b" };

function board(rows: object[] = []) {
  const requests: unknown[] = [];
  const liveBoard = {
    inTodoScope: (r: { id: string }) => r.id !== "hidden",
    agentName: (id: string) => ["a", "b"].includes(id) ? id : "",
    api: (...args: unknown[]) => requests.push(JSON.parse(JSON.stringify(args))),
  };
  const context = { rows, liveBoard, document: { addEventListener() {} } };
  const api = runInNewContext(source + `
    ({ pendingTodoWork, todoWorkCards, workProposalInfo, postProposalDecision })
  `, context);
  return { ...api, requests };
}

test("提案元ごとに1件を数え、同じタスクの分解案と次の依頼案には個別のカードを割り当てる", () => {
  const both = { id: task.id, raw: { pendingProposal: true, pendingFollowup: true } };
  const next = { id: "next", raw: { pendingFollowup: true } };
  const plan = { id: "plan", raw: { pendingProposal: true } };
  const { pendingTodoWork, todoWorkCards } = board([
    both, next, plan, { id: "read-only", raw: { ...both.raw, canEdit: false } },
    { ...next, id: "hidden" }, { id: "finished", raw: {} },
  ]);
  const pending = pendingTodoWork();
  assert.deepEqual([...pending], [both, next, plan]);
  const cards = [...todoWorkCards(pending)];
  assert.deepEqual(cards.map(c => c.kind), ["proposals", "followups", "followups", "proposals"]);
  assert.deepEqual(cards.map(c => c.source), [both, both, next, plan]);
  assert.equal(new Set([both.id, ...cards.map(c => c.id)]).size, 5);
});

test("引き継ぎの承認は担当・引き継ぎ先が有効で進行中のときだけ。分解案は確認待ちでも判断できる", () => {
  const { workProposalInfo } = board();
  assert.ok(workProposalInfo(task, work).allowed);
  assert.ok(!workProposalInfo({ ...task, paused: true }, work).allowed);
  assert.ok(!workProposalInfo({ ...task, agentId: "b" }, work).allowed);
  assert.ok(!workProposalInfo(task, { ...work, targetId: "disabled" }).allowed);
  const waiting = { ...task, status: "waiting_for_input" };
  assert.ok(!workProposalInfo(waiting, work).allowed);
  assert.ok(workProposalInfo(waiting, { agentId: "a", steps: [] }).allowed);
});

test("次の依頼案と作業提案は専用の保存先に送り、作業提案だけに確認した版を含める", () => {
  const { requests, postProposalDecision } = board();
  postProposalDecision(task, "followups", "f", "reject");
  postProposalDecision(task, "proposals", "w", "approve");
  assert.deepEqual(requests, [
    ["source/followups/f/decision", "POST", { decision: "reject" }],
    ["source/proposals/w/decision", "POST", { decision: "approve", version: 4 }],
  ]);
});
