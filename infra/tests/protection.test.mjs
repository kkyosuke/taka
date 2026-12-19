import test from "node:test";
import assert from "node:assert/strict";
import { protect } from "../ci/protect.mjs";

test("保護設定は確認優先で、適用後は再取得して二重作成しない", () => {
  const root = "repos/kkyosuke/taka";
  const state = new Map([["", {}], ["/rules/branches/main", []], ["/rulesets", []]]);
  for (const name of ["prd","dev"]) {
    state.set("/environments/" + name, { protection_rules: [] });
    state.set("/environments/" + name + "/deployment-branch-policies", { total_count: 0 });
  }
  const writes = [];
  const api = (method, path, body) => {
    assert.ok(path.startsWith(root));
    const key = path.slice(root.length);
    if (method === "GET") return state.get(key);
    writes.push(method + key);
    if (key === "/rulesets") state.set("/rules/branches/main", body.rules);
    else if (method === "POST") state.set(key, { total_count: 1, branch_policies: [body] });
    else state.set(key, body);
  };
  assert.deepEqual(protect(api, false), ["main","prd","dev","secret protection"]);
  assert.equal(writes.length, 0);
  assert.deepEqual(protect(api, true), []);
  assert.equal(writes.length, 6);
  assert.deepEqual(protect(api, true), []);
  assert.equal(writes.length, 6);
  state.set("/environments/prd", { protection_rules: [{ type: "required_reviewers" }] });
  assert.throws(() => protect(api, true), /existing deployment restrictions/);
  assert.equal(writes.length, 6);
});
