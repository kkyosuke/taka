// Exercise service rules, UI contracts, and D1 guards independently, without modifying the working tree.
// Per-suite definitions live in tests/mutations/<suite>.mjs and are auto-discovered so parallel PRs
// never conflict on a single monolithic registry file.
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  loadMutationRegistry,
  parseMutationCliArgs,
} from "./planning-mutations-loader.mjs";

const suiteFilter = parseMutationCliArgs(process.argv.slice(2), process.env);
const { cases, copyPaths, originals, suites } = await loadMutationRegistry({
  baseDir: process.cwd(),
  suiteFilter,
});

const requestedWorkers = Number(process.env.TAKA_MUTATION_WORKERS);
const workerCount = Math.max(
  1,
  Math.min(
    cases.length,
    Number.isInteger(requestedWorkers) && requestedWorkers > 0
      ? requestedWorkers
      : Math.min(availableParallelism(), 8),
  ),
);

function run(dir, tests) {
  return new Promise((done) => {
    const args = tests.length === 1
      ? ["--test", "--test-isolation=none", "tests/db/" + tests[0] + ".test.ts"]
      : ["--test", ...tests.map((name) => "tests/db/" + name + ".test.ts")];
    const child = spawn(
      process.execPath,
      args,
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, tests.length > 1 || tests.includes("schema") ? 180000 : 60000);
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

function listMatchingFiles(dirPath, predicate) {
  return readdirSync(dirPath)
    .filter(predicate)
    .map((name) => `${dirPath}/${name}`);
}

function createWorkspace() {
  const temp = mkdtempSync(join(tmpdir(), "taka-planning-"));
  const dir = join(temp, "app");
  const copied = new Set();
  const copyIntoWorkspace = (relPath, options) => {
    const abs = resolve(relPath);
    if (copied.has(abs)) return;
    copied.add(abs);
    const dest = join(dir, relPath);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(relPath, dest, options);
  };

  for (const path of [
    "src",
    "drizzle",
    "scripts",
    "tests/db",
    "tests/mutations",
    "tests/planning-mutations-loader.mjs",
    "package.json",
    "assets.headers",
    "next.config.ts",
    "public/taka.webmanifest",
    "public/push-sw.js",
    "public/demo.webp",
    "public/onboarding-demo.webp",
    "public/recordings",
    ...listMatchingFiles(
      "public/live",
      (name) => /\.(?:js|css|svg)$/.test(name) && !name.endsWith(".bundle.js"),
    ),
  ]) {
    copyIntoWorkspace(path, { recursive: true });
  }

  for (const external of [
    "../docs/site/index.html",
    "../assets/brand/ogp.png",
    ...listMatchingFiles("../docs/mockups", (name) => /\.(?:js|css|html)$/.test(name)),
    ...listMatchingFiles("../docs/admin", (name) => /\.(?:js|css|html)$/.test(name)),
    ...listMatchingFiles("../assets/brand", (name) => name.endsWith(".svg")),
  ]) {
    copyIntoWorkspace(external);
  }

  // Ensure every target/extra file declared by any suite module is present in the workspace.
  const bulkDirs = ["src/", "drizzle/", "scripts/", "tests/db/", "tests/mutations/"];
  for (const relPath of copyPaths) {
    if (bulkDirs.some((prefix) => relPath.startsWith(prefix))) continue;
    copyIntoWorkspace(relPath);
  }

  symlinkSync(
    resolve("../node_modules"),
    join(dir, "node_modules"),
    "junction",
  );
  return { temp, dir };
}

const workspaces = [];
try {
  for (let i = 0; i < workerCount; i++) workspaces.push(createWorkspace());

  const baseline = await run(workspaces[0].dir, suites);
  if (baseline.status !== 0) throw Error(baseline.stdout + baseline.stderr);

  const suiteFrequency = new Map();
  for (const entry of cases) {
    suiteFrequency.set(entry.suite, (suiteFrequency.get(entry.suite) ?? 0) + 1);
  }
  const queue = cases
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) =>
      (suiteFrequency.get(b.entry.suite) ?? 0) - (suiteFrequency.get(a.entry.suite) ?? 0) ||
      a.index - b.index
    );

  let nextIndex = 0;
  const outcomes = Array.from({ length: cases.length });
  await Promise.all(
    workspaces.map(async ({ dir }) => {
      while (true) {
        const cursor = nextIndex++;
        if (cursor >= queue.length) break;
        const { entry, index } = queue[cursor];
        const path = join(dir, entry.filePath);
        const original = originals.get(entry.filePath);
        writeFileSync(path, original.replace(entry.before, entry.after));
        let result;
        try {
          result = await run(dir, [entry.suite]);
        } finally {
          writeFileSync(path, original);
        }
        outcomes[index] = {
          before: entry.before,
          detected: result.status === 1 && result.stdout.includes("ERR_ASSERTION"),
          stdout: result.stdout,
          stderr: result.stderr,
        };
      }
    }),
  );

  let detected = 0;
  for (const outcome of outcomes) {
    if (outcome.detected) {
      console.log("Detected", outcome.before);
      detected++;
    } else console.error("Review", outcome.before, outcome.stdout, outcome.stderr);
  }
  console.log(detected + "/" + cases.length);
  if (detected !== cases.length) process.exitCode = 1;
} finally {
  for (const { temp } of workspaces) rmSync(temp, { recursive: true, force: true });
}
