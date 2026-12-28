import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  copyFileSync,
  symlinkSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const requestedWorkers = Number(process.env.TAKA_MUTATION_WORKERS);
const defaultWorkers = Math.max(
  1,
  Number.isInteger(requestedWorkers) && requestedWorkers > 0
    ? requestedWorkers
    : Math.min(availableParallelism(), 8),
);

function runNodeTest(cwd, tests) {
  return new Promise((done) => {
    const args = tests.length === 1
      ? ["--test", "--test-isolation=none", tests[0]]
      : ["--test", ...tests];
    const child = spawn(process.execPath, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 60000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status: timedOut ? null : status, stdout, stderr });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ status: null, stdout, stderr: stderr + String(error) });
    });
  });
}

const moduleCases = [
  ["ci-scope", [
    ['event !== "pull_request"', 'event === "pull_request"'],
    ['.trim() !== base', '.trim() === base'],
    ['"--no-renames"', '"--find-renames"'],
    ['!paths.length', 'false'],
    ['if (exists("app/" + specRelToApp)) matched.add(specRelToApp);', 'matched.add(specRelToApp);'],
    ['if (specs.length) return { scope: "pr-specs", specs, worker, iosWebkit, mutations };', 'if (false) return { scope: "pr-specs", specs, worker, iosWebkit, mutations };'],
    ['if (changes.some((path) => mutationRunnerPaths.has(path))) {', 'if (false) {'],
    ['mcp: changes.some((path) => path.startsWith("mcp/")),', 'mcp: false,'],
    ['infra: changes.some((path) => path.startsWith("infra/") || infraMutationExtraPaths.has(path)),', 'infra: changes.some((path) => path.startsWith("infra/")),'],
    ['const caseSuite = caseSuiteOverride ?? defaultSuite;', 'const caseSuite = defaultSuite;'],
    ['if (wrapped === source) {', 'if (false) {'],
    ['if (!isSafeRelativePath(relPath)) {', 'if (false) {'],
    ['workerImpactExactPaths.has(path) ||', 'false ||'],
    ['workerImpactPrefixes.some((prefix) => path.startsWith(prefix))', 'false'],
    ['if (iosWebkitImpactExactPaths.has(normalized) || iosSpecs.has(normalized)) return true;', 'if (false) return true;'],
    ['if (iosWebkitImpactPrefixes.some((prefix) => normalized.startsWith(prefix))) return true;', 'if (false) return true;'],
    ['!normalized.startsWith("app/src/app/api/") &&', 'true &&'],
    ['"tests/instruction-learning.spec.ts", ', ''],
    ['if (!impactPath) return full(', 'if (true) return full('],
    ['if (assetMatch) {\n      addIfExists(`tests/${assetMatch[1]}.spec.ts`);\n    }', 'if (false) {}'],
    ['if (rule.match(path)) {\n        for (const spec of rule.specs) addIfExists(spec);\n      }', 'if (false) {}'],
  ]],
  ["test-impact", [
    ['data.sha !== sha', 'false'],
    ['if (expected.size)', 'if (false)'],
    ['if (entry.sources.includes(file))', 'if (false)'],
    ['if (entry.imports.includes(file))', 'if (false)'],
    ['if (isShared(file) ||', 'if (false ||'],
    ['reasons.size === 0', 'false'],
    ['count > maxSerialTests', 'count >= maxSerialTests'],
  ]],
  ["config", [
    ['"taka-intake-" + stage', '"taka-intake-dev"'],
    ['const geminiApiKey = env.GEMINI_API_KEY', 'const geminiApiKey = stage === "dev" && env.GEMINI_API_KEY'],
    ['stage === "prd" && env.TAKA_RELEASE_VERSION', 'env.TAKA_RELEASE_VERSION'],
    ['rateLimitingLimit: 120', 'rateLimitingLimit: 30'],
    ['const offset = stack === "dev" ? 100 : 0;', 'const offset = 0;'],
    ['if (stage === "dev") {', 'if (false) {'],
    ['"/invite/*",', ''],
    ['"/invite/*"', '"/invite*"'],
    ['mail.test(address) && domain.test(address.split("@")[1])', 'mail.test(address)'],
    ["[A-Za-z0-9._~-]{16,512}", "[A-Za-z0-9._~-]{15,512}"],
    ['required("AI_GATEWAY_TOKEN", /^[A-Za-z0-9._~-]{16,512}$/)', 'required("AI_GATEWAY_TOKEN", /^[A-Za-z0-9._~-]{15,512}$/)'],
    ['const aiGatewayToken = env.AI_GATEWAY_TOKEN', 'const aiGatewayToken = stage === "dev" && env.AI_GATEWAY_TOKEN'],
    ['"TAKA_GITHUB_CLIENT_SECRET", /^\\S{16,512}', '"TAKA_GITHUB_CLIENT_SECRET", /^\\S{15,512}'],
    ["authentication: true", "authentication: false"],
    ["byokOnly: true", "byokOnly: false"],
    ["collectLogs: false", "collectLogs: true"],
    ["cacheTtl: 0", "cacheTtl: 60"],
    ["retryMaxAttempts: 1", "retryMaxAttempts: 2"],
    ['"taka-attachments-" + stage', '"taka-attachments-prd"'],
    ['env.R2_STATE_BUCKET &&', 'false &&'],
    ['signupPolicy:\n      stage === "dev"', 'signupPolicy:\n      stage === "prd"'],
    ['stack !== "prd"', "false"],
    ["auth === cron", "false"],
    ["{32,}", "{31,}"],
    ['"TAKA_CRON_SECRET", /^\\S{32,}', '"TAKA_CRON_SECRET", /^\\S{31,}'],
    ['origin: "https://"', 'origin: "http://"'],
    ["{32}", "{31,32}"],
    ['? "-dev"', '? ""'],
    ['"taka-" + stage', '"taka-prd"'],
    ['"noreply@"', '"someone@"'],
    ["/^(?:sk|rk)_live_[A-Za-z0-9]{16,512}$/", "/^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,512}$/"],
    ["/^(?:sk|rk)_test_[A-Za-z0-9]{16,512}$/", "/^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,512}$/"],
    ["/^(?:sk|rk)_live_[A-Za-z0-9]{16,512}$/", "/^(?:sk|rk)_live_[A-Za-z0-9]{15,512}$/"],
  ]],
  ["zone", [
    ["zone.account?.id !== accountId", "false"],
    ['zone.status !== "active"', "false"],
    ["results.length !== 1", "false"],
    ["zone.name !== name", "false"],
    ["{32}", "{1,32}"],
  ]],
  ["ai-gateway-token", [
    ["!accountIdPattern.test(accountId)", "false"],
    ["group.name === AI_GATEWAY_RUN_PERMISSION_NAME &&", "true &&"],
    ["group.scopes.includes(ACCOUNT_TOKEN_SCOPE)", "true"],
    ["matches.length !== 1", "matches.length === 0"],
    ["group.isSelectable === false ||", "false ||"],
    ["!permissionGroupIdPattern.test(group.id)", "false"],
    ['return "taka-ai-gateway-run-" + stage;', 'return "taka-ai-gateway-run-dev";'],
    ['effect: "allow",', 'effect: "deny",'],
    ['[`${ACCOUNT_TOKEN_SCOPE}.${accountId}`]: "*",', '["com.cloudflare.api.account.*"]: "*",'],
    ["!permissionGroupIdPattern.test(permissionGroupId)", "false"],
  ]],
];

