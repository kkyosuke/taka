import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { summarize } from "../ci/e2e-report.mjs";

test("公開する失敗情報からURL、本文、タイトル、添付、エラー詳細を除く", () => {
  const detail = "synthetic-sensitive-content";
  const failure = { status: "unexpected", results: [
    { status: "timedOut", duration: 5000, error: { message: detail }, attachments: [detail] },
  ] };
  const data = summarize({
    errors: [{ message: detail }],
    suites: [{ suites: [{ specs: [{
      title: detail, file: detail + "/timeline.spec.ts", line: 9,
      tests: [failure, { status: "expected" }, { status: "skipped" }],
    }] }] }],
  });
  assert.deepEqual(data, {
    passed: 1, globalErrors: 1,
    failed: [{ file: "timeline.spec.ts", line: 9, status: "timeout", durationMs: 5000 }],
  });
});

test("失敗した分割のみ要約と暗号化済みファイルを3日間保存する", () => {
  const job = parse(readFileSync("../.github/workflows/ci.yml", "utf8")).jobs.e2e;
  const upload = job.steps.at(-1);
  assert.match(upload.uses, /^actions\/upload-artifact@[0-9a-f]{40}$/);
  assert.match(upload.with.name, /matrix.shard/);
  assert.equal(upload.with["retention-days"], 3);
  assert.equal(upload.with.path.trim(), "${{ runner.temp }}/taka-diagnostics/report.json\n${{ runner.temp }}/taka-diagnostics/details.tar.gz.age");
  assert.equal(upload.if, "failure() && steps.browser.outcome == 'failure'");
  assert.equal(job.steps.at(-2).if, upload.if);
  assert.equal(job.steps.at(-3).id, "browser");
});
