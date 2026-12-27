import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ACTIONS_APP_ID,
  checkLatestReleaseTag,
  findNewerSemverTag,
  formatReleaseTagSummary,
  verifyReleaseTag,
} from "../ci/release-tag.mjs";

const sha = "a".repeat(40);
const otherSha = "b".repeat(40);
const tagSha = "c".repeat(40);
const baseEnv = {
  GITHUB_REPOSITORY: "example/taka",
  GITHUB_SHA: sha,
  GITHUB_REF_TYPE: "tag",
  GITHUB_REF_NAME: "v0.2.0",
};

function makeFixture(overrides = {}) {
  const routes = {
    "/repos/example/taka/git/ref/tags/v0.2.0": {
      ref: "refs/tags/v0.2.0",
      object: { type: "commit", sha },
    },
    "/repos/example/taka/git/matching-refs/tags/v": [
      { ref: "refs/tags/v0.1.0" },
      { ref: "refs/tags/v0.2.0" },
      { ref: "refs/tags/vnext" },
    ],
    [`/repos/example/taka/compare/main...${sha}`]: {
      status: "identical",
      ahead_by: 0,
    },
    [`/repos/example/taka/commits/${sha}/check-runs?check_name=releasable&per_page=100`]: {
      check_runs: [
        {
          name: "releasable",
          app: { id: ACTIONS_APP_ID },
          status: "completed",
          conclusion: "success",
          details_url: "https://github.com/example/taka/actions/runs/5001/job/9001",
        },
      ],
    },
    [`/repos/example/taka/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&branch=main&status=success&per_page=100`]: {
      workflow_runs: [
        {
          id: 5001,
          run_number: 42,
          run_attempt: 2,
          head_sha: sha,
          event: "push",
          head_branch: "main",
          status: "completed",
          conclusion: "success",
        },
      ],
    },
    "/repos/example/taka/actions/runs/5001/artifacts?per_page=100": {
      artifacts: [
        { id: 7001, name: `release-${sha}-1`, expired: false },
      ],
    },
    ...overrides,
  };
  return (path) => {
    if (!(path in routes)) throw new Error("Unexpected API call: " + path);
    return routes[path];
  };
}

test("findNewerSemverTag は非 SemVer を無視し最大のより新しい版を返す", () => {
  assert.equal(findNewerSemverTag("v1.2.0", [{ ref: "refs/tags/v1.2.0" }, { ref: "refs/tags/vnext" }]), null);
  assert.equal(
    findNewerSemverTag("v1.2.0", [
      { ref: "refs/tags/v1.3.0" },
      { ref: "refs/tags/v1.10.0" },
      { ref: "refs/tags/v1.2.9" },
    ]),
    "v1.10.0",
  );
  assert.throws(() => findNewerSemverTag("v1.0.0", null), /Cannot read existing/);
});

test("main の releasable 完了済みコミットと紐づく成果物を軽量・注釈タグの両方で照合する", () => {
  assert.deepEqual(verifyReleaseTag(baseEnv, makeFixture()), {
    artifact: "7001",
    runId: "5001",
    runNumber: "42",
    version: "v0.2.0",
  });
  const annotated = verifyReleaseTag(
    baseEnv,
    makeFixture({
      "/repos/example/taka/git/ref/tags/v0.2.0": {
        ref: "refs/tags/v0.2.0",
        object: { type: "tag", sha: tagSha },
      },
      [`/repos/example/taka/git/tags/${tagSha}`]: {
        object: { type: "commit", sha },
      },
      [`/repos/example/taka/compare/main...${sha}`]: {
        status: "behind",
        ahead_by: 0,
      },
      "/repos/example/taka/actions/runs/5001/artifacts?per_page=100": {
        artifacts: [
          { id: 7001, name: `release-${sha}-1`, expired: false },
          { id: 7002, name: `release-${sha}-2`, expired: false },
          { id: 7003, name: `release-${sha}-3`, expired: false },
        ],
      },
    }),
  );
  assert.deepEqual(annotated, {
    artifact: "7002",
    runId: "5001",
    runNumber: "42",
    version: "v0.2.0",
  });
});

