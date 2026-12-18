import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  change,
  identify,
  recordFailure,
} from "../../src/server/admin/service.ts";
import {
  publicNews,
  readPage,
  dashboard,
} from "../../src/server/admin/read.ts";
import { renderNews } from "../../src/server/admin/news.ts";
import { deliverPending } from "../../src/server/notifications/delivery.ts";
import { resolveActor, manage } from "../../src/server/tasks/identity.ts";
import { writeTask } from "../../src/server/tasks/service.ts";

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,name TEXT,emailVerified INTEGER,createdAt TEXT); CREATE TABLE session(userId TEXT)",
  );
  for (const id of ["admin", "editor", "viewer", "u", "v"])
    sqlite
      .prepare("INSERT INTO user VALUES(?,?,?,?,?)")
      .run(
        id,
        id + "@example.test",
        id,
        id === "v" ? 0 : 1,
        new Date().toISOString(),
      );
  migrateDomain(sqlite);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const query = (s: string) => readPage(db, new URLSearchParams(s));
  const count = () =>
    sqlite.prepare("SELECT count(*) AS n FROM system_log").get()?.n;
  return { db, sqlite, query, count };
}
const seed = "admin@example.test";
const add = { action: "add", email: "editor@example.test", role: "editor" };
const suspend = { action: "suspend", id: "u", reason: "非公開の停止理由" };
const post = {
  action: "notice",
  title: "鷹の更新 <test>",
  body: "新機能\n<script>test</script>",
  status: "published",
  category: "feature",
};

test("初期登録には確認済みメールが必要。追加・解除のたびに権限を再確認する", async (t) => {
  const { db, sqlite, count } = fixture(t);
  assert.equal(await identify(db, "v", "v@example.test"), undefined);
  assert.equal(await identify(db, "u", seed), undefined);
  const admin = (await identify(db, "admin", seed))!;
  assert.equal(admin.role, "admin");
  assert.equal(await identify(db, "editor", add.email), undefined);
  assert.equal(count(), 1);
  await change(db, admin, add);
  const editor = (await identify(db, "editor"))!;
  assert.equal(editor.role, "editor");
  await assert.rejects(change(db, admin, add), { status: 409 });
  await assert.rejects(
    change(db, admin, { ...add, email: "unknown@example.test" }),
    { status: 404 },
  );
  await assert.rejects(change(db, admin, { ...add, email: "v@example.test" }), {
    status: 409,
  });
  await assert.rejects(change(db, admin, { ...add, role: "owner" }), {
    status: 400,
  });
  await assert.rejects(
    change(db, editor, { ...add, email: "u@example.test" }),
    { status: 403 },
  );
  await assert.rejects(
    change(db, admin, { action: "remove", id: "admin", version: 0 }),
    { status: 403 },
  );
  await assert.rejects(change(db, admin, { ...suspend, id: "editor" }), {
    status: 409,
  });
  await assert.rejects(change(db, admin, { ...suspend, id: "admin" }), {
    status: 403,
  });
  assert.equal(count(), 2);
  const version = () =>
    sqlite
      .prepare("SELECT granted_at FROM operator WHERE user_id='editor'")
      .get()?.granted_at;
  const demote = {
    action: "role",
    id: "editor",
    role: "viewer",
    version: version(),
  };
  await change(db, admin, demote);
  await assert.rejects(change(db, admin, demote), { status: 409 });
  const viewer = (await identify(db, "editor"))!;
  assert.equal(viewer.role, "viewer");
  await assert.rejects(change(db, viewer, post), { status: 403 });
  await assert.rejects(change(db, editor, post), { status: 409 });
  await change(db, admin, {
    action: "remove",
    id: "editor",
    version: version(),
  });
  assert.equal(await identify(db, "editor", add.email), undefined);
  await assert.rejects(change(db, editor, suspend), { status: 409 });
  assert.equal(count(), 4);
});

