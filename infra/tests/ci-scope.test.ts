import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planFor, verificationPlan } from "../ci-scope.ts";

test("PR の差分は説明資料のみスキップし、通常変更は簡易チェックと変更済み spec のみに絞る", () => {
  const docs = ["README.md", "app/AGENTS.md", "docs/requirements.md", ".github/pull_request_template.md"];
  const specA = "app/tests/header-help.spec.ts";
  const specB = "app/tests/legal.spec.ts";
  const unit = "app/tests/db/tasks.test.ts";
  assert.deepEqual(planFor(docs), { scope: "docs", specs: [] });
  assert.deepEqual(planFor([...docs, specB, specA, specB]), {
    scope: "pr-specs",
    specs: ["tests/header-help.spec.ts", "tests/legal.spec.ts"],
  });
  assert.deepEqual(planFor(["app/src/app/app/route.ts", specA]), {
    scope: "pr-specs",
    specs: ["tests/header-help.spec.ts"],
  });
  assert.deepEqual(
    planFor([specA, specB], (path) => path === specA),
    { scope: "pr-specs", specs: ["tests/header-help.spec.ts"] },
  );
  assert.deepEqual(
    planFor([specA], () => false),
    { scope: "pr-fast", specs: [] },
  );
  assert.deepEqual(planFor([]), { scope: "full", specs: [] });
  for (const path of [
    unit, "infra/config.ts", "cron/src/index.ts", "mcp/tests/server.test.ts",
    "app/src/lib/auth-settings.ts", "app/drizzle/0001.sql", "mcp/src/server.ts",
    "app/playwright.config.ts", "app/tests/task-client.ts", "infra/ci-scope.ts",
    "docs/site/index.html", "docs/mockups/filters.css", "docs/admin/main.js",
    "docs/mockups/README.md", ".github/workflows/ci.yml", "bun.lock", "unknown",
    "docs/one.md\ndocs/two.md",
  ]) {
    assert.deepEqual(planFor([...docs, path]), { scope: "pr-fast", specs: [] }, path);
  }
});

test("PR の親との差分を読む。削除済み spec の除外・改名元・比較失敗・push と手動実行を守る", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "taka-ci-scope-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = () => {
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  mkdirSync(join(cwd, "app/tests"), { recursive: true });
  writeFileSync(join(cwd, "source.ts"), "export const n = 1;\n");
  writeFileSync(join(cwd, "app/tests/removed.spec.ts"), "export {};\n");
  const base = commit();
  mkdirSync(join(cwd, "docs"));
  writeFileSync(join(cwd, "docs/test.md"), "test\n");
  const next = commit();
  assert.deepEqual(verificationPlan("pull_request", base, cwd), { scope: "docs", specs: [] });
  for (const event of ["push", "workflow_dispatch"])
    assert.deepEqual(verificationPlan(event, base, cwd), { scope: "full", specs: [] });
  assert.deepEqual(verificationPlan("pull_request", "", cwd), { scope: "full", specs: [] });
  assert.deepEqual(verificationPlan("pull_request", base, join(cwd, "missing")), {
    scope: "full",
    specs: [],
  });
  writeFileSync(join(cwd, "docs/extra.md"), "more\n");
  const docs = commit();
  assert.deepEqual(verificationPlan("pull_request", next, cwd), { scope: "docs", specs: [] });
  assert.deepEqual(verificationPlan("pull_request", base, cwd), { scope: "full", specs: [] });
  git("mv", "source.ts", "docs/source.md");
  const renamed = commit();
  assert.deepEqual(verificationPlan("pull_request", docs, cwd), { scope: "pr-fast", specs: [] });
  writeFileSync(join(cwd, "app/tests/added.spec.ts"), "export {};\n");
  rmSync(join(cwd, "app/tests/removed.spec.ts"));
  commit();
  assert.deepEqual(verificationPlan("pull_request", renamed, cwd), {
    scope: "pr-specs",
    specs: ["tests/added.spec.ts"],
  });
});
