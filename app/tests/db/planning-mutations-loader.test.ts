import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isSafeRelativePath,
  loadMutationRegistry,
  parseMutationCliArgs,
  resolveMutationPath,
  validateSuiteModule,
} from "../planning-mutations-loader.mjs";

test("isSafeRelativePath は安全な相対パスのみを許可しパストラバーサルや絶対パスを拒否する", () => {
  assert.equal(isSafeRelativePath("src/server/tasks/service.ts"), true);
  assert.equal(isSafeRelativePath("public/live/board.css"), true);
  assert.equal(isSafeRelativePath("../docs/mockups/app.css"), true);
  assert.equal(isSafeRelativePath(""), false);
  assert.equal(isSafeRelativePath("/etc/passwd"), false);
  assert.equal(isSafeRelativePath("src\\server\\service.ts"), false);
  assert.equal(isSafeRelativePath("src/a\0b.ts"), false);
  assert.equal(isSafeRelativePath("."), false);
  assert.equal(isSafeRelativePath(".."), false);
  assert.equal(isSafeRelativePath("../../secret.txt"), false);
});

test("parseMutationCliArgs は CLI 引数と環境変数からスイート指定を解析・重複排除し、不正引数を拒否する", () => {
  assert.equal(parseMutationCliArgs([], {}), null);
  assert.deepEqual(parseMutationCliArgs(["--suite", "voice-consent,loading-ui"], {}), [
    "voice-consent",
    "loading-ui",
  ]);
  let parsedEquals: string[] | null = null;
  assert.doesNotThrow(() => {
    parsedEquals = parseMutationCliArgs(["-s", "plan", "--suite=plan,billing"], {
      TAKA_MUTATION_SUITES: "ignored",
    });
  });
  assert.deepEqual(parsedEquals, ["plan", "billing"]);
  assert.deepEqual(parseMutationCliArgs([], { TAKA_MUTATION_SUITES: " choice-icons , voice-consent " }), [
    "choice-icons",
    "voice-consent",
  ]);
  assert.throws(() => parseMutationCliArgs(["--suite"], {}), /Missing value/);
  assert.throws(() => parseMutationCliArgs(["--unknown"], {}), /Unknown argument/);
});

test("resolveMutationPath はスイート内 files キーまたは直接相対パスを解決し、未定義キーや危険パスを拒否する", () => {
  assert.equal(resolveMutationPath("voice", { voice: "public/live/voice.js" }), "public/live/voice.js");
  assert.equal(resolveMutationPath("public/live/voice.js", {}), "public/live/voice.js");
  assert.throws(() => resolveMutationPath("", {}), /non-empty string/);
  assert.throws(() => resolveMutationPath("missingKey", {}), /Unknown file key/);
  assert.throws(() => resolveMutationPath("bad", { bad: "../../etc/passwd" }), /Unsafe mutation file path/);
});

test("validateSuiteModule は正常なスイート定義を受理し、空ケース・無変化変異・不正名・テスト欠落を拒否する", () => {
  const valid = validateSuiteModule(
    "voice-consent",
    {
      files: { voice: "public/live/voice.js" },
      extraCopies: ["../docs/mockups/app.css"],
      cases: [["voice", "before", "after"]],
    },
    { baseDir: process.cwd(), requireTestFile: true },
  );
  assert.equal(valid.suite, "voice-consent");
  assert.equal(valid.cases.length, 1);
  assert.equal(valid.cases[0].filePath, "public/live/voice.js");

  assert.throws(
    () => validateSuiteModule("Bad_Name", { cases: [["a/b.js", "x", "y"]] }, { requireTestFile: false }),
    /Invalid mutation suite filename/,
  );
  assert.throws(
    () => validateSuiteModule("demo", { cases: [] }, { requireTestFile: false }),
    /at least one case/,
  );
  assert.throws(
    () => validateSuiteModule("demo", { cases: [["a/b.js", "same", "same"]] }, { requireTestFile: false }),
    /No-op mutation/,
  );
  assert.throws(
    () => validateSuiteModule("demo", { cases: [["a/b.js", "", "after"]] }, { requireTestFile: false }),
    /Empty mutation target/,
  );
  assert.throws(
    () => validateSuiteModule("demo", { extraCopies: ["../../bad"], cases: [["a/b.js", "x", "y"]] }, { requireTestFile: false }),
    /Unsafe extraCopies/,
  );
  assert.throws(
    () => validateSuiteModule("nonexistent-suite-xyz", { cases: [["a/b.js", "x", "y"]] }, { baseDir: process.cwd(), requireTestFile: true }),
    /Missing test file/,
  );
});

