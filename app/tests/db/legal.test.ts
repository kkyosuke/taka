import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  accept,
  accepted,
  consentHistory,
  consentStatus,
  document,
  editions,
} from "../../src/server/legal.ts";
import { readPage } from "../../src/server/admin/read.ts";

function fixture(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,name TEXT,emailVerified INTEGER,createdAt TEXT);
    CREATE TABLE session(userId TEXT);
    INSERT INTO user VALUES('a','a@example.test','A',1,'2026-01-01'),('b','b@example.test','B',1,'2026-02-01');`);
  migrateDomain(sql);
  migrateDomain(sql);
  sql.exec(
    "INSERT INTO board(id,owner_id,created_at) VALUES('one','a',1),('two','b',1)",
  );
  const db = localDatabase(sql);
  const publish = (kind: string, version: number) =>
    sql
      .prepare(
        "INSERT INTO legal_document VALUES(?,?,'2026-12-20','重要な変更','新しい本文')",
      )
      .run(kind, version);
  const userList = () =>
    readPage(db, new URLSearchParams("section=users&q=a@example.test"));
  return { db, sql, publish, userList };
}
const first = {
  subject: "a",
  terms: 1,
  privacy: 1,
  confirmed: ["terms", "privacy"],
};

test("初回は両方の同意が必須。改ざん、他人、片方だけの同意を拒否する", async (t) => {
  const { db } = fixture(t);
  assert.equal(await accepted(db, { userId: "a" }), false);
  assert.equal(await accepted(db, { boardId: "one" }), false);
  await assert.rejects(accept(db, "b", first), { status: 403 });
  for (const confirmed of [
    null,
    false,
    "terms",
    [],
    ["privacy"],
    ["terms"],
    ["terms", "terms"],
    ["terms", "privacy", "fake"],
  ]) {
    await assert.rejects(accept(db, "a", { ...first, confirmed }), {
      status: 400,
    });
  }
  await assert.rejects(accept(db, "a", { ...first, acceptedAt: 1 }), {
    status: 400,
  });
  for (const version of [0, 2, "1", null]) {
    await assert.rejects(accept(db, "a", { ...first, terms: version }), {
      status: 409,
    });
  }
  assert.deepEqual(await consentHistory(db, "a"), []);
  await Promise.all([accept(db, "a", first), accept(db, "a", first)]);
  const history = await consentHistory(db, "a");
  assert.equal(history.length, 2);
  assert.ok(history[0].acceptedAt instanceof Date);
  await accept(db, "a", first);
  assert.deepEqual(await consentHistory(db, "a"), history);
  assert.equal(await accepted(db, { userId: "a" }), true);
  assert.equal(await accepted(db, { userId: "b" }), false);
  assert.equal(await accepted(db, { boardId: "one" }), true);
  assert.equal(await accepted(db, { boardId: "two" }), false);
  assert.equal(await accepted(db, { boardId: "missing" }), false);
});

test("独立した改定で停止し、最新版のみ再同意。旧版、日時、管理者向け履歴を維持", async (t) => {
  const { db, publish, userList } = fixture(t);
  const original = await document(db, "terms");
  assert.ok(original.body.includes("TAKA"));
  await accept(db, "a", first);
  const before = await consentHistory(db, "a");
  publish("privacy", 2);
  assert.equal((await document(db, "terms")).version, 1);
  assert.equal(await accepted(db, { userId: "a" }), false);
  assert.equal(await accepted(db, { boardId: "one" }), false);
  const check = await consentStatus(db, "a");
  assert.deepEqual(
    check.map((d) => [d.kind, d.version, !!d.acceptedAt]),
    [
      ["terms", 1, true],
      ["privacy", 2, false],
    ],
  );
  assert.match(JSON.stringify(await userList()), /"current":false/);
  await assert.rejects(accept(db, "a", first), { status: 409 });
  await accept(db, "a", { ...first, privacy: 2, confirmed: ["privacy"] });
  assert.equal(await accepted(db, { boardId: "one" }), true);
  publish("terms", 2);
  await assert.rejects(accept(db, "a", { ...first, privacy: 2 }), {
    status: 409,
  });
  assert.equal(await accepted(db, { userId: "a" }), false);
  await accept(db, "a", {
    ...first,
    terms: 2,
    privacy: 2,
    confirmed: ["terms"],
  });
  assert.equal(await accepted(db, { userId: "a" }), true);
  assert.deepEqual(await document(db, "terms", 1), original);
  assert.equal((await document(db, "terms")).version, 2);
  assert.deepEqual(
    (await editions(db, "terms")).map((x) => x.version),
    [2, 1],
  );
  const history = await consentHistory(db, "a");
  assert.deepEqual(
    history.filter((h) => h.version === 1),
    before,
  );
  const [person] = JSON.parse(JSON.stringify(await userList()));
  assert.equal(person.current, true);
  assert.equal(person.id, "a");
  assert.equal(person.history.length, 4);
});

test("公開済み本文と同意記録は変更・削除できず、改定と競合した保存は全件失敗する", async (t) => {
  const { db, sql, publish } = fixture(t);
  publish("privacy", 2);
  assert.equal((await document(db, "terms")).version, 1);
  assert.throws(
    () =>
      sql.exec(
        "INSERT INTO legal_acceptance VALUES('a','terms',1,123),('a','privacy',1,123)",
      ),
    /stale/,
  );
  assert.deepEqual(await consentHistory(db, "a"), []);
  assert.throws(() => publish("terms", 3), /version/);
  assert.throws(() => publish("terms", 1), /version/);
  assert.throws(() => publish("fake", 1));
  await accept(db, "a", { ...first, privacy: 2 });
  for (const q of [
    "UPDATE legal_document SET body='x'",
    "DELETE FROM legal_document",
    "UPDATE legal_acceptance SET accepted_at=123",
    "DELETE FROM legal_acceptance",
  ]) {
    assert.throws(() => sql.exec(q), /immutable/);
  }
  const before = await consentHistory(db, "a");
  sql.exec("INSERT OR REPLACE INTO legal_acceptance VALUES('a','terms',1,123)");
  assert.deepEqual(await consentHistory(db, "a"), before);
});
