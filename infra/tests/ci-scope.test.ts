import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  formatPlanSummary,
  loadAppMutationIndex,
  needsWorkerCheck,
  planFor,
  relatedSpecsFor,
  verificationPlan,
} from "../ci-scope.ts";

const noMutations = { appSuites: [], mcp: false, infra: false };

test("PR の差分は説明資料のみスキップし、通常変更は簡易チェック・影響範囲の Worker/E2E・差分ミューテーションに絞る", () => {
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
  const existingSpecs = new Set([
    specA,
    specB,
    "app/tests/billing.spec.ts",
    "app/tests/gyro-parallax.spec.ts",
    "app/tests/loading-cls.spec.ts",
    "app/tests/web-ui-parity.spec.ts",
    "app/tests/detail-layout.spec.ts",
    "app/tests/mobile-board-overscroll.spec.ts",
    "app/tests/hayate-orb.spec.ts",
    "app/tests/mobile-touch.spec.ts",
    "app/tests/hayate-live-parity.spec.ts",
    "app/tests/site.spec.ts",
    "app/tests/admin.spec.ts",
  ]);
  const exists = (path: string) => existingSpecs.has(path);

  assert.deepEqual(planFor(docs, { exists, appMutationIndex: index }), {
    scope: "docs",
    specs: [],
    worker: false,
    mutations: noMutations,
  });
  assert.deepEqual(planFor([...docs, specB, specA, specB], { exists, appMutationIndex: index }), {
    scope: "pr-specs",
    specs: ["tests/header-help.spec.ts", "tests/legal.spec.ts"],
    worker: false,
    mutations: noMutations,
  });
  assert.deepEqual(planFor(["app/src/app/app/route.ts", specA], { exists, appMutationIndex: index }), {
    scope: "pr-specs",
    specs: ["tests/header-help.spec.ts"],
    worker: true,
    mutations: noMutations,
  });
  assert.deepEqual(
    planFor([specA, specB], (path) => path === specA),
    { scope: "pr-specs", specs: ["tests/header-help.spec.ts"], worker: false, mutations: noMutations },
  );
  assert.deepEqual(
    planFor([specA], () => false),
    { scope: "pr-fast", specs: [], worker: false, mutations: noMutations },
  );
  assert.deepEqual(planFor([]), { scope: "full", specs: [], worker: false, mutations: noMutations });

  // Billing server change triggers Worker test, billing E2E, and matched app mutation suites.
  assert.deepEqual(
    planFor(["app/src/server/billing/service.ts", "docs/mockups/filters.css"], { exists, appMutationIndex: index }),
    {
      scope: "pr-specs",
      specs: ["tests/billing.spec.ts"],
      worker: true,
      mutations: { appSuites: ["billing", "loading-ui", "plan"], mcp: false, infra: false },
    },
  );
  // Direct stem match: gyro-parallax.js automatically triggers tests/gyro-parallax.spec.ts.
  assert.deepEqual(planFor(["app/public/live/gyro-parallax.js"], { exists }), {
    scope: "pr-specs",
    specs: ["tests/gyro-parallax.spec.ts"],
    worker: false,
    mutations: noMutations,
  });
  // Shared board asset change triggers Worker test + core CLS/UI parity E2E specs.
  assert.deepEqual(planFor(["app/scripts/assets.mjs"], { exists }), {
    scope: "pr-specs",
    specs: ["tests/detail-layout.spec.ts", "tests/loading-cls.spec.ts", "tests/web-ui-parity.spec.ts"],
    worker: true,
    mutations: noMutations,
  });
  // Mobile deck change triggers overscroll/orb/touch specs without requiring Worker rebuild.
  assert.deepEqual(planFor(["docs/mockups/deck.js"], { exists }), {
    scope: "pr-specs",
    specs: ["tests/hayate-orb.spec.ts", "tests/mobile-board-overscroll.spec.ts", "tests/mobile-touch.spec.ts"],
    worker: false,
    mutations: noMutations,
  });
  // Hayate, site, and admin impact rules.
  assert.deepEqual(relatedSpecsFor(["app/public/live/hayate.js"], exists), [
    "tests/hayate-live-parity.spec.ts",
    "tests/header-help.spec.ts",
  ]);
  assert.deepEqual(relatedSpecsFor(["docs/site/index.html"], exists), ["tests/site.spec.ts"]);
  assert.deepEqual(relatedSpecsFor(["docs/admin/main.js"], exists), ["tests/admin.spec.ts"]);
  // Missing specs are silently omitted even when rules match.
  assert.deepEqual(relatedSpecsFor(["app/public/live/gyro-parallax.js", "docs/mockups/deck.js"], () => false), []);

  // Worker impact detection: exact worker files vs prefixes vs unrelated UI/infra/mcp files.
  for (const workerFile of [
    "app/tests/worker.mjs",
    "app/worker.js",
    "app/wrangler.json",
    "app/open-next.config.ts",
    "app/next.config.ts",
    "app/assets.headers",
    "app/public/push-sw.js",
    "app/src/server/tasks/service.ts",
    "app/src/lib/auth-settings.ts",
    "app/src/app/api/billing/sync/route.ts",
    "app/drizzle/0001.sql",
    "app/scripts/assets.mjs",
    "assets/brand/icon.svg",
    "cron/src/index.ts",
  ]) {
    assert.equal(needsWorkerCheck([workerFile]), true, workerFile);
  }
  for (const nonWorkerFile of [
    unit,
    "infra/config.ts",
    "mcp/src/server.ts",
    "docs/mockups/app.css",
    "app/public/live/gyro-parallax.js",
    "app/src/app/account/plan-panel.tsx",
  ]) {
    assert.equal(needsWorkerCheck([nonWorkerFile]), false, nonWorkerFile);
  }

  assert.deepEqual(planFor(["mcp/src/server.ts"], { exists, appMutationIndex: index }), {
    scope: "pr-fast",
    specs: [],
    worker: false,
    mutations: { appSuites: [], mcp: true, infra: false },
  });
  for (const infraTrigger of ["infra/config.ts", ".github/workflows/ci.yml"]) {
    assert.deepEqual(
      planFor([infraTrigger], { exists, appMutationIndex: index }),
      { scope: "pr-fast", specs: [], worker: false, mutations: { appSuites: [], mcp: false, infra: true } },
      infraTrigger,
    );
  }
  assert.deepEqual(planFor(["app/scripts/deployment-release.mjs"], { exists, appMutationIndex: index }), {
    scope: "pr-specs",
    specs: ["tests/detail-layout.spec.ts", "tests/loading-cls.spec.ts", "tests/web-ui-parity.spec.ts"],
    worker: true,
    mutations: { appSuites: [], mcp: false, infra: true },
  });
  for (const runner of ["app/tests/planning-mutations.mjs", "app/tests/planning-mutations-loader.mjs"]) {
    assert.deepEqual(
      planFor([runner], { exists, appMutationIndex: index }),
      { scope: "full", specs: [], worker: false, mutations: noMutations },
      runner,
    );
  }

  for (const path of [
    unit, "infra/config.ts", "cron/src/index.ts", "mcp/tests/server.test.ts",
    "app/src/lib/auth-settings.ts", "app/drizzle/0001.sql", "mcp/src/server.ts",
    "app/playwright.config.ts", "app/tests/task-client.ts", "infra/ci-scope.ts",
    "docs/mockups/filters.css", "docs/mockups/README.md",
    ".github/workflows/ci.yml", "bun.lock", "unknown", "docs/one.md\ndocs/two.md",
  ]) {
    const plan = planFor([...docs, path], { exists });
    assert.equal(plan.scope, "pr-fast", path);
    assert.deepEqual(plan.specs, [], path);
    assert.equal(plan.worker, needsWorkerCheck([path]), path);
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

test("PR の親との差分を読む。削除済み spec の除外・改名元・比較失敗・影響 Worker/E2E・差分ミューテーション・push と手動実行を守る", (t) => {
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
  mkdirSync(join(cwd, "app/src/server/billing"), { recursive: true });
  mkdirSync(join(cwd, "app/public/live"), { recursive: true });
  writeFileSync(join(cwd, "source.ts"), "export const n = 1;\n");
  writeFileSync(join(cwd, "app/src/server/billing/service.ts"), "export const ok = true;\n");
  writeFileSync(join(cwd, "app/public/live/gyro-parallax.js"), "export const g = 1;\n");
  writeFileSync(join(cwd, "app/tests/gyro-parallax.spec.ts"), "export {};\n");
  writeFileSync(join(cwd, "app/tests/billing.spec.ts"), "export {};\n");
  writeFileSync(
    join(cwd, "app/tests/mutations/target-suite.mjs"),
    `export default { files: { target: "src/server/billing/service.ts" }, cases: [["target", "true", "false"]] };\n`,
  );
  writeFileSync(join(cwd, "app/tests/removed.spec.ts"), "export {};\n");
  const base = commit();
  mkdirSync(join(cwd, "docs"));
  writeFileSync(join(cwd, "docs/test.md"), "test\n");
  const next = commit();
  assert.deepEqual(verificationPlan("pull_request", base, cwd), {
    scope: "docs",
    specs: [],
    worker: false,
    mutations: noMutations,
  });
  for (const event of ["push", "workflow_dispatch"])
    assert.deepEqual(verificationPlan(event, base, cwd), {
      scope: "full",
      specs: [],
      worker: false,
      mutations: noMutations,
    });
  assert.deepEqual(verificationPlan("pull_request", "", cwd), {
    scope: "full",
    specs: [],
    worker: false,
    mutations: noMutations,
  });
  assert.deepEqual(verificationPlan("pull_request", base, join(cwd, "missing")), {
    scope: "full",
    specs: [],
    worker: false,
    mutations: noMutations,
  });
  writeFileSync(join(cwd, "docs/extra.md"), "more\n");
  const docs = commit();
  assert.deepEqual(verificationPlan("pull_request", next, cwd), {
    scope: "docs",
    specs: [],
    worker: false,
    mutations: noMutations,
  });
  assert.deepEqual(verificationPlan("pull_request", base, cwd), {
    scope: "full",
    specs: [],
    worker: false,
    mutations: noMutations,
  });
  git("mv", "source.ts", "docs/source.md");
  const renamed = commit();
  assert.deepEqual(verificationPlan("pull_request", docs, cwd), {
    scope: "pr-fast",
    specs: [],
    worker: false,
    mutations: noMutations,
  });
  writeFileSync(join(cwd, "app/tests/added.spec.ts"), "export {};\n");
  rmSync(join(cwd, "app/tests/removed.spec.ts"));
  const specCommit = commit();
  assert.deepEqual(verificationPlan("pull_request", renamed, cwd), {
    scope: "pr-specs",
    specs: ["tests/added.spec.ts"],
    worker: false,
    mutations: noMutations,
  });
  // Touching billing server file triggers Worker check, billing.spec.ts, and target-suite mutation.
  writeFileSync(join(cwd, "app/src/server/billing/service.ts"), "export const ok = 1 === 1;\n");
  const billingCommit = commit();
  assert.deepEqual(verificationPlan("pull_request", specCommit, cwd), {
    scope: "pr-specs",
    specs: ["tests/billing.spec.ts"],
    worker: true,
    mutations: { appSuites: ["target-suite"], mcp: false, infra: false },
  });
  // Touching gyro-parallax.js automatically triggers tests/gyro-parallax.spec.ts without Worker rebuild.
  writeFileSync(join(cwd, "app/public/live/gyro-parallax.js"), "export const g = 2;\n");
  const gyroCommit = commit();
  assert.deepEqual(verificationPlan("pull_request", billingCommit, cwd), {
    scope: "pr-specs",
    specs: ["tests/gyro-parallax.spec.ts"],
    worker: false,
    mutations: noMutations,
  });
  // Broken mutation file fails closed to scope: "full".
  writeFileSync(join(cwd, "app/tests/mutations/broken.mjs"), "not valid export;\n");
  commit();
  assert.deepEqual(verificationPlan("pull_request", gyroCommit, cwd), {
    scope: "full",
    specs: [],
    worker: false,
    mutations: noMutations,
  });
});

test("formatPlanSummary と CLI はスコープ別のダッシュボードを安全に整形して GITHUB_STEP_SUMMARY に書き出す", (t) => {
  const sha = "a1b2c3d".padEnd(40, "0");

  const fullSummary = formatPlanSummary(
    { scope: "full", specs: [], worker: false, mutations: noMutations },
    { event: "push", refName: "main", sha },
  );
  assert.match(fullSummary, /^## 🧭 実行プラン　`full`/);
  assert.match(fullSummary, /\| トリガー \| `push` · `main` · `a1b2c3d` \|/);
  assert.match(fullSummary, /🔵 \*\*フル検証\*\*/);
  assert.match(fullSummary, /✅ 実行（D1 ローカル移行含む）/);
  assert.match(fullSummary, /✅ 全件（`app` 全スイート · `mcp` · `infra`）/);
  assert.match(fullSummary, /✅ 全件（Playwright 8 分割）/);
  assert.doesNotMatch(fullSummary, /<details>/);

  const prSpecsSummary = formatPlanSummary(
    {
      scope: "pr-specs",
      specs: ["tests/billing.spec.ts", "tests/loading-cls.spec.ts"],
      worker: true,
      mutations: { appSuites: ["billing", "loading-ui"], mcp: true, infra: true },
    },
    { event: "pull_request", refName: "123/merge", sha },
  );
  assert.match(prSpecsSummary, /^## 🧭 実行プラン　`pr-specs`/);
  assert.match(prSpecsSummary, /\| トリガー \| `pull_request` · `a1b2c3d` \|/);
  assert.doesNotMatch(prSpecsSummary, /123\/merge/);
  assert.match(prSpecsSummary, /🟢 \*\*PR 差分＋関連 E2E\*\*/);
  assert.match(prSpecsSummary, /✅ 実行（変更影響あり）/);
  assert.match(prSpecsSummary, /🎯 差分実行（`app`: 2 件 · `mcp` · `infra`）/);
  assert.match(prSpecsSummary, /🎯 関連 2 件（`CI \/ E2E \(PR\)`）/);
  assert.match(prSpecsSummary, /<details>/);
  assert.match(prSpecsSummary, /E2E 2 件 · ミューテーション 4 対象/);
  assert.match(prSpecsSummary, /- `tests\/billing\.spec\.ts`/);
  assert.match(prSpecsSummary, /- `app`: `billing`, `loading-ui`/);
  assert.match(prSpecsSummary, /- `mcp`: 有効/);
  assert.match(prSpecsSummary, /- `infra`: 有効/);

  const prFastSummary = formatPlanSummary(
    { scope: "pr-fast", specs: [], worker: false, mutations: noMutations },
    { event: "pull_request", sha },
  );
  assert.match(prFastSummary, /🟢 \*\*PR 高速検証\*\*/);
  assert.match(prFastSummary, /⏭️ 対象外/);
  assert.match(prFastSummary, /⏭️ 対象なし/);
  assert.match(prFastSummary, /⏭️ `@api` のみ/);
  assert.doesNotMatch(prFastSummary, /<details>/);

  const docsSummary = formatPlanSummary(
    { scope: "docs", specs: [], worker: false, mutations: noMutations },
    { event: "pull_request | evil", refName: "feat/`inject`", sha: "not-a-sha" },
  );
  assert.match(docsSummary, /📄 \*\*ドキュメントのみ\*\*/);
  assert.match(docsSummary, /\| トリガー \| — \|/);
  assert.doesNotMatch(docsSummary, /evil|inject|not-a-sha|<details>/);

  // CLI writes both GITHUB_OUTPUT and GITHUB_STEP_SUMMARY (and tolerates missing summary path).
  const cwd = mkdtempSync(join(tmpdir(), "taka-ci-scope-cli-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = () => {
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  writeFileSync(join(cwd, "README.md"), "# init\n");
  const base = commit();
  mkdirSync(join(cwd, "infra"), { recursive: true });
  writeFileSync(join(cwd, "infra/config.ts"), "export const x = 1;\n");
  const head = commit();
  const scriptPath = fileURLToPath(new URL("../ci-scope.ts", import.meta.url));
  const outPath = join(cwd, "out");
  const summaryPath = join(cwd, "summary");
  writeFileSync(outPath, "");
  writeFileSync(summaryPath, "");

  const res = spawnSync(process.execPath, [scriptPath], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_REF_NAME: "42/merge",
      GITHUB_SHA: head,
      BASE_SHA: base,
      GITHUB_OUTPUT: outPath,
      GITHUB_STEP_SUMMARY: summaryPath,
    },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(readFileSync(outPath, "utf8"), /scope=pr-fast\n.*infra_mutations=true\n/s);
  const rendered = readFileSync(summaryPath, "utf8");
  assert.match(rendered, /^## 🧭 実行プラン　`pr-fast`/);
  assert.match(rendered, new RegExp(`\`${head.slice(0, 7)}\``));
  assert.match(rendered, /- `infra`: 有効/);

  // Without GITHUB_STEP_SUMMARY set, CLI still exits cleanly.
  writeFileSync(outPath, "");
  const noSummary = spawnSync(process.execPath, [scriptPath], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF_NAME: "main",
      GITHUB_SHA: head,
      BASE_SHA: "",
      GITHUB_OUTPUT: outPath,
    },
  });
  assert.equal(noSummary.status, 0, noSummary.stderr);
  assert.match(readFileSync(outPath, "utf8"), /scope=full\n/);
});
