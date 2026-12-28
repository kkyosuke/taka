import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  loadAppMutationIndex,
  loadIosWebkitSpecs,
  needsIosWebkitCheck,
  needsWorkerCheck,
  planFor,
  relatedSpecsFor,
  verificationPlan,
} from "../ci-scope.ts";

const noMutations = { appSuites: [], mcp: false, infra: false };

test("PR の差分は説明資料のみスキップし、通常変更は簡易チェック・影響範囲の Worker/E2E/WebKit・差分ミューテーションに絞る", () => {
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
    "app/tests/instruction-learning.spec.ts",
    "app/tests/plan-comparison.spec.ts",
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
    iosWebkit: false,
    mutations: noMutations,
  });
  assert.deepEqual(planFor([...docs, specB, specA, specB], { exists, appMutationIndex: index }), {
    scope: "pr-specs",
    specs: ["tests/header-help.spec.ts", "tests/legal.spec.ts"],
    worker: false,
    iosWebkit: false,
    mutations: noMutations,
  });
  assert.deepEqual(planFor(["app/src/app/app/route.ts", specA], { exists, appMutationIndex: index }), {
    scope: "pr-specs",
    specs: ["tests/header-help.spec.ts"],
    worker: true,
    iosWebkit: true,
    mutations: noMutations,
  });
  assert.deepEqual(
    planFor([specA, specB], (path) => path === specA),
    { scope: "pr-specs", specs: ["tests/header-help.spec.ts"], worker: false, iosWebkit: false, mutations: noMutations },
  );
  assert.deepEqual(
    planFor([specA], () => false),
    { scope: "pr-fast", specs: [], worker: false, iosWebkit: false, mutations: noMutations },
  );
  assert.deepEqual(planFor([]), { scope: "full", specs: [], worker: false, iosWebkit: false, mutations: noMutations });

  // Billing server + mockup CSS change triggers Worker test, iOS WebKit check, billing E2E, and matched app mutation suites.
  assert.deepEqual(
    planFor(["app/src/server/billing/service.ts", "docs/mockups/filters.css"], { exists, appMutationIndex: index }),
    {
      scope: "pr-specs",
      specs: ["tests/billing.spec.ts"],
      worker: true,
      iosWebkit: true,
      mutations: { appSuites: ["billing", "loading-ui", "plan"], mcp: false, infra: false },
    },
  );
  // The learning upsell also opens the plan comparison and upgrades to Premium.
  for (const path of [
    "app/src/app/account/plan-panel.tsx",
    "app/public/live/plan-dialog.css",
    "app/src/shared/plans.ts",
  ]) {
    assert.deepEqual(relatedSpecsFor([path], exists), [
      "tests/billing.spec.ts",
      "tests/instruction-learning.spec.ts",
      "tests/plan-comparison.spec.ts",
    ], path);
  }
  // Direct stem match: gyro-parallax.js automatically triggers tests/gyro-parallax.spec.ts + iOS WebKit.
  assert.deepEqual(planFor(["app/public/live/gyro-parallax.js"], { exists }), {
    scope: "pr-specs",
    specs: ["tests/gyro-parallax.spec.ts"],
    worker: false,
    iosWebkit: true,
    mutations: noMutations,
  });
  // Shared board asset change triggers Worker test + iOS WebKit + core CLS/UI parity E2E specs.
  assert.deepEqual(planFor(["app/scripts/assets.mjs"], { exists }), {
    scope: "pr-specs",
    specs: ["tests/detail-layout.spec.ts", "tests/loading-cls.spec.ts", "tests/web-ui-parity.spec.ts"],
    worker: true,
    iosWebkit: true,
    mutations: noMutations,
  });
  // Mobile deck change triggers overscroll/orb/touch specs + iOS WebKit without requiring Worker rebuild.
  assert.deepEqual(planFor(["docs/mockups/deck.js"], { exists }), {
    scope: "pr-specs",
    specs: ["tests/hayate-orb.spec.ts", "tests/mobile-board-overscroll.spec.ts", "tests/mobile-touch.spec.ts"],
    worker: false,
    iosWebkit: true,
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

  // iOS WebKit impact detection: UI/PWA/Safari/mobile client files vs backend/API/infra-only files.
  const customIosSpecs = new Set(["app/tests/ios-safari.spec.ts", "app/tests/viewport-zoom-lock.spec.ts"]);
  for (const iosFile of [
    "app/public/live/viewport-zoom-lock.js",
    "app/public/taka.webmanifest",
    "app/public/push-sw.js",
    "docs/mockups/app.css",
    "docs/site/site.css",
    "app/src/ui/board-choice.tsx",
    "app/src/app/login/page.tsx",
    "app/src/app/account/content.tsx",
    "app/src/app/app/route.ts",
    "app/src/app/layout.tsx",
    "app/src/app/style.css",
    "app/src/app/custom/panel.tsx",
    "app/src/shared/home-screen.ts",
    "app/playwright.ios.config.ts",
    "app/playwright.ios-suite.ts",
    "app/tests/viewport-zoom-lock.spec.ts",
  ]) {
    assert.equal(needsIosWebkitCheck([iosFile], customIosSpecs), true, iosFile);
  }
  for (const nonIosFile of [
    unit,
    "app/src/server/tasks/service.ts",
    "app/src/app/api/tasks/route.ts",
    "app/src/app/api/widget/route.tsx",
    "mcp/src/server.ts",
    "cron/src/index.ts",
    "infra/config.ts",
    "app/tests/header-help.spec.ts",
  ]) {
    assert.equal(needsIosWebkitCheck([nonIosFile], customIosSpecs), false, nonIosFile);
  }
  if (existsSync("../app/playwright.ios-suite.ts")) {
    const repoIosSpecs = loadIosWebkitSpecs("..");
    assert.ok(repoIosSpecs.has("app/tests/ios-safari.spec.ts"));
    assert.ok(repoIosSpecs.has("app/tests/viewport-zoom-lock.spec.ts"));
  }

  assert.deepEqual(planFor(["mcp/src/server.ts"], { exists, appMutationIndex: index }), {
    scope: "pr-fast",
    specs: [],
    worker: false,
    iosWebkit: false,
    mutations: { appSuites: [], mcp: true, infra: false },
  });
  for (const infraTrigger of ["infra/config.ts", ".github/workflows/ci.yml", ".github/workflows/ios-simulator.yml"]) {
    assert.deepEqual(
      planFor([infraTrigger], { exists, appMutationIndex: index }),
      { scope: "pr-fast", specs: [], worker: false, iosWebkit: false, mutations: { appSuites: [], mcp: false, infra: true } },
      infraTrigger,
    );
  }
  assert.deepEqual(planFor(["app/scripts/deployment-release.mjs"], { exists, appMutationIndex: index }), {
    scope: "pr-specs",
    specs: ["tests/detail-layout.spec.ts", "tests/loading-cls.spec.ts", "tests/web-ui-parity.spec.ts"],
    worker: true,
    iosWebkit: false,
    mutations: { appSuites: [], mcp: false, infra: true },
  });
  for (const runner of ["app/tests/planning-mutations.mjs", "app/tests/planning-mutations-loader.mjs"]) {
    assert.deepEqual(
      planFor([runner], { exists, appMutationIndex: index }),
      { scope: "full", specs: [], worker: false, iosWebkit: false, mutations: noMutations },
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
    assert.equal(plan.iosWebkit, needsIosWebkitCheck([path]), path);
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
    iosWebkit: false,
    mutations: noMutations,
  });
  for (const event of ["push", "workflow_dispatch"])
    assert.deepEqual(verificationPlan(event, base, cwd), {
      scope: "full",
      specs: [],
      worker: false,
      iosWebkit: false,
      mutations: noMutations,
    });
  assert.deepEqual(verificationPlan("pull_request", "", cwd), {
    scope: "full",
    specs: [],
    worker: false,
    iosWebkit: false,
    mutations: noMutations,
  });
  assert.deepEqual(verificationPlan("pull_request", base, join(cwd, "missing")), {
    scope: "full",
    specs: [],
    worker: false,
    iosWebkit: false,
    mutations: noMutations,
  });
  writeFileSync(join(cwd, "docs/extra.md"), "more\n");
  const docs = commit();
  assert.deepEqual(verificationPlan("pull_request", next, cwd), {
    scope: "docs",
    specs: [],
    worker: false,
    iosWebkit: false,
    mutations: noMutations,
  });
  assert.deepEqual(verificationPlan("pull_request", base, cwd), {
    scope: "full",
    specs: [],
    worker: false,
    iosWebkit: false,
    mutations: noMutations,
  });
  git("mv", "source.ts", "docs/source.md");
  const renamed = commit();
  const impact = join(cwd, ".git/test-impact.json");
  const writeMap = (sha: string, other: string) => writeFileSync(impact, JSON.stringify({
    version: 1, sha, specs: {
      ["tests/" + other + ".spec.ts"]: { tests: 1, sources: [], imports: [] },
      "tests/billing.spec.ts": { tests: 3, sources: [], imports: ["app/src/server/billing/service.ts"] },
      "tests/gyro-parallax.spec.ts": { tests: 1, sources: ["app/public/live/gyro-parallax.js"], imports: [] },
    },
  }));
  writeMap(docs, "removed");
  assert.deepEqual(verificationPlan("pull_request", docs, cwd, impact), {
    scope: "full",
    specs: [],
    worker: false,
    iosWebkit: false,
    mutations: noMutations,
  });
  writeFileSync(join(cwd, "app/tests/added.spec.ts"), "export {};\n");
  rmSync(join(cwd, "app/tests/removed.spec.ts"));
  const specCommit = commit();
  writeMap(renamed, "removed");
  assert.deepEqual(verificationPlan("pull_request", renamed, cwd, impact), {
    scope: "full",
    specs: [],
    worker: false,
    iosWebkit: false,
    mutations: noMutations,
  });
  // Touching billing server file triggers Worker check, billing.spec.ts, and target-suite mutation (no iOS WebKit).
  writeFileSync(join(cwd, "app/src/server/billing/service.ts"), "export const ok = 1 === 1;\n");
  const billingCommit = commit();
  assert.equal(verificationPlan("pull_request", specCommit, cwd).scope, "full");
  assert.equal(verificationPlan("pull_request", specCommit, cwd, impact).scope, "full");
  writeMap(specCommit, "added");
  const summary: string[] = [];
  assert.deepEqual(verificationPlan("pull_request", specCommit, cwd, impact, line => summary.push(line)), {
    scope: "pr-specs",
    specs: ["tests/billing.spec.ts"],
    worker: true,
    iosWebkit: false,
    mutations: { appSuites: ["target-suite"], mcp: false, infra: false },
  });
  assert.match(summary.join("\n"), /billing\.spec\.ts.*既存ルール.*import/);
  // Touching gyro-parallax.js automatically triggers tests/gyro-parallax.spec.ts + iOS WebKit without Worker rebuild.
  writeFileSync(join(cwd, "app/public/live/gyro-parallax.js"), "export const g = 2;\n");
  const gyroCommit = commit();
  writeMap(billingCommit, "added");
  assert.deepEqual(verificationPlan("pull_request", billingCommit, cwd, impact), {
    scope: "pr-specs",
    specs: ["tests/gyro-parallax.spec.ts"],
    worker: false,
    iosWebkit: true,
    mutations: noMutations,
  });
  // Broken mutation file fails closed to scope: "full".
  writeFileSync(join(cwd, "app/tests/mutations/broken.mjs"), "not valid export;\n");
  commit();
  writeMap(gyroCommit, "added");
  assert.deepEqual(verificationPlan("pull_request", gyroCommit, cwd, impact), {
    scope: "full",
    specs: [],
    worker: false,
    iosWebkit: false,
    mutations: noMutations,
  });
});
