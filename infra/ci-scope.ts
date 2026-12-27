import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, posix } from "node:path";
import { runInNewContext } from "node:vm";

const docPath =
  /^(?:(?:app\/)?(?:README|AGENTS)\.md|docs\/[a-z0-9-]+\.md|\.github\/pull_request_template\.md)$/;
const specPath = /^app\/tests\/[a-z0-9-]+\.spec\.ts$/;
const validSpecOutputPattern = /^tests\/[a-z0-9-]+\.spec\.ts$/;
const liveOrMockupAssetPattern = /^(?:app\/public\/live|docs\/mockups)\/([a-z0-9-]+)\.(?:js|css)$/;
const suiteNamePattern = /^[a-z0-9-]+$/;
const mutationRunnerPaths = new Set([
  "app/tests/planning-mutations.mjs",
  "app/tests/planning-mutations-loader.mjs",
]);
const infraMutationExtraPaths = new Set([
  ".github/workflows/ci.yml",
  "app/scripts/deployment-release.mjs",
]);

const workerImpactPrefixes = [
  "app/src/server/",
  "app/src/lib/",
  "app/src/app/api/",
  "app/src/app/app/",
  "app/src/app/login/",
  "app/src/app/register/",
  "app/src/app/consent/",
  "app/src/app/oauth/",
  "app/drizzle/",
  "app/scripts/",
  "app/public/recordings/",
  "assets/brand/",
  "cron/",
];

const workerImpactExactPaths = new Set([
  "app/tests/worker.mjs",
  "app/worker.js",
  "app/wrangler.json",
  "app/open-next.config.ts",
  "app/next.config.ts",
  "app/assets.headers",
  "app/public/demo.webp",
  "app/public/onboarding-demo.webp",
  "app/public/push-sw.js",
]);

const sharedBoardClsPaths = new Set([
  "app/scripts/assets.mjs",
  "app/scripts/deployment-release.mjs",
  "docs/mockups/index.html",
  "docs/mockups/app.css",
  "docs/mockups/app.js",
  "app/public/live/loading-ui.css",
  "app/public/live/loading-ui.js",
  "app/public/live/model.js",
  "app/public/live/board.css",
]);

const mobileDeckPaths = new Set([
  "docs/mockups/deck.js",
  "docs/mockups/deck.css",
  "app/public/live/bottom-sheet.js",
]);

const hayateCorePaths = new Set([
  "app/public/live/hayate.js",
  "app/public/live/hayate.css",
  "app/public/live/hayate-live.js",
  "app/public/live/hayate-contexts.js",
  "app/public/live/hayate-views.js",
  "app/public/live/hayate-actions.js",
]);

const impactSpecRules: ReadonlyArray<{
  match: (path: string) => boolean;
  specs: readonly string[];
}> = [
  {
    match: (path) => sharedBoardClsPaths.has(path),
    specs: ["tests/loading-cls.spec.ts", "tests/web-ui-parity.spec.ts", "tests/detail-layout.spec.ts"],
  },
  {
    match: (path) => mobileDeckPaths.has(path),
    specs: ["tests/mobile-board-overscroll.spec.ts", "tests/hayate-orb.spec.ts", "tests/mobile-touch.spec.ts"],
  },
  {
    match: (path) =>
      path === "app/src/app/account/plan-panel.tsx" ||
      path.startsWith("app/src/server/billing/") ||
      path.startsWith("app/src/app/api/billing/"),
    specs: ["tests/billing.spec.ts"],
  },
  {
    match: (path) => hayateCorePaths.has(path),
    specs: ["tests/hayate-live-parity.spec.ts", "tests/header-help.spec.ts"],
  },
  {
    match: (path) => path.startsWith("docs/site/") || path === "app/src/app/page.tsx",
    specs: ["tests/site.spec.ts"],
  },
  {
    match: (path) =>
      path.startsWith("docs/admin/") ||
      path === "app/public/live/admin.js" ||
      path.startsWith("app/src/app/_admin/"),
    specs: ["tests/admin.spec.ts"],
  },
];

export type MutationTargets = {
  appSuites: string[];
  mcp: boolean;
  infra: boolean;
};

export type VerificationPlan = {
  scope: "docs" | "pr-fast" | "pr-specs" | "full";
  specs: string[];
  worker: boolean;
  mutations: MutationTargets;
};

export type PlanForOptions = {
  exists?: (path: string) => boolean;
  appMutationIndex?: ReadonlyMap<string, readonly string[]>;
};

function emptyMutations(): MutationTargets {
  return { appSuites: [], mcp: false, infra: false };
}

