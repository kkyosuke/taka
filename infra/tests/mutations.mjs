import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  copyFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
const dir = mkdtempSync(join(tmpdir(), "taka-mutants-"));
try {
  mkdirSync(join(dir, "tests"));
  function check(module, mutations) {
    const source = readFileSync(module + ".ts", "utf8");
    const target = join(dir, module + ".ts");
    const tests = "tests/" + module + ".test.ts";
    copyFileSync(tests, join(dir, tests));
    const run = () =>
      spawnSync(process.execPath, ["--test", tests], {
        cwd: dir,
        encoding: "utf8",
      });
    writeFileSync(target, source);
    if (run().status !== 0) throw Error("Baseline failed");
    for (const [from, to] of mutations) {
      const mutant = source.replace(from, to);
      if (mutant === source) throw Error("Missing mutation " + from);
      writeFileSync(target, mutant);
      const result = run();
      if (result.status !== 1 || !result.stdout.includes("AssertionError"))
        throw Error("Check mutant " + from);
      console.log("Detected", from);
    }
  }
  check("ci-scope", [
    ['event !== "pull_request"', 'event === "pull_request"'],
    ['.trim() !== base', '.trim() === base'],
    ['"--no-renames"', '"--find-renames"'],
    ['!paths.length', 'false'],
    ['changes.every', 'changes.some'],
    ['return "no-browser"', 'return "docs"'],
  ]);
  check("config", [
    ['"taka-intake-" + stack', '"taka-intake-dev"'],
    ['const geminiApiKey = env.GEMINI_API_KEY', 'const geminiApiKey = stack === "dev" && env.GEMINI_API_KEY'],
    ['rateLimitingLimit: stack === "prd" ? 120 : 30', 'rateLimitingLimit: stack === "prd" ? 1200 : 30'],
    ['rateLimitingLimit: stack === "prd" ? 120 : 30', 'rateLimitingLimit: stack === "prd" ? 120 : 300'],
    ["[A-Za-z0-9._~-]{16,512}", "[A-Za-z0-9._~-]{15,512}"],
    ['"TAKA_GITHUB_CLIENT_SECRET", /^\\S{16,512}', '"TAKA_GITHUB_CLIENT_SECRET", /^\\S{15,512}'],
    ["authentication: true", "authentication: false"],
    ["byokOnly: true", "byokOnly: false"],
    ["collectLogs: false", "collectLogs: true"],
    ["cacheTtl: 0", "cacheTtl: 60"],
    ["retryMaxAttempts: 1", "retryMaxAttempts: 2"],
    ['"taka-attachments-" + stack', '"taka-attachments-prd"'],
    ['env.R2_STATE_BUCKET &&', 'false &&'],
    ['signupPolicy:\n      stack === "dev"', 'signupPolicy:\n      stack === "prd"'],
    ['stack !== "prd"', "false"],
    ["auth === cron", "false"],
    ["{32,}", "{31,}"],
    ['"TAKA_CRON_SECRET", /^\\S{32,}', '"TAKA_CRON_SECRET", /^\\S{31,}'],
    ['origin: "https://"', 'origin: "http://"'],
    ["{32}", "{31,32}"],
    ['? "-dev"', '? ""'],
    ['"taka-" + stack', '"taka-prd"'],
    ['"noreply@"', '"someone@"'],
    ["/^(?:sk|rk)_live_[A-Za-z0-9]{16,512}$/", "/^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,512}$/"],
    ["/^(?:sk|rk)_test_[A-Za-z0-9]{16,512}$/", "/^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,512}$/"],
    ["/^(?:sk|rk)_live_[A-Za-z0-9]{16,512}$/", "/^(?:sk|rk)_live_[A-Za-z0-9]{15,512}$/"],
  ]);
  check("zone", [
    ["zone.account?.id !== accountId", "false"],
    ['zone.status !== "active"', "false"],
    ["results.length !== 1", "false"],
    ["zone.name !== name", "false"],
    ["{32}", "{1,32}"],
  ]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// Isolate the new CI guards and leave the actual workflow untouched.
const root = mkdtempSync(join(tmpdir(), "taka-guards-"));
try {
  const project = join(root, "infra");
  for (const path of ["ci", "tests", "node_modules", "../.github/workflows"])
    mkdirSync(join(project, path), { recursive: true });
  symlinkSync(dirname(fileURLToPath(import.meta.resolve("yaml/package.json"))), join(project, "node_modules/yaml"), "dir");
  copyFileSync("../.github/workflows/ci.yml", join(root, ".github/workflows/ci.yml"));
  for (const path of ["ci/protect.mjs", "ci/notify.mjs", "ci/migrations.mjs", "ci/e2e-report.mjs",
    "tests/guard.test.mjs", "tests/e2e-report.test.mjs"]) copyFileSync(path, join(project, path));
  const run = () => spawnSync(process.execPath, ["--test", "tests/guard.test.mjs", "tests/e2e-report.test.mjs"],
    { cwd: project, encoding: "utf8" });
  if (run().status !== 0) throw Error("Guard baseline failed");
  for (const [file, from, to] of [
    ["migrations", "previous.some", "previous.every"],
    ["migrations", "field.notnull &&", "false &&"],
    ["migrations", "&& !insertLegal.test(sql)", ""],
    ["migrations", "(?:`?legal_document`?|\"legal_document\")", "\\w+"],
    ["notify", 'redirect: "error"', 'redirect: "follow"'],
    ["protect", 'check.integration_id === 15368', "true"],
    ["e2e-report", "basename(spec.file)", "spec.file"],
  ]) {
    const target = join(project, "ci", file + ".mjs");
    const original = readFileSync(target, "utf8");
    if (!original.includes(from)) throw Error("Missing mutation " + from);
    writeFileSync(target, original.replace(from, to));
    const result = run();
    writeFileSync(target, original);
    if (result.status !== 1 || !result.stdout.includes("AssertionError")) throw Error("Check mutant " + from);
    console.log("Detected", from);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
