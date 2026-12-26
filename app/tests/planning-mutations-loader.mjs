// Auto-discovers per-suite mutation definitions under app/tests/mutations/*.mjs
// so parallel PRs can add or update mutation cases without editing a single shared file.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SUITE_NAME_RE = /^[a-z0-9-]+$/;

export function isSafeRelativePath(path) {
  if (typeof path !== "string" || path.length === 0) return false;
  if (path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  const normalized = posix.normalize(path);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../..")) return false;
  return true;
}

export function parseMutationCliArgs(argv = [], env = {}) {
  const requested = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--suite" || arg === "-s") {
      const value = argv[++i];
      if (!value) throw new Error("Missing value after " + arg);
      requested.push(...value.split(","));
    } else if (arg.startsWith("--suite=")) {
      requested.push(...arg.slice("--suite=".length).split(","));
    } else {
      throw new Error("Unknown argument: " + arg);
    }
  }
  if (!requested.length && typeof env.TAKA_MUTATION_SUITES === "string" && env.TAKA_MUTATION_SUITES.trim()) {
    requested.push(...env.TAKA_MUTATION_SUITES.split(","));
  }
  const normalized = [...new Set(requested.map((s) => s.trim()).filter(Boolean))];
  return normalized.length ? normalized : null;
}

export function resolveMutationPath(fileRef, suiteFiles = {}) {
  if (typeof fileRef !== "string" || !fileRef) {
    throw new Error("Mutation file reference must be a non-empty string");
  }
  const resolved = Object.hasOwn(suiteFiles, fileRef) ? suiteFiles[fileRef] : fileRef;
  if (!Object.hasOwn(suiteFiles, fileRef) && !fileRef.includes("/")) {
    throw new Error("Unknown file key: " + fileRef);
  }
  if (!isSafeRelativePath(resolved)) {
    throw new Error("Unsafe mutation file path: " + resolved);
  }
  return resolved;
}

/**
 * @param {string} fileSuiteName
 * @param {any} mod
 * @param {{ baseDir?: string, requireTestFile?: boolean }} [options]
 */
export function validateSuiteModule(fileSuiteName, mod, { baseDir = "", requireTestFile = true } = {}) {
  if (!SUITE_NAME_RE.test(fileSuiteName)) {
    throw new Error("Invalid mutation suite filename: " + fileSuiteName);
  }
  if (!mod || typeof mod !== "object" || Array.isArray(mod)) {
    throw new Error(`Mutation suite "${fileSuiteName}" must export a default object`);
  }
  const suiteName = mod.suite ?? fileSuiteName;
  if (typeof suiteName !== "string" || !SUITE_NAME_RE.test(suiteName)) {
    throw new Error(`Invalid suite name in "${fileSuiteName}": ${suiteName}`);
  }
  const suiteFiles = mod.files ?? {};
  if (typeof suiteFiles !== "object" || suiteFiles === null || Array.isArray(suiteFiles)) {
    throw new Error(`Mutation suite "${fileSuiteName}" has invalid files map`);
  }
  for (const [key, relPath] of Object.entries(suiteFiles)) {
    if (!isSafeRelativePath(relPath)) {
      throw new Error(`Unsafe file path in "${fileSuiteName}" for key "${key}": ${relPath}`);
    }
  }
  const extraCopies = mod.extraCopies ?? [];
  if (!Array.isArray(extraCopies)) {
    throw new Error(`Mutation suite "${fileSuiteName}" has invalid extraCopies`);
  }
  for (const extra of extraCopies) {
    if (!isSafeRelativePath(extra)) {
      throw new Error(`Unsafe extraCopies path in "${fileSuiteName}": ${extra}`);
    }
  }
  if (!Array.isArray(mod.cases) || mod.cases.length === 0) {
    throw new Error(`Mutation suite "${fileSuiteName}" must define at least one case`);
  }

  const normalizedCases = mod.cases.map((entry, index) => {
    if (!Array.isArray(entry) || entry.length < 3 || entry.length > 4) {
      throw new Error(`Invalid case tuple at ${fileSuiteName}[${index}]`);
    }
    const [fileRef, before, after, caseSuiteOverride] = entry;
    const caseSuite = caseSuiteOverride ?? suiteName;
    if (typeof caseSuite !== "string" || !SUITE_NAME_RE.test(caseSuite)) {
      throw new Error(`Invalid target suite at ${fileSuiteName}[${index}]: ${caseSuite}`);
    }
    if (typeof before !== "string" || before.length === 0) {
      throw new Error(`Empty mutation target at ${fileSuiteName}[${index}]`);
    }
    if (typeof after !== "string") {
      throw new Error(`Invalid mutation replacement at ${fileSuiteName}[${index}]`);
    }
    if (before === after) {
      throw new Error(`No-op mutation (before === after) at ${fileSuiteName}[${index}]`);
    }
    const filePath = resolveMutationPath(fileRef, suiteFiles);
    if (requireTestFile && baseDir) {
      const testPath = join(baseDir, "tests/db", caseSuite + ".test.ts");
      if (!existsSync(testPath)) {
        throw new Error(`Missing test file for mutation suite "${caseSuite}": ${testPath}`);
      }
    }
    return {
      sourceModule: fileSuiteName,
      suite: caseSuite,
      fileKey: fileRef,
      filePath,
      before,
      after,
    };
  });

  return {
    suite: suiteName,
    files: suiteFiles,
    extraCopies,
    cases: normalizedCases,
  };
}

