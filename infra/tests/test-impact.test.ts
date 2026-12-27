import { test } from "node:test";
import assert from "node:assert/strict";
import { selectSpecs, validateImpact, type ImpactFile } from "../test-impact.ts";

const sha = "a".repeat(40);
const panel = "app/src/app/account/plan-panel.tsx";
const asset = "app/public/live/plan-dialog.css";
const learning = "tests/instruction-learning.spec.ts";
const billing = "tests/billing.spec.ts";
const tracked = new Set(["app/" + learning, "app/" + billing, panel, asset, "unmapped", "bun.lock", "app/tests/db/plan.test.ts"]);
const data: ImpactFile = {
  version: 1, sha, specs: {
    [learning]: { tests: 3, sources: [asset], imports: [panel] },
    [billing]: { tests: 5, sources: [], imports: [] },
  },
};

test("compare SHA・形式・全 spec と実在するソースを照合する", () => {
  validateImpact(data, sha, tracked);
  for (const invalid of [
    null, { ...data, sha: "b".repeat(40) }, { ...data, version: 0 }, { ...data, specs: {} },
    { ...data, specs: { ...data.specs, "tests/../../etc.spec.ts": data.specs[learning] } },
    ...[{ tests: 0 }, { sources: ["/api/tasks/secret"] }, { imports: ["gone.ts"] }, { imports: null }]
      .map(change => ({ ...data, specs: { ...data.specs, [learning]: { ...data.specs[learning], ...change } } })),
  ]) assert.throws(() => validateImpact(invalid, sha, tracked));
});

test("料金表から手動ルールにない自動学習も選び、変更 spec・実測・import を重複させない", () => {
  const notes: string[] = [];
  const added = "tests/added.spec.ts";
  const specs = selectSpecs([panel, asset, "app/" + added], data, tracked, () => true,
    path => path === panel ? [billing] : path.startsWith("app/tests/") ? [added] : [],
    line => notes.push(line));
  assert.deepEqual(specs, [added, billing, learning]);
  for (const reason of ["import", "既存ルール", "実行時に観測", "変更したテスト"]) {
    assert.ok(notes.some(line => line.includes(reason)));
  }
});

test("既知の変更と不明な変更が混在しても、共通基盤・追加・削除・広範囲なら全件へ戻す", () => {
  const plan = (paths: string[], deleted = "", index = data) =>
    selectSpecs(paths, index, tracked, name => name !== deleted, () => [billing], () => {});
  assert.equal(plan([panel, "new.ts"]), null);
  assert.equal(plan(["bun.lock"]), null);
  assert.equal(plan([panel], panel), null);
  assert.equal(plan([panel], "app/" + learning), null);
  assert.equal(selectSpecs([panel, "unmapped"], data, tracked, () => true, () => [], () => {}), null);
  assert.deepEqual(selectSpecs(["app/tests/db/plan.test.ts"], data, tracked, () => true, () => [], () => {}), []);
  const large = structuredClone(data);
  large.specs[billing].tests = 157;
  assert.deepEqual(plan([panel], "", large), [billing, learning]);
  large.specs[billing].tests++;
  assert.equal(plan([panel], "", large), null);
});
