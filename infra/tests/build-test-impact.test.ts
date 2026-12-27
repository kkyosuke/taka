import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildImpact, dependencyGraph } from "../build-test-impact.ts";
import { selectSpecs } from "../test-impact.ts";

const sha = "1".repeat(40);
const spec = "tests/learning.spec.ts";
const second = "tests/home.spec.ts";
const panel = "app/src/app/account/panel.tsx";
const entry = "app/src/ui/account.tsx";
const api = "app/src/app/api/tasks/route.ts";
const a = { sha, shard: { current: 1, total: 2 }, specs: {
  [spec]: { tests: 2, sources: [entry, api] },
} };
const b = { sha, shard: { current: 2, total: 2 }, specs: {
  [second]: { tests: 1, sources: [] },
} };

test("2分割を結合して遅延読込・再エクスポート・循環・APIとテストの間接依存をPR選択に渡す", t => {
  const cwd = mkdtempSync(join(tmpdir(), "impact-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const files = {
    "app/tsconfig.json": JSON.stringify({ compilerOptions: {
      moduleResolution: "bundler", paths: { "@/*": ["./src/*"] },
    } }),
    ["app/" + spec]: 'import { login } from "./helper";',
    ["app/" + second]: 'const text = "unrelated";',
    "app/tests/helper.ts": 'export const login = 1;',
    [entry]: 'export const load = () => import("@/app/account/panel");',
    [panel]: 'export * from "../../shared/plans.ts";',
    "app/src/shared/plans.ts": 'import "@/ui/account";',
    [api]: 'import "@/server/service";',
    "app/src/server/service.ts": 'export const value = 1;',
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(cwd, name, ".."), { recursive: true });
    writeFileSync(join(cwd, name), text);
  }
  const tracked = new Set(Object.keys(files));
  const map = buildImpact([a, b], sha, tracked, dependencyGraph(cwd, tracked));
  assert.deepEqual(map.specs[spec].imports,
    [panel, "app/src/server/service.ts", "app/src/shared/plans.ts", "app/tests/helper.ts"]);
  for (const file of [panel, api, entry, "app/tests/helper.ts", "app/src/server/service.ts"]) {
    assert.deepEqual(selectSpecs([file], map, tracked, () => true, () => [], () => {}), [spec]);
  }
});

test("取り違え、欠落、重複、リポジトリ外の観測がある分割を結合しない", () => {
  const tracked = new Set(["app/" + spec, "app/" + second, entry, api]);
  for (const shards of [
    [], [a], [b, a], [a, { ...b, sha: "2".repeat(40) }], [a, { ...b, specs: a.specs }],
    [a, { ...b, specs: { [second]: { tests: 1, sources: ["https://example.test/?secret"] } } }],
  ]) assert.throws(() => buildImpact(shards, sha, tracked, () => []));
});
