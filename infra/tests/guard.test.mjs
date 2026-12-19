import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parse } from "yaml";
import { applyAdditions, requireAppendOnly } from "../ci/migrations.mjs";
import { notify } from "../ci/notify.mjs";

test("D1 の適用順を保持し、既存ファイルの削除・改名・番号重複を止める", () => {
  const before = ["0000_init.sql", "0001_users.sql"];
  requireAppendOnly([...before, "0002_tasks.sql"], before);
  for (const files of [[before[0]], [before[0], "0001_other.sql"], [...before, "0001_new.sql"], [...before, "0003_gap.sql"]])
    assert.throws(() => requireAppendOnly(files, before));
});

test("SQLite の文境界で追加型だけを許可し、コメント後の破壊的変更を止める", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE task(id INTEGER PRIMARY KEY); INSERT INTO task VALUES(1);");
  applyAdditions(db, "-- a;\nALTER TABLE task ADD COLUMN title TEXT DEFAULT ';'; /*next*/ CREATE INDEX idx ON task(title);");
  assert.equal(db.prepare("SELECT title FROM task").get().title, ";");
  for (const sql of [
    "ALTER TABLE task DROP COLUMN title", "ALTER TABLE task RENAME TO old",
    "DROP TABLE task", "/*add*/ DeLeTe FROM task", "UPDATE task SET id=2",
    "PRAGMA writable_schema=ON", "REPLACE INTO task VALUES (1,'x')",
    "CREATE TABLE extra(a); --> statement-breakpoint\n DROP INDEX idx",
  ]) assert.throws(() => applyAdditions(db, sql), /Non-additive/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM task").get().n, 1);
});

test("空の検証 DB でも既存行が満たせない必須列を拒否する", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE existing(id INTEGER PRIMARY KEY)");
  applyAdditions(db, 'ALTER TABLE "existing" ADD COLUMN ok TEXT NOT NULL DEFAULT \'ready\';');
  assert.throws(() => applyAdditions(db, "ALTER TABLE existing ADD missing TEXT NOT NULL"));
  assert.throws(() => applyAdditions(db, "ALTER TABLE existing ADD invalid TEXT NOT NULL DEFAULT NULL"));
});

test("PR・preview・中断では通知しない。未設定で本番を有効にしない", () => {
  const jobs = parse(readFileSync("../.github/workflows/ci.yml", "utf8")).jobs;
  const alert = jobs.release_failure;
  assert.deepEqual(alert.needs, ["verify", "release_head", "deploy", "deploy_prd"]);
  assert.equal(alert.if.replace(/\s+/g, " "), "failure() && !cancelled() && github.ref == 'refs/heads/main' && (github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.action == 'up')) && contains(needs.*.result, 'failure')");
  assert.equal(jobs.credentials.steps.at(-1).run, "node infra/ci/migrations.mjs");
  assert.match(jobs.deploy_prd.if, /&&\s+vars\.TAKA_AUTO_DEPLOY_PRD == 'true'$/);
  assert.doesNotMatch(jobs.deploy_prd.if, /== ''/);
});

test("Webhook は任意。URL と応答を公開せずリダイレクトを拒否する", async t => {
  const messages = [];
  t.mock.method(console, "error", message => messages.push(message));
  const env = { GITHUB_RUN_ID: "123", FAILED_JOB: "prd" };
  const sent = [];
  const send = async (url, request) => { sent.push(request); return { ok: true }; };
  await notify(env, send);
  assert.equal(sent.length, 0);
  const options = { ...env, TAKA_DEPLOY_ALERT_WEBHOOK: "https://hooks.slack.com/services/example" };
  await notify(options, send);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].redirect, "error");
  assert.match(sent[0].body, /prd.*github\.com\/kkyosuke\/taka\/actions\/runs\/123/);
  await assert.rejects(notify(options, async () => { throw Error("sensitive-detail"); }),
    { message: "Deployment notification failed. Check Slack webhook configuration." });
  await assert.rejects(notify({ ...options, TAKA_DEPLOY_ALERT_WEBHOOK: "https://example.test" }, send));
  assert.equal(sent.length, 1);
  assert.doesNotMatch(JSON.stringify([sent, messages]), /hooks\.slack|sensitive-detail/);
});
