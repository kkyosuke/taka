import assert from "node:assert/strict";
import { test } from "node:test";
import { deploymentRelease } from "../../scripts/deployment-release.mjs";
import { hasNewRelease, parseRelease } from "../../public/live/release-notice.js";

const revision = "a".repeat(16);
const current = { sequence: 100, revision };
const generated = {
  GITHUB_ACTIONS: "true",
  GITHUB_RUN_NUMBER: "100",
  GITHUB_SHA: "a".repeat(40),
  UNRELATED_SECRET: "never emitted",
};

test("リリースの識別子は GitHub Actions の順序と短いコミットIDだけを含む", () => {
  assert.deepEqual(deploymentRelease(generated), current);
  assert.equal(deploymentRelease({ ...generated, GITHUB_ACTIONS: "false" }), null);
  for (const value of ["0", "-1", "1e2", "100.3", "100 ", "9007199254740992"]) {
    assert.equal(deploymentRelease({ ...generated, GITHUB_RUN_NUMBER: value }), null);
  }
  assert.equal(deploymentRelease({ ...generated, GITHUB_SHA: '<script>"' }), null);
});

test("古い配信、再デプロイ、壊れたレスポンスは案内しない", () => {
  const next = { sequence: 101, revision: "b".repeat(16) };
  assert.equal(hasNewRelease(current, next, 100), true);
  assert.equal(hasNewRelease(current, next, 102), false);
  assert.equal(hasNewRelease(current, { ...next, sequence: 99 }, 99), false);
  assert.equal(hasNewRelease(current, { ...next, sequence: 100 }, 100), false);
  assert.equal(hasNewRelease(current, { ...next, revision }, 100), false);
  assert.deepEqual(parseRelease(next), next);
  for (const value of [null, {}, { sequence: "101", revision }, { sequence: Infinity, revision },
    { sequence: 101, revision: "<img>" }, { sequence: -1, revision }]) {
    assert.equal(parseRelease(value), null);
  }
});
