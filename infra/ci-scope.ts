import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, posix } from "node:path";
import { runInNewContext } from "node:vm";

const docPath =
  /^(?:(?:app\/)?(?:README|AGENTS)\.md|docs\/[a-z0-9-]+\.md|\.github\/pull_request_template\.md)$/;
const specPath = /^app\/tests\/[a-z0-9-]+\.spec\.ts$/;
const suiteNamePattern = /^[a-z0-9-]+$/;
const mutationRunnerPaths = new Set([
  "app/tests/planning-mutations.mjs",
  "app/tests/planning-mutations-loader.mjs",
]);
const infraMutationExtraPaths = new Set([
  ".github/workflows/ci.yml",
  "app/scripts/deployment-release.mjs",
]);

export type MutationTargets = {
  appSuites: string[];
  mcp: boolean;
  infra: boolean;
};

export type VerificationPlan = {
  scope: "docs" | "pr-fast" | "pr-specs" | "full";
  specs: string[];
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

// PRs run lightweight verification plus diff-targeted mutations: docs-only skips tests;
// code and config PRs run checks + @api, matched mutation suites, and changed Playwright specs.
// Directories below docs/ ship with the app and are never treated as docs-only.
export function planFor(
  paths: string[],
  optionsOrExists: PlanForOptions | ((path: string) => boolean) = {},
): VerificationPlan {
  const options: PlanForOptions =
    typeof optionsOrExists === "function" ? { exists: optionsOrExists } : optionsOrExists;
  const exists = options.exists ?? (() => true);
  const appMutationIndex = options.appMutationIndex ?? new Map<string, readonly string[]>();

  if (!paths.length) return { scope: "full", specs: [], mutations: emptyMutations() };
  const changes = paths.filter((path) => !docPath.test(path));
  if (!changes.length) return { scope: "docs", specs: [], mutations: emptyMutations() };
  if (changes.some((path) => mutationRunnerPaths.has(path))) {
    return { scope: "full", specs: [], mutations: emptyMutations() };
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

  const specs = [
    ...new Set(
      changes
        .filter((path) => specPath.test(path) && exists(path))
        .map((path) => path.slice("app/".length)),
    ),
  ].sort();
  if (specs.length) return { scope: "pr-specs", specs, mutations };
  return { scope: "pr-fast", specs: [], mutations };
}

export function verificationPlan(
  event: string,
  base: string,
  cwd = process.cwd(),
): VerificationPlan {
  if (event !== "pull_request" || !/^[0-9a-f]{40}$/.test(base))
    return { scope: "full", specs: [], mutations: emptyMutations() };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    // GitHub checks out the PR merge commit. Compare with its first parent,
    // keeping both sides of renames and never splitting a filename on LF.
    if (git("rev-parse", "HEAD^1").trim() !== base)
      return { scope: "full", specs: [], mutations: emptyMutations() };
    const diff = git("diff", "--no-renames", "--name-only", "-z", base, "HEAD", "--");
    const appMutationIndex = loadAppMutationIndex(cwd);
    return planFor(diff.split("\0").filter(Boolean), {
      exists: (path) => existsSync(join(cwd, path)),
      appMutationIndex,
    });
  } catch {
    console.warn("Could not read PR diff or mutation index, running all checks");
    return { scope: "full", specs: [], mutations: emptyMutations() };
  }
}

if (import.meta.main) {
  const plan = verificationPlan(process.env.GITHUB_EVENT_NAME ?? "", process.env.BASE_SHA ?? "");
  const specs = plan.specs.join(" ");
  const appMutations = plan.mutations.appSuites.join(",");
  const mcpMutations = String(plan.mutations.mcp);
  const infraMutations = String(plan.mutations.infra);
  const details = [
    specs ? `specs=${specs}` : "",
    appMutations ? `app_mutations=${appMutations}` : "",
    plan.mutations.mcp ? "mcp_mutations=true" : "",
    plan.mutations.infra ? "infra_mutations=true" : "",
  ]
    .filter(Boolean)
    .join(" ");
  console.log("Verification scope:", plan.scope, details ? `(${details})` : "");
  appendFileSync(
    process.env.GITHUB_OUTPUT!,
    `scope=${plan.scope}\nspecs=${specs}\napp_mutations=${appMutations}\nmcp_mutations=${mcpMutations}\ninfra_mutations=${infraMutations}\n`,
  );
}