function isSafeRelativePath(path: unknown): path is string {
  if (typeof path !== "string" || path.length === 0) return false;
  if (path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  const normalized = posix.normalize(path);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../..")) return false;
  return true;
}

function addIndexEntry(index: Map<string, Set<string>>, repoPath: string, suite: string) {
  const normalized = posix.normalize(repoPath);
  let suites = index.get(normalized);
  if (!suites) {
    suites = new Set();
    index.set(normalized, suites);
  }
  suites.add(suite);
}

export function needsWorkerCheck(changes: readonly string[]): boolean {
  return changes.some(
    (path) =>
      workerImpactExactPaths.has(path) ||
      workerImpactPrefixes.some((prefix) => path.startsWith(prefix)),
  );
}

export function relatedSpecsFor(
  changes: readonly string[],
  exists: (path: string) => boolean,
): string[] {
  const matched = new Set<string>();
  const addIfExists = (specRelToApp: string) => {
    if (!validSpecOutputPattern.test(specRelToApp)) return;
    if (exists("app/" + specRelToApp)) matched.add(specRelToApp);
  };

  for (const path of changes) {
    if (specPath.test(path)) {
      addIfExists(path.slice("app/".length));
    }
    const assetMatch = liveOrMockupAssetPattern.exec(path);
    if (assetMatch) {
      addIfExists(`tests/${assetMatch[1]}.spec.ts`);
    }
    for (const rule of impactSpecRules) {
      if (rule.match(path)) {
        for (const spec of rule.specs) addIfExists(spec);
      }
    }
  }

  return [...matched].sort();
}

// Statically parse app/tests/mutations/*.mjs inside an isolated VM sandbox
// (zero host globals, no imports) to map repo-relative file paths -> app mutation suites.
export function loadAppMutationIndex(cwd = process.cwd()): Map<string, string[]> {
  const mutationsDir = join(cwd, "app/tests/mutations");
  if (!existsSync(mutationsDir)) return new Map();

  const entries = readdirSync(mutationsDir)
    .filter((name) => name.endsWith(".mjs") && !name.startsWith("."))
    .sort();
  const rawIndex = new Map<string, Set<string>>();

  for (const filename of entries) {
    const fileSuiteName = basename(filename, ".mjs");
    if (!suiteNamePattern.test(fileSuiteName)) {
      throw new Error("Invalid mutation suite filename: " + filename);
    }
    const source = readFileSync(join(mutationsDir, filename), "utf8");
    const wrapped = source.replace(/^\s*export\s+default\b/m, "module.exports =");
    if (wrapped === source) {
      throw new Error("Missing default export in mutation suite: " + filename);
    }
    const sandbox: { module: { exports: unknown } } = { module: { exports: null } };
    runInNewContext(wrapped, sandbox, { timeout: 500 });
    const mod = sandbox.module.exports as {
      suite?: unknown;
      files?: unknown;
      extraCopies?: unknown;
      cases?: unknown;
    } | null;
    if (!mod || typeof mod !== "object" || Array.isArray(mod)) {
      throw new Error("Invalid mutation suite object: " + filename);
    }
    const defaultSuite = mod.suite ?? fileSuiteName;
    if (typeof defaultSuite !== "string" || !suiteNamePattern.test(defaultSuite)) {
      throw new Error("Invalid suite name in " + filename);
    }
    const filesObj = mod.files ?? {};
    if (!filesObj || typeof filesObj !== "object" || Array.isArray(filesObj)) {
      throw new Error("Invalid files map in " + filename);
    }
    const files = filesObj as Record<string, unknown>;
    for (const relPath of Object.values(files)) {
      if (!isSafeRelativePath(relPath)) {
        throw new Error("Unsafe mutation file path in " + filename);
      }
    }
    const extraCopies = mod.extraCopies ?? [];
    if (!Array.isArray(extraCopies) || !extraCopies.every(isSafeRelativePath)) {
      throw new Error("Invalid extraCopies in " + filename);
    }
    if (!Array.isArray(mod.cases) || mod.cases.length === 0) {
      throw new Error("Empty cases in " + filename);
    }

    const moduleSuites = new Set<string>();
    for (const entry of mod.cases) {
      if (!Array.isArray(entry) || entry.length < 3 || entry.length > 4) {
        throw new Error("Invalid case tuple in " + filename);
      }
      const [fileRef, , , caseSuiteOverride] = entry;
      const caseSuite = caseSuiteOverride ?? defaultSuite;
      if (typeof caseSuite !== "string" || !suiteNamePattern.test(caseSuite)) {
        throw new Error("Invalid case suite in " + filename);
      }
      if (typeof fileRef !== "string" || !fileRef) {
        throw new Error("Invalid fileRef in " + filename);
      }
      const resolved = Object.hasOwn(files, fileRef) ? files[fileRef] : fileRef;
      if (!Object.hasOwn(files, fileRef) && !fileRef.includes("/")) {
        throw new Error("Unknown file key in " + filename + ": " + fileRef);
      }
      if (!isSafeRelativePath(resolved)) {
        throw new Error("Unsafe case file path in " + filename);
      }
      moduleSuites.add(caseSuite);
      addIndexEntry(rawIndex, posix.join("app", resolved), caseSuite);
    }

    for (const suite of moduleSuites) {
      addIndexEntry(rawIndex, `app/tests/mutations/${filename}`, suite);
      addIndexEntry(rawIndex, `app/tests/db/${suite}.test.ts`, suite);
      for (const extra of extraCopies) {
        addIndexEntry(rawIndex, posix.join("app", extra), suite);
      }
    }
  }

  return new Map(
    [...rawIndex.entries()].map(([path, suites]) => [path, [...suites].sort()]),
  );
}

// PRs run lightweight verification plus diff-targeted mutations, impact-based Worker
// checks, and changed + related/core UI Playwright specs.
// Directories below docs/ ship with the app and are never treated as docs-only.
export function planFor(
  paths: string[],
  optionsOrExists: PlanForOptions | ((path: string) => boolean) = {},
): VerificationPlan {
  const options: PlanForOptions =
    typeof optionsOrExists === "function" ? { exists: optionsOrExists } : optionsOrExists;
  const exists = options.exists ?? (() => true);
  const appMutationIndex = options.appMutationIndex ?? new Map<string, readonly string[]>();

  if (!paths.length) return { scope: "full", specs: [], worker: false, mutations: emptyMutations() };
  const changes = paths.filter((path) => !docPath.test(path));
  if (!changes.length) return { scope: "docs", specs: [], worker: false, mutations: emptyMutations() };
  if (changes.some((path) => mutationRunnerPaths.has(path))) {
    return { scope: "full", specs: [], worker: false, mutations: emptyMutations() };
  }

  const matchedAppSuites = new Set<string>();
  for (const path of changes) {
    const normalized = posix.normalize(path);
    for (const suite of appMutationIndex.get(normalized) ?? []) {
      if (suiteNamePattern.test(suite)) matchedAppSuites.add(suite);
    }
  }
  const mutations: MutationTargets = {
    appSuites: [...matchedAppSuites].sort(),
    mcp: changes.some((path) => path.startsWith("mcp/")),
    infra: changes.some((path) => path.startsWith("infra/") || infraMutationExtraPaths.has(path)),
  };
  const worker = needsWorkerCheck(changes);
  const specs = relatedSpecsFor(changes, exists);

  if (specs.length) return { scope: "pr-specs", specs, worker, mutations };
  return { scope: "pr-fast", specs: [], worker, mutations };
}

export function verificationPlan(
  event: string,
  base: string,
  cwd = process.cwd(),
): VerificationPlan {
  if (event !== "pull_request" || !/^[0-9a-f]{40}$/.test(base))
    return { scope: "full", specs: [], worker: false, mutations: emptyMutations() };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    // GitHub checks out the PR merge commit. Compare with its first parent,
    // keeping both sides of renames and never splitting a filename on LF.
    if (git("rev-parse", "HEAD^1").trim() !== base)
      return { scope: "full", specs: [], worker: false, mutations: emptyMutations() };
    const diff = git("diff", "--no-renames", "--name-only", "-z", base, "HEAD", "--");
    const appMutationIndex = loadAppMutationIndex(cwd);
    return planFor(diff.split("\0").filter(Boolean), {
      exists: (path) => existsSync(join(cwd, path)),
      appMutationIndex,
    });
  } catch {
    console.warn("Could not read PR diff or mutation index, running all checks");
    return { scope: "full", specs: [], worker: false, mutations: emptyMutations() };
  }
}