test("停止・解除は監査と同時に確定する。セッションと鍵は復活せず、退会者を解除できない", async (t) => {
  const { db, sqlite, query, count } = fixture(t);
  const admin = (await identify(db, "admin", seed))!;
  await change(db, admin, add);
  const editor = (await identify(db, "editor"))!;
  const owner = await resolveActor(db, null, async () => "u");
  const agent = await manage(db, owner, ["agents"], "POST", { name: "Codex" });
  assert.ok("id" in agent);
  const key = await manage(db, owner, ["agents", agent.id!, "key"], "POST", {});
  assert.ok("token" in key);
  const login = () =>
    resolveActor(db, "Bearer " + key.token, async () => undefined);
  const ai = await login();
  await writeTask(db, ai, { title: "秘密のタスク" });
  const before = await dashboard(db);
  assert.deepEqual(
    before.series.map((row) => row.at(-1)),
    [5, 1, 1],
  );
  assert.deepEqual(before.portions, [1, 0, 0, 0]);
  sqlite.exec("INSERT INTO session VALUES('u'),('v')");
  await assert.rejects(change(db, editor, { ...suspend, reason: " " }), {
    status: 400,
  });
  await change(db, editor, suspend);
  await assert.rejects(login(), { status: 401 });
  await assert.rejects(
    manage(db, owner, ["agents", agent.id, "key"], "POST", {}),
    (error: Error) => String(error.cause).includes("restricted user"),
  );
  assert.throws(
    () => sqlite.exec("INSERT INTO session VALUES('u')"),
    /restricted/,
  );
  assert.equal(
    sqlite.prepare("SELECT group_concat(userId) AS ids FROM session").get()
      ?.ids,
    "v",
  );
  assert.equal((await dashboard(db)).series[2].at(-1), 0);
  const users = await query("section=users&filter=suspended&q=U@");
  assert.ok(Array.isArray(users));
  assert.equal(users.length, 1);
  assert.ok(!JSON.stringify(users).includes("秘密のタスク"));
  const since = sqlite
    .prepare("SELECT since FROM user_restriction WHERE user_id='u'")
    .get()?.since;
  await assert.rejects(
    change(db, editor, { action: "restore", id: "u", version: 0 }),
    { status: 409 },
  );
  await change(db, editor, { action: "restore", id: "u", version: since });
  await assert.rejects(login(), { status: 401 });
  assert.equal(
    (await resolveActor(db, null, async () => "u")).boardId,
    owner.boardId,
  );
  sqlite.exec(
    "INSERT INTO user_restriction(user_id,kind,since) VALUES('v','withdrawn',1)",
  );
  await assert.rejects(
    change(db, editor, { action: "restore", id: "v", version: 1 }),
    { status: 409 },
  );
  await assert.rejects(change(db, editor, { ...suspend, id: "v" }), {
    status: 409,
  });
  assert.equal(count(), 4);
  await recordFailure(db, "mcp", 401);
  await recordFailure(db, "tasks", 400);
  const logs = JSON.stringify(await query("section=logs"));
  assert.ok(!logs.includes("非公開の停止理由"));
  assert.ok(logs.includes("user.restore"));
  assert.ok(
    !JSON.stringify(await query("section=logs&filter=auth_error")).includes(
      "tasks.400",
    ),
  );
  assert.ok(
    JSON.stringify(await query("section=logs&filter=auth_error")).includes(
      "mcp.401",
    ),
  );
});

