import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("同じ下書きの同一内容だけを再送する。空白や先行タスク順の違いは吸収する", () => {
  const requestId = runInNewContext(readFileSync("public/live/requests.js", "utf8") + "\nrequestIdFor", { crypto });
  const attempts = new Map();
  const form = { title: "依頼", description: "本文", dependencyIds: ["a", "b"] };
  const id = requestId(attempts, form);
  assert.notEqual(requestId(attempts, { ...form, title: "別件" }), id);
  assert.notEqual(requestId(attempts, { ...form, assignedAgentId: "agent" }), id);
  assert.notEqual(requestId(attempts, { ...form, intake: true }), id);
  assert.equal(requestId(attempts, { ...form, title: " 依頼 ", dependencyIds: ["b", "a"] }), id);
  assert.notEqual(requestId(new Map(), form), id);
});
