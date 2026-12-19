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

test("ローカル・不完全な配信情報はGitを使わず開発版に揃える", () => {
  for (const input of [
    {}, { GITHUB_RUN_NUMBER: "123" }, { ...env, GITHUB_ACTIONS: "false" },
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
