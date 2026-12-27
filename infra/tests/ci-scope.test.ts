import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAppMutationIndex, planFor, verificationPlan } from "../ci-scope.ts";

const noMutations = { appSuites: [], mcp: false, infra: false };

test("PR の差分は説明資料のみスキップし、通常変更は簡易チェック・変更済み spec・差分ミューテーションに絞る", () => {
  const docs = ["README.md", "app/AGENTS.md", "docs/requirements.md", ".github/pull_request_template.md"];
  const specA = "app/tests/header-help.spec.ts";
  const specB = "app/tests/legal.spec.ts";
  const unit = "app/tests/db/tasks.test.ts";
  const index = new Map<string, string[]>([
    ["app/src/server/billing/service.ts", ["billing", "plan"]],
    ["docs/mockups/filters.css", ["loading-ui"]],
    ["app/tests/db/tasks.test.ts", ["tasks"]],
    ["app/tests/mutations/billing.mjs", ["billing"]],
  ]);

  assert.deepEqual(planFor(docs, { appMutationIndex: index }), {
    scope: "docs",
    specs: [],
    mutations: noMutations,
  });
  assert.deepEqual(planFor([...docs, specB, specA, specB], { appMutationIndex: index }), {
    scope: "pr-specs",
    specs: ["tests/header-help.spec.ts", "tests/legal.spec.ts"],
    mutations: noMutations,
  });
  assert.deepEqual(planFor(["app/src/app/app/route.ts", specA], { appMutationIndex: index }), {
    scope: "pr-specs",
    specs: ["tests/header-help.spec.ts"],
    mutations: noMutations,
  });
  assert.deepEqual(
    planFor([specA, specB], (path) => path === specA),
    { scope: "pr-specs", specs: ["tests/header-help.spec.ts"], mutations: noMutations },
  );
  assert.deepEqual(
    planFor([specA], () => false),
    { scope: "pr-fast", specs: [], mutations: noMutations },
  );
  assert.deepEqual(planFor([]), { scope: "full", specs: [], mutations: noMutations });

  // Diff-targeted mutation selection: app suites, mcp, infra, and extra infra-guarded files.
  assert.deepEqual(
    planFor(["app/src/server/billing/service.ts", "docs/mockups/filters.css"], { appMutationIndex: index }),
    {
      scope: "pr-fast",
      specs: [],
      mutations: { appSuites: ["billing", "loading-ui", "plan"], mcp: false, infra: false },
    },
  );
  assert.deepEqual(planFor(["mcp/src/server.ts"], { appMutationIndex: index }), {
    scope: "pr-fast",
    specs: [],
    mutations: { appSuites: [], mcp: true, infra: false },
  });
  for (const infraTrigger of ["infra/config.ts", ".github/workflows/ci.yml", "app/scripts/deployment-release.mjs"]) {
    assert.deepEqual(
      planFor([infraTrigger], { appMutationIndex: index }),
      { scope: "pr-fast", specs: [], mutations: { appSuites: [], mcp: false, infra: true } },
      infraTrigger,
    );
  }
  for (const runner of ["app/tests/planning-mutations.mjs", "app/tests/planning-mutations-loader.mjs"]) {
    assert.deepEqual(
      planFor([runner], { appMutationIndex: index }),
      { scope: "full", specs: [], mutations: noMutations },
      runner,
    );
  }

  for (const path of [
    unit, "infra/config.ts", "cron/src/index.ts", "mcp/tests/server.test.ts",
    "app/src/lib/auth-settings.ts", "app/drizzle/0001.sql", "mcp/src/server.ts",
    "app/playwright.config.ts", "app/tests/task-client.ts", "infra/ci-scope.ts",
    "docs/site/index.html", "docs/mockups/filters.css", "docs/admin/main.js",
    "docs/mockups/README.md", ".github/workflows/ci.yml", "bun.lock", "unknown",
    "docs/one.md\ndocs/two.md",
  ]) {
    const plan = planFor([...docs, path]);
    assert.equal(plan.scope, "pr-fast", path);
    assert.deepEqual(plan.specs, [], path);
    assert.deepEqual(
      plan.mutations,
      {
        appSuites: [],
        mcp: path.startsWith("mcp/"),
        infra: path.startsWith("infra/") || path === ".github/workflows/ci.yml",
      },
      path,
    );
  }
});