test("お知らせの公開とメール配信は同じ版を参照し、再編集と終了・競合を区別する", async (t) => {
  const { db, sqlite } = fixture(t);
  const admin = (await identify(db, "admin", seed))!;
  await change(db, admin, add);
  const editor = (await identify(db, "editor"))!;
  for (const field of [
    { category: "bad" },
    { status: "ended" },
    { body: " " },
    { title: "a".repeat(81) },
    { authorId: "admin" },
  ])
    await assert.rejects(change(db, editor, { ...post, ...field }), {
      status: 400,
    });
  const { id } = await change(db, editor, { ...post, status: "draft" });
  const version = () =>
    sqlite.prepare("SELECT updated_at FROM announcement").get()?.updated_at;
  assert.deepEqual(await publicNews(db), []);
  const publish = { ...post, id, version: version() };
  const result = await Promise.allSettled([
    change(db, editor, publish),
    change(db, editor, publish),
  ]);
  assert.equal(result.filter((v) => v.status === "fulfilled").length, 1);
  assert.equal(result.find((v) => v.status === "rejected")?.reason.status, 409);
  const html = renderNews(await publicNews(db));
  assert.match(html, /&lt;script&gt;/);
  assert.ok(!html.includes("<script>"));
  assert.deepEqual(await publicNews(db, new Date(0)), []);
  const queue = () =>
    sqlite.prepare("SELECT count(*) AS n FROM notification_delivery").get()?.n;
  assert.equal(queue(), 5);
  await assert.rejects(
    change(db, editor, { ...publish, version: version(), status: "draft" }),
    { status: 400 },
  );
  await change(db, editor, {
    ...post,
    id,
    version: version(),
    title: "更新版",
  });
  const sent: string[] = [];
  await deliverPending(db, {
    origin: "https://taka.example",
    authSchema: "local",
    send: async (mail) => {
      sent.push(mail.text);
    },
  });
  assert.equal(sent.length, 4);
  assert.ok(sent.every((s) => s.includes("更新版")));
  await change(db, editor, {
    ...post,
    id,
    status: "ended",
    version: version(),
  });
  assert.deepEqual(await publicNews(db), []);
  await assert.rejects(change(db, editor, publish), { status: 409 });
});

test("監査書き込みが失敗したら変更を残さず、検索とページングを検証する", async (t) => {
  const { sqlite, db, query, count } = fixture(t);
  const admin = (await identify(db, "admin", seed))!;
  sqlite.exec(
    "CREATE TRIGGER stop_audit BEFORE INSERT ON system_log BEGIN SELECT RAISE(ABORT,'audit unavailable'); END",
  );
  await assert.rejects(change(db, admin, suspend), /audit unavailable/);
  assert.equal(
    sqlite.prepare("SELECT count(*) AS n FROM user_restriction").get()?.n,
    0,
  );
  assert.equal(count(), 1);
  sqlite.exec("DROP TRIGGER stop_audit");
  for (let i = 0; i < 9; i++)
    await change(db, admin, { ...post, status: "draft", title: "検索" + i });
  const page = await query("section=announcements&page=2&filter=draft");
  assert.ok(Array.isArray(page));
  assert.equal(page.length, 1);
  assert.equal(page[0].total, 9);
  await assert.rejects(query("section=users&page=0"), { status: 400 });
  await assert.rejects(query("section=bad"), { status: 404 });
});

test("鍵の再発行をまたいで過去の接続数を集計し、失効後の空白期間は加算しない", async (t) => {
  const { db, sqlite } = fixture(t);
  const owner = await resolveActor(db, null, async () => "u");
  const agent = await manage(db, owner, ["agents"], "POST", {
    name: "Claude Code",
  });
  assert.ok("id" in agent);
  const issue = () =>
    manage(db, owner, ["agents", agent.id, "key"], "POST", {});
  await issue();
  const day = 86400000;
  const now = Date.now();
  sqlite
    .prepare("UPDATE agent_credential SET created_at=?,revoked_at=?")
    .run(now - 4 * day, now - 2 * day);
  await manage(db, owner, ["agents", agent.id, "key"], "DELETE", {});
  await issue();
  const metrics = await dashboard(db);
  assert.deepEqual(metrics.series[2].slice(-6), [0, 1, 1, 0, 0, 1]);
  assert.deepEqual(metrics.portions, [0, 1, 0, 0]);
  assert.deepEqual(
    Object.keys(sqlite.prepare("SELECT * FROM connection_history").get()!),
    ["id", "started_at", "ended_at"],
  );
});

