import assert from "node:assert/strict";
import { test } from "node:test";
import { boardVersion } from "../../scripts/board-version.mjs";

test("同日の配信をビルド番号で区別し、ローカルではGitを要求しない", () => {
  const date = () => "2026-01-02";
  assert.equal(boardVersion("123", date), "2026.01.02（ビルド 123）");
  assert.equal(boardVersion("124", date), "2026.01.02（ビルド 124）");
  assert.equal(boardVersion(undefined, () => assert.fail()), "開発版");
});

test("版番号に不正なビルド情報を埋め込まない", () => {
  assert.throws(() => boardVersion("<b>", () => "2026-01-02"), /Invalid board version/);
  assert.throws(() => boardVersion("1", () => ""), /Invalid board version/);
});
