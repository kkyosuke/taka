import assert from "node:assert/strict";
import { test } from "node:test";
import { findZoneId } from "../zone.ts";
const account = { id: "a".repeat(32) };
const zone = {
  account,
  id: "b".repeat(32),
  name: "example.co.jp",
  status: "active",
};
test("Pulumi でアカウントと完全一致名を指定し、委任された最も近いゾーンを選ぶ", async () => {
  const names: string[] = [];
  const child = { ...zone, name: "dev.example.co.jp", id: "c".repeat(32) };
  const id = await findZoneId(
    account.id,
    "taka.dev.example.co.jp",
    async (args) => {
      assert.deepEqual(args.account, account);
      assert.equal(args.match, "all");
      names.push(args.name!);
      return { results: [zone, child].filter((z) => z.name === args.name) };
    },
  );
  assert.equal(id, child.id);
  assert.deepEqual(names, ["taka.dev.example.co.jp", "dev.example.co.jp"]);
  assert.equal(
    await findZoneId(account.id, zone.name, async () => ({ results: [zone] })),
    zone.id,
  );
});
test("権限不足、該当なし、誤ったゾーン、曖昧な結果を拒否する", async () => {
  const lookup = (results: (typeof zone)[]) =>
    findZoneId(account.id, zone.name, async () => ({ results }));
  await assert.rejects(lookup([]), /Zone Read/);
  for (const results of [
    [zone, zone],
    [{ ...zone, account: { id: "wrong" } }],
    [{ ...zone, id: "b" }],
    [{ ...zone, name: "other.org" }],
    [{ ...zone, status: "pending" }],
  ])
    await assert.rejects(lookup(results), /one active/);
  await assert.rejects(
    findZoneId(account.id, zone.name, async () => {
      throw Error("403");
    }),
    /403/,
  );
});