test("不正タグ・別コミット・未マージ・古い版・releasable 未完了・期限切れ成果物を拒否する", () => {
  for (const bad of [
    { ...baseEnv, GITHUB_REPOSITORY: "bad repo" },
    { ...baseEnv, GITHUB_SHA: "0".repeat(40) },
    { ...baseEnv, GITHUB_REF_TYPE: "branch" },
    { ...baseEnv, GITHUB_REF_NAME: "v1.2" },
    { ...baseEnv, GITHUB_REF_NAME: "v01.0.0" },
    { ...baseEnv, GITHUB_REF_NAME: "v1.0.0-rc.1" },
  ]) {
    assert.throws(() => verifyReleaseTag(bad, makeFixture()));
  }

  assert.throws(
    () =>
      verifyReleaseTag(
        baseEnv,
        makeFixture({
          "/repos/example/taka/git/ref/tags/v0.2.0": {
            ref: "refs/tags/v0.2.0",
            object: { type: "commit", sha: otherSha },
          },
        }),
      ),
    /does not match/,
  );

  assert.throws(
    () =>
      verifyReleaseTag(
        baseEnv,
        makeFixture({
          "/repos/example/taka/git/matching-refs/tags/v": [
            { ref: "refs/tags/v0.2.0" },
            { ref: "refs/tags/v0.2.1" },
          ],
        }),
      ),
    /older than existing release v0\.2\.1/,
  );

  for (const compare of [
    { status: "ahead", ahead_by: 1 },
    { status: "diverged", ahead_by: 2 },
    { status: "behind", ahead_by: 1 },
  ]) {
    assert.throws(
      () => verifyReleaseTag(baseEnv, makeFixture({ [`/repos/example/taka/compare/main...${sha}`]: compare })),
      /not on main/,
    );
  }

  for (const check of [
    { name: "releasable", app: { id: 1 }, status: "completed", conclusion: "success", details_url: "https://github.com/example/taka/actions/runs/5001/job/1" },
    { name: "releasable", app: { id: ACTIONS_APP_ID }, status: "in_progress", conclusion: null, details_url: "https://github.com/example/taka/actions/runs/5001/job/1" },
    { name: "releasable", app: { id: ACTIONS_APP_ID }, status: "completed", conclusion: "failure", details_url: "https://github.com/example/taka/actions/runs/5001/job/1" },
    { name: "releasable", app: { id: ACTIONS_APP_ID }, status: "completed", conclusion: "success", details_url: "https://github.com/other/repo/actions/runs/5001/job/1" },
  ]) {
    assert.throws(
      () =>
        verifyReleaseTag(
          baseEnv,
          makeFixture({
            [`/repos/example/taka/commits/${sha}/check-runs?check_name=releasable&per_page=100`]: {
              check_runs: [check],
            },
          }),
        ),
      /releasable/,
    );
  }

  assert.throws(
    () =>
      verifyReleaseTag(
        baseEnv,
        makeFixture({
          [`/repos/example/taka/commits/${sha}/check-runs?check_name=releasable&per_page=100`]: {
            check_runs: [
              {
                name: "releasable",
                app: { id: ACTIONS_APP_ID },
                status: "completed",
                conclusion: "success",
                details_url: "https://github.com/example/taka/actions/runs/9999/job/1",
              },
            ],
          },
        }),
      ),
    /No passing main push/,
  );

  for (const artifacts of [
    [{ id: 7001, name: `release-${sha}-1`, expired: true }],
    [{ id: 7001, name: `release-${otherSha}-1`, expired: false }],
    [{ id: 7001, name: `release-${sha}-3`, expired: false }],
    [],
  ]) {
    assert.throws(
      () =>
        verifyReleaseTag(
          baseEnv,
          makeFixture({
            "/repos/example/taka/actions/runs/5001/artifacts?per_page=100": { artifacts },
          }),
        ),
      /missing or expired/,
    );
  }
});

