import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { scopeFor, verificationScope } from "../ci-scope.ts";

test("説明資料は除外し、影響範囲が一つに決まる PR だけ絞り込む", () => {
  const docs = ["README.md", "app/AGENTS.md", "docs/requirements.md", ".github/pull_request_template.md"];
  const spec = "app/tests/header-help.spec.ts";
  const unit = "app/tests/db/tasks.test.ts";
  assert.equal(scopeFor(docs), "docs");
  assert.equal(scopeFor([...docs, spec, "app/tests/legal.spec.ts"]), "playwright");
  assert.equal(scopeFor([...docs, "infra/config.ts", "cron/src/index.ts", unit, "mcp/tests/server.test.ts"]), "no-browser");
  assert.equal(scopeFor([unit, spec]), "full");
  assert.equal(scopeFor([...Array.from({ length: 350 }, (_, i) => `docs/n${i}.md`), "app/src/code.ts"]), "full");
  assert.equal(scopeFor([]), "full");
  for (const path of [
    "app/src/lib/auth-settings.ts", "app/drizzle/0001.sql", "mcp/src/server.ts",
    "app/playwright.config.ts", "app/tests/task-client.ts", "infra/ci-scope.ts",
    "docs/site/index.html", "docs/mockups/filters.css", "docs/admin/main.js",
    "docs/mockups/README.md", ".github/workflows/ci.yml", "bun.lock", "unknown",
    "docs/one.md\ndocs/two.md",
  ]) assert.equal(scopeFor([...docs, path]), "full", path);
});

test("PR の親との差分を読む。改名元・比較失敗・push と手動実行は全件を守る", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "taka-ci-scope-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  writeFileSync(join(cwd, "source.ts"), "export const n = 1;\n");
  const base = commit();
  mkdirSync(join(cwd, "docs"));
  writeFileSync(join(cwd, "docs/test.md"), "test\n");
  const next = commit();
  assert.equal(verificationScope("pull_request", base, cwd), "docs");
  for (const event of ["push", "workflow_dispatch"])
    assert.equal(verificationScope(event, base, cwd), "full");
  assert.equal(verificationScope("pull_request", "", cwd), "full");
  assert.equal(verificationScope("pull_request", base, join(cwd, "missing")), "full");
  writeFileSync(join(cwd, "docs/extra.md"), "more\n");
  const docs = commit();
  assert.equal(verificationScope("pull_request", next, cwd), "docs");
  assert.equal(verificationScope("pull_request", base, cwd), "full");
  git("mv", "source.ts", "docs/source.md");
  commit();
  assert.equal(verificationScope("pull_request", docs, cwd), "full");
});