test("0002 からの移行で停止済みの人のセッションと鍵だけを失効させる", (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  const migration = (name: string) =>
    readFileSync(
      new URL("../../drizzle/" + name + ".sql", import.meta.url),
      "utf8",
    );
  const initial = migration("0000_initial");
  sqlite.exec(`
    CREATE TABLE user(id TEXT PRIMARY KEY,name TEXT,email TEXT,emailVerified INTEGER,createdAt TEXT);
    CREATE TABLE session(userId TEXT);
    CREATE TABLE taka_migration(name TEXT PRIMARY KEY);
    INSERT INTO taka_migration VALUES('0000_domain'),('0001_domain_guards'),('0002_notification_delivery');
    ${initial.slice(initial.indexOf("CREATE TABLE `agent` ("))}
    ${migration("0001_domain_guards")}
    ${migration("0002_notification_delivery")}
    INSERT INTO user(id) VALUES ('u'),('v');
    INSERT INTO session VALUES('u'),('v');
    INSERT INTO board VALUES ('one','u',0),('two','v',0);
    INSERT INTO agent(id,board_id,name,created_at,disabled_at) VALUES ('a','one','AI',0,NULL),('b','two','AI',0,NULL);
    INSERT INTO agent_credential(id,agent_id,token_hash,created_at,expires_at)
      SELECT id,id,lower(hex(randomblob(32))),1,100 FROM agent;
    INSERT INTO user_restriction(user_id,kind,since) VALUES('u','suspended',5);
  `);
  migrateDomain(sqlite);
  migrateDomain(sqlite);
  assert.equal(
    sqlite.prepare("SELECT group_concat(userId) AS ids FROM session").get()
      ?.ids,
    "v",
  );
  assert.equal(
    sqlite.prepare("SELECT revoked_at FROM agent_credential WHERE id='a'").get()
      ?.revoked_at,
    5,
  );
  assert.equal(
    sqlite.prepare("SELECT revoked_at FROM agent_credential WHERE id='b'").get()
      ?.revoked_at,
    null,
  );
});

test("管理者だけがIDを払い出せる。重複・権限変更・書込み失敗では監査も含めて戻す", async (t) => {
  const { db, sqlite, count, query } = fixture(t);
  sqlite.exec(`
    CREATE UNIQUE INDEX user_email ON user(email);
    ALTER TABLE user ADD COLUMN updatedAt TEXT;
    CREATE TABLE account(id TEXT PRIMARY KEY,userId TEXT,providerId TEXT,accountId TEXT,password TEXT,createdAt TEXT,updatedAt TEXT);
  `);
  const admin = (await identify(db, "admin", seed))!;
  await change(db, admin, add);
  const editor = (await identify(db, "editor"))!;
  const password = crypto.randomUUID().slice(0, 15);
  const create = { action: "createPasswordUser", loginId: "Ab3", password };
  const before = count();
  await assert.rejects(change(db, editor, create), { status: 403 });
  await assert.rejects(change(db, { ...editor, role: "viewer" }, create), {
    status: 403,
  });
  for (const invalid of [
    { loginId: "ab" },
    { loginId: "_bad" },
    { loginId: "a@b" },
    { loginId: "a".repeat(65) },
    { password: "a".repeat(14) },
    { password: "a".repeat(129) },
    { password: " ".repeat(15) },
    { password: 42 },
    { role: "admin" },
  ])
    await assert.rejects(change(db, admin, { ...create, ...invalid }), {
      status: 400,
    });
  assert.equal(count(), before);
  const { id } = await change(db, admin, create);
  assert.equal(await identify(db, id, "ab3@id.taka.invalid"), undefined);
  const rows = await query("section=users&q=ab3");
  assert.match(JSON.stringify(rows), /ログインID　ab3/);
  assert.doesNotMatch(JSON.stringify(rows), /taka\.invalid|password/);
  const stored = sqlite
    .prepare("SELECT password FROM account WHERE userId=?")
    .get(id)?.password;
  assert.equal(typeof stored, "string");
  assert.ok(!String(stored).includes(password));
  assert.ok(
    !JSON.stringify(sqlite.prepare("SELECT * FROM system_log").all()).includes(
      password,
    ),
  );
  const after = count();
  assert.equal(after, Number(before) + 1);
  await assert.rejects(change(db, admin, { ...create, loginId: "ab3" }), {
    status: 409,
  });
  await assert.rejects(
    change(db, admin, { ...add, email: "ab3@id.taka.invalid" }),
    { status: 409 },
  );
  const other = {
    ...create,
    loginId: "z".repeat(64),
    password: crypto.randomUUID().repeat(4).slice(0, 128),
  };
  sqlite.exec(
    "CREATE TRIGGER fail_insert BEFORE INSERT ON account BEGIN SELECT RAISE(ABORT,'credential failure'); END",
  );
  await assert.rejects(change(db, admin, other), /credential failure/);
  sqlite.exec(
    "DROP TRIGGER fail_insert;UPDATE operator SET role='editor' WHERE user_id='admin'",
  );
  await assert.rejects(change(db, admin, other), { status: 409 });
  assert.equal(count(), after);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM account").get()?.n, 1);
  sqlite.exec("UPDATE operator SET role='admin' WHERE user_id='admin'");
  await change(db, admin, other);
});