const flatModuleCases = [];
const moduleSources = new Map();
for (const [mod, mutations] of moduleCases) {
  const source = readFileSync(mod + ".ts", "utf8");
  moduleSources.set(mod, source);
  for (const [from, to] of mutations) {
    if (source.replace(from, to) === source) throw Error("Missing mutation " + from);
    flatModuleCases.push({ mod, from, to });
  }
}

const moduleWorkerCount = Math.min(defaultWorkers, flatModuleCases.length);
const moduleDirs = [];
try {
  for (let i = 0; i < moduleWorkerCount; i++) {
    const dir = mkdtempSync(join(tmpdir(), "taka-mutants-"));
    mkdirSync(join(dir, "tests"));
    for (const [mod, source] of moduleSources) {
      writeFileSync(join(dir, mod + ".ts"), source);
      copyFileSync("tests/" + mod + ".test.ts", join(dir, "tests/" + mod + ".test.ts"));
    }
    moduleDirs.push(dir);
  }
  const baseline = await runNodeTest(
    moduleDirs[0],
    [...moduleSources.keys()].map((mod) => "tests/" + mod + ".test.ts"),
  );
  if (baseline.status !== 0) throw Error("Baseline failed\n" + baseline.stdout + baseline.stderr);

  let next = 0;
  const results = Array.from({ length: flatModuleCases.length });
  await Promise.all(
    moduleDirs.map(async (dir) => {
      while (true) {
        const index = next++;
        if (index >= flatModuleCases.length) break;
        const { mod, from, to } = flatModuleCases[index];
        const target = join(dir, mod + ".ts");
        const source = moduleSources.get(mod);
        writeFileSync(target, source.replace(from, to));
        let result;
        try {
          result = await runNodeTest(dir, ["tests/" + mod + ".test.ts"]);
        } finally {
          writeFileSync(target, source);
        }
        results[index] = { from, result };
      }
    }),
  );
  for (const { from, result } of results) {
    if (result.status !== 1 || !result.stdout.includes("AssertionError"))
      throw Error("Check mutant " + from);
    console.log("Detected", from);
  }
} finally {
  for (const dir of moduleDirs) rmSync(dir, { recursive: true, force: true });
}