test("loadAppMutationIndex は app/tests/mutations/*.mjs から対象ファイル・個別スイート・extraCopies・テストファイルを解決し不正定義を拒否する", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "taka-mut-idx-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // Missing directory returns empty index cleanly.
  assert.equal(loadAppMutationIndex(cwd).size, 0);

  const mutDir = join(cwd, "app/tests/mutations");
  mkdirSync(mutDir, { recursive: true });
  writeFileSync(
    join(mutDir, "alpha.mjs"),
    `export default {
      files: { svc: "src/server/alpha.ts", css: "../docs/mockups/app.css" },
      extraCopies: ["public/live/shared.js"],
      cases: [
        ["svc", "a", "b"],
        ["css", "c", "d", "beta-override"],
        ["src/direct/file.ts", "x", "y"],
      ],
    };\n`,
  );
  const index = loadAppMutationIndex(cwd);
  assert.deepEqual(index.get("app/src/server/alpha.ts"), ["alpha"]);
  assert.deepEqual(index.get("docs/mockups/app.css"), ["beta-override"]);
  assert.deepEqual(index.get("app/src/direct/file.ts"), ["alpha"]);
  assert.deepEqual(index.get("app/public/live/shared.js"), ["alpha", "beta-override"]);
  assert.deepEqual(index.get("app/tests/mutations/alpha.mjs"), ["alpha", "beta-override"]);
  assert.deepEqual(index.get("app/tests/db/alpha.test.ts"), ["alpha"]);
  assert.deepEqual(index.get("app/tests/db/beta-override.test.ts"), ["beta-override"]);

  // Reject unsafe relative path traversal.
  writeFileSync(
    join(mutDir, "unsafe.mjs"),
    `export default { files: { bad: "../../etc/passwd" }, cases: [["bad", "a", "b"]] };\n`,
  );
  assert.throws(() => loadAppMutationIndex(cwd), /Unsafe mutation file path/);
  rmSync(join(mutDir, "unsafe.mjs"));

  // Reject missing default export.
  writeFileSync(join(mutDir, "broken.mjs"), `const x = 1;\n`);
  assert.throws(() => loadAppMutationIndex(cwd), /Missing default export/);
  rmSync(join(mutDir, "broken.mjs"));

  // Real repository smoke check when running in the repo tree.
  if (existsSync("../app/tests/mutations")) {
    const repoIndex = loadAppMutationIndex("..");
    assert.ok(repoIndex.get("app/public/live/hayate-live.js")?.includes("hayate-live-parity"));
    assert.ok(repoIndex.get("docs/mockups/deck.js")?.includes("dev-release-ci-stability"));
  }
});

test("PR の親との差分を読む。削除済み spec の除外・改名元・比較失敗・差分ミューテーション・push と手動実行を守る", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "taka-ci-scope-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = () => {
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  mkdirSync(join(cwd, "app/tests/mutations"), { recursive: true });
  mkdirSync(join(cwd, "app/src"), { recursive: true });
  writeFileSync(join(cwd, "source.ts"), "export const n = 1;\n");
  writeFileSync(join(cwd, "app/src/target.ts"), "export const ok = true;\n");
  writeFileSync(
    join(cwd, "app/tests/mutations/target-suite.mjs"),
    `export default { files: { target: "src/target.ts" }, cases: [["target", "true", "false"]] };\n`,
  );
  writeFileSync(join(cwd, "app/tests/removed.spec.ts"), "export {};\n");
  const base = commit();
  mkdirSync(join(cwd, "docs"));
  writeFileSync(join(cwd, "docs/test.md"), "test\n");
  const next = commit();
  assert.deepEqual(verificationPlan("pull_request", base, cwd), {
    scope: "docs",
    specs: [],
    mutations: noMutations,
  });
  for (const event of ["push", "workflow_dispatch"])
    assert.deepEqual(verificationPlan(event, base, cwd), {
      scope: "full",
      specs: [],
      mutations: noMutations,
    });
  assert.deepEqual(verificationPlan("pull_request", "", cwd), {
    scope: "full",
    specs: [],
    mutations: noMutations,
  });
  assert.deepEqual(verificationPlan("pull_request", base, join(cwd, "missing")), {
    scope: "full",
    specs: [],
    mutations: noMutations,
  });
  writeFileSync(join(cwd, "docs/extra.md"), "more\n");
  const docs = commit();
  assert.deepEqual(verificationPlan("pull_request", next, cwd), {
    scope: "docs",
    specs: [],
    mutations: noMutations,
  });
  assert.deepEqual(verificationPlan("pull_request", base, cwd), {
    scope: "full",
    specs: [],
    mutations: noMutations,
  });
  git("mv", "source.ts", "docs/source.md");
  const renamed = commit();
  assert.deepEqual(verificationPlan("pull_request", docs, cwd), {
    scope: "pr-fast",
    specs: [],
    mutations: noMutations,
  });
  writeFileSync(join(cwd, "app/tests/added.spec.ts"), "export {};\n");
  rmSync(join(cwd, "app/tests/removed.spec.ts"));
  const specCommit = commit();
  assert.deepEqual(verificationPlan("pull_request", renamed, cwd), {
    scope: "pr-specs",
    specs: ["tests/added.spec.ts"],
    mutations: noMutations,
  });
  // Touching a file targeted by a mutation suite selects that suite automatically.
  writeFileSync(join(cwd, "app/src/target.ts"), "export const ok = 1 === 1;\n");
  const targetCommit = commit();
  assert.deepEqual(verificationPlan("pull_request", specCommit, cwd), {
    scope: "pr-fast",
    specs: [],
    mutations: { appSuites: ["target-suite"], mcp: false, infra: false },
  });
  // Broken mutation file fails closed to scope: "full".
  writeFileSync(join(cwd, "app/tests/mutations/broken.mjs"), "not valid export;\n");
  commit();
  assert.deepEqual(verificationPlan("pull_request", targetCommit, cwd), {
    scope: "full",
    specs: [],
    mutations: noMutations,
  });
});