/**
 * @param {{ baseDir?: string, mutationsDir?: string, suiteFilter?: string[] | null, requireTestFile?: boolean, validateTargets?: boolean }} [options]
 */
export async function loadMutationRegistry({
  baseDir = process.cwd(),
  mutationsDir = join(baseDir, "tests/mutations"),
  suiteFilter = null,
  requireTestFile = true,
  validateTargets = true,
} = {}) {
  const entries = readdirSync(mutationsDir)
    .filter((name) => name.endsWith(".mjs") && !name.startsWith("."))
    .sort();
  if (!entries.length) {
    throw new Error("No mutation suite files found in " + mutationsDir);
  }

  const allCases = [];
  const allCopyPaths = new Set();
  const seenSuites = new Set();

  for (const filename of entries) {
    const fileSuiteName = basename(filename, ".mjs");
    const moduleUrl = pathToFileURL(resolve(mutationsDir, filename)).href;
    const imported = await import(moduleUrl);
    const validated = validateSuiteModule(fileSuiteName, imported.default, {
      baseDir,
      requireTestFile,
    });
    if (seenSuites.has(validated.suite)) {
      throw new Error(`Duplicate mutation suite definition: "${validated.suite}"`);
    }
    seenSuites.add(validated.suite);
    for (const relPath of Object.values(validated.files)) allCopyPaths.add(relPath);
    for (const extra of validated.extraCopies) allCopyPaths.add(extra);
    for (const item of validated.cases) {
      allCopyPaths.add(item.filePath);
      allCases.push(item);
    }
  }

  const allSuites = [...new Set(allCases.map((item) => item.suite))].sort();
  let selectedCases = allCases;
  if (suiteFilter && suiteFilter.length > 0) {
    const available = new Set(allSuites);
    const unknown = suiteFilter.filter((name) => !available.has(name));
    if (unknown.length) {
      throw new Error("Unknown mutation suite(s): " + unknown.join(", "));
    }
    const wanted = new Set(suiteFilter);
    selectedCases = allCases.filter((item) => wanted.has(item.suite));
  }

  const originals = new Map();
  if (validateTargets) {
    for (const item of selectedCases) {
      let source = originals.get(item.filePath);
      if (source === undefined) {
        source = readFileSync(resolve(baseDir, item.filePath), "utf8");
        originals.set(item.filePath, source);
      }
      if (!source.includes(item.before)) {
        throw new Error(`Missing target in ${item.filePath} (${item.suite}): ${item.before}`);
      }
    }
  }

  return {
    cases: selectedCases,
    copyPaths: [...allCopyPaths].sort(),
    originals,
    suites: [...new Set(selectedCases.map((item) => item.suite))],
    allSuites,
  };
}