// Isolate the new CI guards and leave the actual workflow untouched.
const guardCases = [
  ["migrations", "previous.some", "previous.every"],
  ["migrations", "field.notnull &&", "false &&"],
  ["migrations", "&& !insertLegal.test(sql)", ""],
  ["migrations", "(?:`?legal_document`?|\"legal_document\")", "\\w+"],
  ["notify", 'redirect: "error"', 'redirect: "follow"'],
  ["notify", '"releasable", ', ""],
  ["notify", '"release_tag", ', ""],
  ["notify", '!["verify", "release_head", "releasable", "release_tag", "dev", "prd"].includes(job)', "false"],
  ["protect", 'check.integration_id === 15368', "true"],
  ["protect", "rule.parameters?.do_not_enforce_on_create !== true", "true"],
  ["protect", 'check.context === "releasable" && check.integration_id === 15368', 'check.context === "releasable"'],
  ["protect", 'p.type === "tag" && p.name === "v*"', "true"],
  ["release-tag", "resolveTagCommit(repo, tag, api) !== sha", "false"],
  ["release-tag", "compareSemverTags(candidate, tag) > 0", "false"],
  ["release-tag", "compare?.ahead_by !== 0", "false"],
  ["release-tag", "check?.app?.id !== ACTIONS_APP_ID", "false"],
  ["release-tag", "releasableRunIds.has(String(run.id))", "true"],
  ["release-tag", "artifact?.expired !== false", "false"],
  ["release-tag", "attempt > run.run_attempt", "false"],
  ["e2e-report", "basename(spec.file)", "spec.file"],
  ["e2e-failure.sh", "if [[ ! -d app/test-results ]]; then", "if false; then"],
];
const guardSources = new Map();
for (const [file, from] of guardCases) {
  const filename = file.includes(".") ? file : file + ".mjs";
  let original = guardSources.get(filename);
  if (original === undefined) {
    original = readFileSync("ci/" + filename, "utf8");
    guardSources.set(filename, original);
  }
  if (!original.includes(from)) throw Error("Missing mutation " + from);
}

const yamlDir = dirname(fileURLToPath(import.meta.resolve("yaml/package.json")));
const guardWorkerCount = Math.min(defaultWorkers, guardCases.length);
const guardRoots = [];
const guardTests = [
  "tests/guard.test.mjs",
  "tests/e2e-report.test.mjs",
  "tests/release-tag.test.mjs",
];
try {
  for (let i = 0; i < guardWorkerCount; i++) {
    const root = mkdtempSync(join(tmpdir(), "taka-guards-"));
    const project = join(root, "infra");
    for (const path of ["ci", "tests", "node_modules", "../.github/workflows", "../app/scripts"])
      mkdirSync(join(project, path), { recursive: true });
    symlinkSync(yamlDir, join(project, "node_modules/yaml"), "dir");
    copyFileSync("../.github/workflows/ci.yml", join(root, ".github/workflows/ci.yml"));
    copyFileSync("../app/scripts/deployment-release.mjs", join(root, "app/scripts/deployment-release.mjs"));
    for (const path of [
      "ci/protect.mjs",
      "ci/notify.mjs",
      "ci/migrations.mjs",
      "ci/e2e-report.mjs",
      "ci/e2e-failure.sh",
      "ci/release-tag.mjs",
      "tests/guard.test.mjs",
      "tests/e2e-report.test.mjs",
      "tests/release-tag.test.mjs",
    ])
      copyFileSync(path, join(project, path));
    guardRoots.push({ root, project });
  }
  const baseline = await runNodeTest(guardRoots[0].project, guardTests);
  if (baseline.status !== 0)
    throw Error("Guard baseline failed\n" + baseline.stdout + baseline.stderr);

  let next = 0;
  const results = Array.from({ length: guardCases.length });
  await Promise.all(
    guardRoots.map(async ({ project }) => {
      while (true) {
        const index = next++;
        if (index >= guardCases.length) break;
        const [file, from, to] = guardCases[index];
        const filename = file.includes(".") ? file : file + ".mjs";
        const target = join(project, "ci", filename);
        const original = guardSources.get(filename);
        writeFileSync(target, original.replace(from, to));
        let result;
        try {
          result = await runNodeTest(project, guardTests);
        } finally {
          writeFileSync(target, original);
        }
        results[index] = { from, result };
      }
    }),
  );
  for (const { from, result } of results) {
    if (result.status !== 1 || !result.stdout.includes("AssertionError"))
      throw Error("Check mutant " + from);
    console.log("Detected", from);
  }
} finally {
  for (const { root } of guardRoots) rmSync(root, { recursive: true, force: true });
}
