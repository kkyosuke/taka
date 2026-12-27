import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, copyFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  assert.equal(job.steps.at(-4).id, "browser");
  assert.equal(job.steps.at(-3).with.path, "${{ runner.temp }}/impact-${{ matrix.shard }}.json");
});

test("e2e-failure.sh は app/test-results 不在でも有効な公開鍵指定時に 0 終了して要約を残し、不正鍵は拒否する", (t) => {
  const work = mkdtempSync(join(tmpdir(), "taka-e2e-failure-"));
  const runnerTemp = join(work, "runner-temp");
  t.after(() => rmSync(work, { recursive: true, force: true }));
  mkdirSync(join(work, "infra/ci"), { recursive: true });
  mkdirSync(runnerTemp, { recursive: true });
  copyFileSync("ci/e2e-failure.sh", join(work, "infra/ci/e2e-failure.sh"));
  copyFileSync("ci/e2e-report.mjs", join(work, "infra/ci/e2e-report.mjs"));
  writeFileSync(join(work, "infra/ci/install-age.sh"), "#!/usr/bin/env bash\nexit 0\n");

  // 有効な age 公開鍵が設定されていても app/test-results が無いなら失敗せず report.json を出力する
  const okRun = spawnSync("bash", ["infra/ci/e2e-failure.sh"], {
    cwd: work,
    env: {
      ...process.env,
      RUNNER_TEMP: runnerTemp,
      TAKA_E2E_RECIPIENT: "age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq",
    },
    encoding: "utf8",
  });
  assert.equal(okRun.status, 0, okRun.stderr);
  const report = JSON.parse(readFileSync(join(runnerTemp, "taka-diagnostics/report.json"), "utf8"));
  assert.deepEqual(report, { reportUnavailable: true });

  // 不正な公開鍵は app/test-results が無くても失敗させる
  const badRun = spawnSync("bash", ["infra/ci/e2e-failure.sh"], {
    cwd: work,
    env: {
      ...process.env,
      RUNNER_TEMP: runnerTemp,
      TAKA_E2E_RECIPIENT: "invalid-recipient",
    },
    encoding: "utf8",
  });
  assert.equal(badRun.status, 1);
});
