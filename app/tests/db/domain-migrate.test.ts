import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";

const authSchema =
  "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT);";

function createMemoryAuthDb(t: TestContext, users: [string, string][]) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(authSchema);
  const insert = db.prepare("INSERT INTO user(id, email) VALUES (?, ?)");
  for (const [id, email] of users) insert.run(id, email);
  return db;
}

function schemaSummary(db: DatabaseSync) {
  return {
    objects: db
      .prepare(
        "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
      )
      .all(),
    migrations: db
      .prepare("SELECT name FROM taka_migration ORDER BY name")
      .all(),
  };
}

test("インメモリDBのスナップショットキャッシュは未キャッシュ実行と同一のスキーマを作り、DB間を完全に分離する", (t) => {
  const uncached = createMemoryAuthDb(t, [["u1", "u1@example.test"]]);
  const prev = process.env.TAKA_NO_MIGRATION_CACHE;
  process.env.TAKA_NO_MIGRATION_CACHE = "1";
  try {
    migrateDomain(uncached);
  } finally {
    if (prev === undefined) delete process.env.TAKA_NO_MIGRATION_CACHE;
    else process.env.TAKA_NO_MIGRATION_CACHE = prev;
  }

  const first = createMemoryAuthDb(t, [["u1", "u1@example.test"]]);
  migrateDomain(first);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec("INSERT INTO board(id, owner_id, created_at) VALUES ('b1', 'u1', 100)");

  const second = createMemoryAuthDb(t, [["u1", "u1@example.test"]]);
  second.exec("PRAGMA foreign_keys = ON");
  migrateDomain(second);

  assert.deepEqual(schemaSummary(first), schemaSummary(uncached));
  assert.deepEqual(schemaSummary(second), schemaSummary(uncached));
  assert.equal(second.prepare("SELECT COUNT(*) AS n FROM board").get()?.n, 0);
  assert.equal(second.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
  assert.throws(
    () =>
      second.exec(
        "INSERT INTO board(id, owner_id, created_at) VALUES ('bad', 'missing-user', 1)",
      ),
    /FOREIGN KEY constraint failed/,
  );

  // Re-running migrateDomain on an already-migrated DB keeps existing rows intact.
  migrateDomain(first);
  assert.equal(first.prepare("SELECT COUNT(*) AS n FROM board").get()?.n, 1);
});

test("事前データの異なるインメモリDBは別々のスナップショットとして扱い混線しない", (t) => {
  const alpha = createMemoryAuthDb(t, [["alpha", "alpha@example.test"]]);
  migrateDomain(alpha);

  const beta = createMemoryAuthDb(t, [["beta", "beta@example.test"]]);
  migrateDomain(beta);

  assert.deepEqual(
    alpha.prepare("SELECT id, email FROM user ORDER BY id").all().map((row) => ({ ...row })),
    [{ id: "alpha", email: "alpha@example.test" }],
  );
  assert.deepEqual(
    beta.prepare("SELECT id, email FROM user ORDER BY id").all().map((row) => ({ ...row })),
    [{ id: "beta", email: "beta@example.test" }],
  );
});

test("ファイルDBはインメモリキャッシュを使わずディスクへ永続化する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "taka-domain-migrate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const warm = createMemoryAuthDb(t, [["disk", "disk@example.test"]]);
  migrateDomain(warm);

  for (const name of ["first.sqlite", "second.sqlite"]) {
    const file = join(dir, name);
    const writer = new DatabaseSync(file);
    try {
      writer.exec(authSchema);
      writer
        .prepare("INSERT INTO user(id, email) VALUES (?, ?)")
        .run("disk", "disk@example.test");
      migrateDomain(writer);
      writer.exec(
        "INSERT INTO board(id, owner_id, created_at) VALUES ('disk-board', 'disk', 123)",
      );
    } finally {
      writer.close();
    }

    const reader = new DatabaseSync(file);
    t.after(() => reader.close());
    assert.equal(
      reader
        .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='board'")
        .get()?.n,
      1,
    );
    assert.equal(
      reader.prepare("SELECT id FROM board WHERE id='disk-board'").get()?.id,
      "disk-board",
    );
    assert.deepEqual(schemaSummary(reader), schemaSummary(warm));
  }
});

test("ローカル SQLite 接続はロック競合を避ける 15 秒の busy_timeout と WAL モードを設定する", async (t) => {
  const { authOptions } = await import("../../src/lib/auth-options.ts");
  const dir = mkdtempSync(join(tmpdir(), "taka-auth-opts-"));
  const previousDir = process.env.TAKA_DATA_DIR;
  const previousSecret = process.env.BETTER_AUTH_SECRET;
  const previousUrl = process.env.BETTER_AUTH_URL;
  process.env.TAKA_DATA_DIR = dir;
  process.env.BETTER_AUTH_SECRET = "0".repeat(48);
  process.env.BETTER_AUTH_URL = "http://localhost:3142";
  t.after(() => {
    if (previousDir === undefined) delete process.env.TAKA_DATA_DIR;
    else process.env.TAKA_DATA_DIR = previousDir;
    if (previousSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = previousSecret;
    if (previousUrl === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = previousUrl;
    rmSync(dir, { recursive: true, force: true });
  });
  const opts = authOptions();
  t.after(() => opts.database.close());
  const busy = opts.database.prepare("PRAGMA busy_timeout").get() as { timeout?: number };
  assert.equal(busy.timeout, 15000);
  const mode = opts.database.prepare("PRAGMA journal_mode").get() as { journal_mode?: string };
  assert.equal(mode.journal_mode?.toLowerCase(), "wal");
});


