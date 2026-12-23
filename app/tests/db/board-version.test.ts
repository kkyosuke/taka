import assert from "node:assert/strict";
import { test } from "node:test";
import { boardRelease } from "../../scripts/board-version.mjs";

const env = { GITHUB_ACTIONS: "true", GITHUB_RUN_NUMBER: "123", GITHUB_SHA: "b".repeat(40) };

test("同日の配信を識別する番号はメニューと公開する版で一致する", () => {
  for (const sequence of [123, 124]) {
    const result = boardRelease({ ...env, GITHUB_RUN_NUMBER: String(sequence) }, () => "2026-01-02");
    assert.deepEqual(result.release, { sequence, revision: "b".repeat(16) });
    assert.equal(result.version, `2026.01.02（ビルド ${sequence}）`);
  }
});

test("SemVer タグがある配信はコミット日ではなくタグ版を表示し、不正な値は無視する", () => {
  const fromVar = boardRelease(
    { ...env, TAKA_RELEASE_VERSION: "v1.2.3" },
    () => assert.fail("unexpected git call"),
  );
  assert.deepEqual(fromVar, { release: { sequence: 123, revision: "b".repeat(16) }, version: "v1.2.3" });
  const fromTag = boardRelease(
    { ...env, GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v0.1.0" },
    () => assert.fail("unexpected git call"),
  );
  assert.deepEqual(fromTag, { release: { sequence: 123, revision: "b".repeat(16) }, version: "v0.1.0" });
  for (const invalid of ["1.2.3", "v01.0.0", "v1.2.3-beta", "<script>"]) {
    const fallback = boardRelease({ ...env, TAKA_RELEASE_VERSION: invalid }, () => "2026-01-02");
    assert.equal(fallback.version, "2026.01.02（ビルド 123）");
  }
});

test("ローカル・不完全な配信情報はGitを使わず開発版に揃える", () => {
  for (const input of [
    {}, { GITHUB_RUN_NUMBER: "123" }, { ...env, GITHUB_ACTIONS: "false" },
    { TAKA_RELEASE_VERSION: "v1.2.3" },
    { ...env, GITHUB_SHA: "" }, { ...env, GITHUB_SHA: "<script>" },
    ...["", "0", "01", "9007199254740992", "<b>"].map(GITHUB_RUN_NUMBER => ({ ...env, GITHUB_RUN_NUMBER })),
  ]) {
    assert.deepEqual(boardRelease(input, () => assert.fail("unexpected git call")), {
      release: null, version: "開発版",
    });
  }
});

test("正規の配信では不正なコミット日を表示しない", () => {
  assert.throws(() => boardRelease(env, () => ""), /Invalid board version/);
});
