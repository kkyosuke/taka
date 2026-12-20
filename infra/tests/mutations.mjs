import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    ["rateLimitingLimit: 5", "rateLimitingLimit: 50"],
    ["{16,512}", "{15,512}"],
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
