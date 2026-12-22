// Public artifacts use a small allowlist. Never copy errors, titles, stdout or requests.
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

export function summarize(report) {
  const failed = [];
  let passed = 0;
  function visit(suite) {
    for (const spec of suite.specs || []) {
      for (const test of spec.tests) {
        if (test.status === "expected") passed++;
        if (test.status !== "unexpected") continue;
        const file = basename(spec.file);
        const result = test.results.at(-1);
        failed.push({
          file: /^[a-z0-9_-]+\.spec\.ts$/i.test(file) ? file : "unknown",
          line: Number.isInteger(spec.line) ? spec.line : null,
          status: result?.status === "timedOut" ? "timeout" : "failed",
          durationMs: Number.isFinite(result?.duration) ? result.duration : null,
        });
      }
    }
    for (const child of suite.suites || []) visit(child);
  }
  visit(report);
  return { passed, failed, globalErrors: report.errors?.length || 0 };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let summary;
  try {
    summary = summarize(JSON.parse(readFileSync(process.argv[2], "utf8")));
  } catch {
    summary = { reportUnavailable: true };
  }
  writeFileSync(process.argv[3], JSON.stringify(summary, null, 2));
}