test("管理者がメール認証またはメール形式のパスワードIDを発行し、認証方式の重複を拒否する", async (t) => {
  const { db, sqlite, count, query } = fixture(t);
  sqlite.exec(`
    CREATE UNIQUE INDEX user_email ON user(email);
    ALTER TABLE user ADD COLUMN updatedAt TEXT;
    CREATE TABLE account(id TEXT PRIMARY KEY,userId TEXT,providerId TEXT,accountId TEXT,password TEXT,createdAt TEXT,updatedAt TEXT);
  `);
  const admin = (await identify(db, "admin", seed))!;
  await change(db, admin, add);
  const editor = (await identify(db, "editor"))!;
  const email = { action: "createEmailUser", email: "Mail@Example.Test", name: "メール利用者" };
  const pass = { action: "createPasswordUser", loginId: "Review@Example.Test", password: crypto.randomUUID() };
  const before = count();
  await assert.rejects(change(db, editor, email), { status: 403 });
  await assert.rejects(change(db, { ...editor, role: "viewer" }, email), { status: 403 });
  await assert.rejects(change(db, admin, { ...email, email: "bad@example" }), { status: 400 });
  await assert.rejects(change(db, admin, { ...email, password: "not-allowed" }), { status: 400 });
  assert.equal(count(), before);
  const mail = await change(db, admin, email);
  const password = await change(db, admin, pass);
  const row = (id: string) => sqlite.prepare("SELECT email,emailVerified FROM user WHERE id=?").get(id);
  assert.equal(row(mail.id)?.email, "mail@example.test");
  assert.equal(row(mail.id)?.emailVerified, 0);
  assert.equal(row(password.id)?.email, "review@example.test.id.taka.invalid");
  assert.equal(row(password.id)?.emailVerified, 0);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM account WHERE userId=?").get(mail.id)?.n, 0);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM account WHERE userId=?").get(password.id)?.n, 1);
  assert.equal(await identify(db, mail.id, "mail@example.test"), undefined);
  await assert.rejects(change(db, admin, { ...pass, loginId: "mail@example.test" }), { status: 409 });
  await assert.rejects(change(db, admin, { ...email, email: "REVIEW@example.test" }), { status: 409 });
  await assert.rejects(change(db, admin, { ...email, email: "u@example.test" }), { status: 409 });
  assert.equal(count(), Number(before) + 2);
  assert.match(JSON.stringify(await query("section=users&q=review@example.test")), /ログインID　review@example.test/);
  assert.doesNotMatch(JSON.stringify(await query("section=users&q=review@example.test")), /id\.taka\.invalid/);
});