test("loadMutationRegistry は実リポジトリの分割スイートを自動読み込みし絞り込みを検証する", async () => {
  const full = await loadMutationRegistry({
    baseDir: process.cwd(),
    validateTargets: false,
  });
  assert.ok(full.allSuites.length >= 78, `expected >= 78 suites, got ${full.allSuites.length}`);
  assert.ok(full.cases.length >= 745, `expected >= 745 cases, got ${full.cases.length}`);
  assert.ok(full.allSuites.includes("planning-mutations-loader"));
  assert.ok(full.allSuites.includes("voice-consent"));
  assert.ok(full.copyPaths.includes("../docs/mockups/app.css"));

  const filtered = await loadMutationRegistry({
    baseDir: process.cwd(),
    suiteFilter: ["voice-consent", "plan-billing-ui"],
    validateTargets: true,
  });
  assert.deepEqual([...filtered.suites].sort(), ["plan-billing-ui", "voice-consent"]);
  assert.ok(filtered.cases.every((c) => c.suite === "voice-consent" || c.suite === "plan-billing-ui"));
});

test("loadMutationRegistry は重複スイート定義・未知スイート指定・置換対象欠落を起動前に確実に検出する", async () => {
  const root = mkdtempSync(join(tmpdir(), "taka-mut-loader-"));
  const setup = (name: string) => {
    const dir = join(root, name);
    mkdirSync(join(dir, "tests/mutations"), { recursive: true });
    mkdirSync(join(dir, "tests/db"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/sample.js"), "export const answer = 42;\n");
    writeFileSync(join(dir, "tests/db/alpha.test.ts"), "");
    return dir;
  };
  try {
    // Missing target error
    const missingDir = setup("missing");
    writeFileSync(
      join(missingDir, "tests/mutations/alpha.mjs"),
      'export default { files: { s: "src/sample.js" }, cases: [["s", "NOT_FOUND", "0"]] };\n',
    );
    await assert.rejects(
      () => loadMutationRegistry({ baseDir: missingDir }),
      /Missing target/,
    );

    // Valid suite + unknown filter error
    const validDir = setup("valid");
    writeFileSync(
      join(validDir, "tests/mutations/alpha.mjs"),
      'export default { suite: "alpha", files: { s: "src/sample.js" }, cases: [["s", "42", "0"]] };\n',
    );
    const loaded = await loadMutationRegistry({ baseDir: validDir, suiteFilter: ["alpha"] });
    assert.equal(loaded.cases.length, 1);
    await assert.rejects(
      () => loadMutationRegistry({ baseDir: validDir, suiteFilter: ["does-not-exist"] }),
      /Unknown mutation suite/,
    );

    // Duplicate suite error
    const dupDir = setup("dup");
    writeFileSync(
      join(dupDir, "tests/mutations/alpha.mjs"),
      'export default { suite: "alpha", files: { s: "src/sample.js" }, cases: [["s", "42", "0"]] };\n',
    );
    writeFileSync(
      join(dupDir, "tests/mutations/beta.mjs"),
      'export default { suite: "alpha", files: { s: "src/sample.js" }, cases: [["s", "42", "1"]] };\n',
    );
    await assert.rejects(
      () => loadMutationRegistry({ baseDir: dupDir }),
      /Duplicate mutation suite/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
