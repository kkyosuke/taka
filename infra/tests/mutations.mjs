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
  const source = readFileSync("config.ts", "utf8");
  copyFileSync("tests/config.test.ts", join(dir, "tests/config.test.ts"));
  const run = () =>
    spawnSync(process.execPath, ["--test", "tests/config.test.ts"], {
      cwd: dir,
      encoding: "utf8",
    });
  writeFileSync(join(dir, "config.ts"), source);
  if (run().status !== 0) throw Error("Baseline failed");
  for (const [from, to] of [
    ['stack !== "prd"', "false"],
    ["auth === cron", "false"],
    ["{32,}", "{31,}"],
    ['"TAKA_CRON_SECRET", /^\\S{32,}', '"TAKA_CRON_SECRET", /^\\S{31,}'],
    ['"https://"', '"http://"'],
    ["{32}", "{31,32}"],
  ]) {
    const mutant = source.replace(from, to);
    if (mutant === source) throw Error("Missing mutation " + from);
    writeFileSync(join(dir, "config.ts"), mutant);
    const result = run();
    if (result.status !== 1 || !result.stdout.includes("AssertionError"))
      throw Error("Check mutant " + from);
    console.log("Detected", from);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
