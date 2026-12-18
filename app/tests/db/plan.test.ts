import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allowsAttachmentStorageChange as allows,
  resolveBoardPlan,
} from "../../src/server/plans/policy.ts";

test("既存・新規ボードの既定プランでは保存容量を制限しない", () => {
  const plan = resolveBoardPlan();
  assert.deepEqual(plan, { id: "free", attachmentStorageLimitBytes: null });
  assert.equal(allows(plan, Number.MAX_SAFE_INTEGER, 1), true);
});

test("設定済みの上限はボード全体の追加分にだけ適用する", () => {
  const plan = resolveBoardPlan(10);
  assert.equal(plan.id, "free");
  assert.equal(allows(plan, 7, 3), true);
  assert.equal(allows(plan, 7, 4), false);
  assert.equal(allows(plan, 10, 1), false);
  assert.equal(allows(plan, 10, 0), true);
  assert.equal(allows(plan, 11, 0), true);
  assert.equal(allows(plan, 11, -1), true);
  assert.equal(allows(plan, 11, 1), false);
  assert.equal(allows(resolveBoardPlan(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER, 1), false);
  assert.equal(allows(resolveBoardPlan(0), 0, 1), false);
});

test("保存容量を不正な数値で設定・計算しない", () => {
  for (const invalid of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => resolveBoardPlan(invalid), RangeError);
  for (const [usage, added] of [[-1, 0], [0, Infinity], [0.5, 1], [0, -0.5]])
    assert.throws(() => allows(resolveBoardPlan(), usage, added), RangeError);
});