test("--check-latest は最新タグだけ許可し、より新しいタグがあれば通知してスキップする", (t) => {
  assert.deepEqual(
    checkLatestReleaseTag(baseEnv, makeFixture()),
    { current: true, latest: "v0.2.0", version: "v0.2.0" },
  );
  assert.deepEqual(
    checkLatestReleaseTag(
      baseEnv,
      makeFixture({
        "/repos/example/taka/git/matching-refs/tags/v": [
          { ref: "refs/tags/v0.2.0" },
          { ref: "refs/tags/v0.3.0" },
        ],
      }),
    ),
    { current: false, latest: "v0.3.0", version: "v0.2.0" },
  );

  const dir = mkdtempSync(join(tmpdir(), "taka-release-tag-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "app/scripts"), { recursive: true });
  mkdirSync(join(dir, "infra/ci"), { recursive: true });
  cpSync("../app/scripts/deployment-release.mjs", join(dir, "app/scripts/deployment-release.mjs"));
  cpSync("ci/release-tag.mjs", join(dir, "infra/ci/release-tag.mjs"));
  const out = join(dir, "output");
  const summary = join(dir, "summary");
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/bash
set -eu
if [[ "$FAIL_API" == 1 ]]; then echo private-api-detail >&2; exit 4; fi
path="\${!#}"
if [[ "$path" == */git/ref/tags/v0.2.0 ]]; then
  printf '{"ref":"refs/tags/v0.2.0","object":{"type":"commit","sha":"%s"}}\n' "$GITHUB_SHA"
elif [[ "$path" == */git/matching-refs/tags/v ]]; then
  printf '[[{"ref":"refs/tags/v0.2.0"},{"ref":"refs/tags/%s"}]]\n' "$LATEST_TAG"
else
  exit 2
fi
`,
    { mode: 0o700 },
  );
  const runCli = (latestTag, failApi = false) => {
    writeFileSync(out, "");
    writeFileSync(summary, "");
    const proc = spawnSync(process.execPath, ["infra/ci/release-tag.mjs", "--check-latest"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: dir + ":" + process.env.PATH,
        GITHUB_OUTPUT: out,
        GITHUB_STEP_SUMMARY: summary,
        ...baseEnv,
        LATEST_TAG: latestTag,
        FAIL_API: failApi ? "1" : "0",
      },
    });
    return {
      proc,
      out: readFileSync(out, "utf8"),
      summary: readFileSync(summary, "utf8"),
    };
  };

  const ok = runCli("v0.2.0");
  assert.equal(ok.proc.status, 0, ok.proc.stderr);
  assert.equal(ok.out, "current=true\n");
  assert.equal(ok.summary, "");

  const superseded = runCli("v0.3.0");
  assert.equal(superseded.proc.status, 0, superseded.proc.stderr);
  assert.equal(superseded.out, "current=false\n");
  assert.match(superseded.proc.stdout, /::notice title=Deployment superseded::/);
  assert.match(superseded.summary, /v0\.3\.0/);

  const failed = runCli("v0.2.0", true);
  assert.equal(failed.proc.status, 1);
  assert.match(failed.proc.stderr, /::error title=Release tag::Cannot read GitHub release metadata/);
  assert.doesNotMatch(failed.proc.stderr, /private-api-detail/);
});

test("formatReleaseTagSummary は本番リリース照合の Summary を整形する", () => {
  const verified = { artifact: "7001", runId: "5001", runNumber: "42", version: "v0.2.0" };
  const valid = formatReleaseTagSummary(verified, sha);
  assert.match(valid, /^## 🏷️ 本番リリース照合　`v0\.2\.0`/);
  assert.match(valid, /\| バージョン \| `v0\.2\.0` \|/);
  assert.match(valid, /\| 対象コミット \| `aaaaaaa`（`main` \/ `releasable` 確認済み） \|/);
  assert.match(valid, /\| 参照ビルド \| `#42`（検証済み成果物を復元） \|/);

  const fallback = formatReleaseTagSummary(verified, "invalid");
  assert.match(fallback, /\| 対象コミット \| —（`main` \/ `releasable` 確認済み） \|/);
});
