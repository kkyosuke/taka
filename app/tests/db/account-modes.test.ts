import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { loginAddress, loginId, emailAddress } from "../../src/lib/login-id.ts";

test("メール形式のパスワードIDは内部予約ドメインに隔離し、従来のIDと互換", () => {
  const email = "mcp-review@example.test";
  const encoded = loginAddress(email.toUpperCase())!;
  assert.equal(encoded, email + ".id.taka.invalid");
  assert.equal(loginId(encoded), email);
  assert.equal(loginAddress("Review-ID"), "review-id@id.taka.invalid");
  assert.equal(loginId("review-id@id.taka.invalid"), "review-id");
  assert.equal(emailAddress(" " + email.toUpperCase() + " "), email);
  for (const invalid of ["bad@host", "a..b@example.test", "bad@id.taka.invalid", encoded, "a".repeat(65) + "@example.test"]) {
    assert.equal(emailAddress(invalid), undefined);
    assert.equal(loginAddress(invalid), undefined);
  }
});

test("同一メールの認証方式が重複しないDB制約（大文字小文字を含む）", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE user(email TEXT UNIQUE); INSERT INTO user VALUES('old-id@id.taka.invalid')");
    db.exec(readFileSync(new URL("../../drizzle/0009_login_identity.sql", import.meta.url), "utf8"));
    const insert = db.prepare("INSERT INTO user(email) VALUES(?)");
    insert.run("review@example.test.id.taka.invalid");
    assert.throws(() => insert.run("REVIEW@EXAMPLE.TEST"), /UNIQUE/);
    insert.run("other@example.test");
    assert.throws(() => insert.run("other@example.test.id.taka.invalid"), /UNIQUE/);
    assert.throws(() => insert.run("OLD-ID@id.taka.invalid"), /UNIQUE/);
    insert.run("new@example.test");
  } finally {
    db.close();
  }
});