export type PlanSummaryContext = {
  event?: string;
  refName?: string;
  sha?: string;
};

const safeEventPattern = /^[a-z_]{1,40}$/;
const safeRefPattern = /^[A-Za-z0-9._/-]{1,80}$/;
const fullShaPattern = /^[0-9a-f]{40}$/;

function formatTrigger(context: PlanSummaryContext): string {
  const parts: string[] = [];
  if (context.event && safeEventPattern.test(context.event)) {
    parts.push(`\`${context.event}\``);
  }
  if (
    context.event !== "pull_request" &&
    context.refName &&
    safeRefPattern.test(context.refName)
  ) {
    parts.push(`\`${context.refName}\``);
  }
  if (context.sha && fullShaPattern.test(context.sha)) {
    parts.push(`\`${context.sha.slice(0, 7)}\``);
  }
  return parts.length ? parts.join(" · ") : "—";
}

export function formatPlanSummary(
  plan: VerificationPlan,
  context: PlanSummaryContext = {},
): string {
  const scopeLabel =
    plan.scope === "full"
      ? "🔵 **フル検証**（全件チェック・全ミューテーション・E2E 8 分割）"
      : plan.scope === "pr-specs"
        ? "🟢 **PR 差分＋関連 E2E**"
        : plan.scope === "pr-fast"
          ? "🟢 **PR 高速検証**（Lint・型・単体/結合・`@api`・ビルド）"
          : "📄 **ドキュメントのみ**（資格情報・D1 移行検査のみ）";

  const workerLabel =
    plan.scope === "full"
      ? "✅ 実行（D1 ローカル移行含む）"
      : plan.scope === "docs"
        ? "⏭️ スキップ"
        : plan.worker
          ? "✅ 実行（変更影響あり）"
          : "⏭️ 対象外";

  const mutationParts: string[] = [];
  if (plan.mutations.appSuites.length) {
    mutationParts.push(`\`app\`: ${plan.mutations.appSuites.length} 件`);
  }
  if (plan.mutations.mcp) mutationParts.push("`mcp`");
  if (plan.mutations.infra) mutationParts.push("`infra`");

  const mutationLabel =
    plan.scope === "full"
      ? "✅ 全件（`app` 全スイート · `mcp` · `infra`）"
      : plan.scope === "docs"
        ? "⏭️ スキップ"
        : mutationParts.length
          ? `🎯 差分実行（${mutationParts.join(" · ")}）`
          : "⏭️ 対象なし";

  const e2eLabel =
    plan.scope === "full"
      ? "✅ 全件（Playwright 8 分割）"
      : plan.scope === "docs"
        ? "⏭️ スキップ"
        : plan.scope === "pr-specs"
          ? `🎯 関連 ${plan.specs.length} 件（\`CI / E2E (PR)\`）`
          : "⏭️ `@api` のみ（`CI / Checks` 内）";

  const lines = [
    `## 🧭 実行プラン　\`${plan.scope}\``,
    "",
    "| 項目 | 設定 |",
    "| --- | --- |",
    `| トリガー | ${formatTrigger(context)} |`,
    `| 検証スコープ | ${scopeLabel} |`,
    `| Worker ビルド / テスト | ${workerLabel} |`,
    `| ミューテーション | ${mutationLabel} |`,
    `| E2E テスト | ${e2eLabel} |`,
    "",
  ];

  const hasTargetedDetails =
    plan.scope !== "full" && (plan.specs.length > 0 || mutationParts.length > 0);
  if (hasTargetedDetails) {
    const detailCounts: string[] = [];
    if (plan.specs.length) detailCounts.push(`E2E ${plan.specs.length} 件`);
    if (mutationParts.length) {
      const targetCount =
        plan.mutations.appSuites.length +
        (plan.mutations.mcp ? 1 : 0) +
        (plan.mutations.infra ? 1 : 0);
      detailCounts.push(`ミューテーション ${targetCount} 対象`);
    }
    lines.push(`<details>`, `<summary>対象の詳細を見る（${detailCounts.join(" · ")}）</summary>`, "");
    if (plan.specs.length) {
      lines.push("**E2E スペック**", ...plan.specs.map((spec) => `- \`${spec}\``), "");
    }
    if (mutationParts.length) {
      lines.push("**ミューテーション対象**");
      if (plan.mutations.appSuites.length) {
        lines.push(`- \`app\`: ${plan.mutations.appSuites.map((s) => `\`${s}\``).join(", ")}`);
      }
      if (plan.mutations.mcp) lines.push("- `mcp`: 有効");
      if (plan.mutations.infra) lines.push("- `infra`: 有効");
      lines.push("");
    }
    lines.push("</details>", "");
  }

  return lines.join("\n");
}

if (import.meta.main) {
  const plan = verificationPlan(process.env.GITHUB_EVENT_NAME ?? "", process.env.BASE_SHA ?? "");
  const specs = plan.specs.join(" ");
  const worker = String(plan.worker);
  const appMutations = plan.mutations.appSuites.join(",");
  const mcpMutations = String(plan.mutations.mcp);
  const infraMutations = String(plan.mutations.infra);
  const details = [
    specs ? `specs=${specs}` : "",
    plan.worker ? "worker=true" : "",
    appMutations ? `app_mutations=${appMutations}` : "",
    plan.mutations.mcp ? "mcp_mutations=true" : "",
    plan.mutations.infra ? "infra_mutations=true" : "",
  ]
    .filter(Boolean)
    .join(" ");
  console.log("Verification scope:", plan.scope, details ? `(${details})` : "");
  appendFileSync(
    process.env.GITHUB_OUTPUT!,
    `scope=${plan.scope}\nspecs=${specs}\nworker=${worker}\napp_mutations=${appMutations}\nmcp_mutations=${mcpMutations}\ninfra_mutations=${infraMutations}\n`,
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      formatPlanSummary(plan, {
        event: process.env.GITHUB_EVENT_NAME,
        refName: process.env.GITHUB_REF_NAME,
        sha: process.env.GITHUB_SHA,
      }),
    );
  }
}
