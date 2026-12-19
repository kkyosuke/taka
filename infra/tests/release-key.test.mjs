import test from "node:test";
import assert from "node:assert/strict";
import { setupReleaseKey } from "../ci/setup-release-key.mjs";

test("配布用の鍵は未登録時だけ標準入力で渡し、確認できない時には書き込まない", () => {
  let writes = 0;
  const gh = (args, input) => {
    if (args[0] === "api") {
      assert.deepEqual(args, ["api", "--paginate", "repos/kkyosuke/taka/actions/secrets", "--jq", ".secrets[].name"]);
      return writes ? "OTHER\nTAKA_RELEASE_KEY\n" : "OTHER\n";
    }
    assert.deepEqual(args, ["secret", "set", "TAKA_RELEASE_KEY", "--repo", "kkyosuke/taka"]);
    assert.match(input, /^[0-9a-f]{64}$/);
    writes++;
  };
  assert.equal(setupReleaseKey(gh), "TAKA_RELEASE_KEY registered");
  assert.equal(setupReleaseKey(gh), "Already registered. No changes made.");
  assert.equal(writes, 1);
  assert.throws(() => setupReleaseKey(() => { throw Error("Denied"); }), /Denied/);
  assert.throws(() => setupReleaseKey(() => ""), /Could not confirm/);
});
