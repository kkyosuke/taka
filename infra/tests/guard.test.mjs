import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parse } from "yaml";
import { applyAdditions, requireAppendOnly } from "../ci/migrations.mjs";
import { audit } from "../ci/protect.mjs";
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
    "INSERT INTO task VALUES (2,'x')",
    "INSERT INTO task (kind,version,published_on,summary,body) VALUES ('privacy',1,'2026-12-22','a','b')",
    "INSERT OR REPLACE INTO legal_document (kind,version,published_on,summary,body) VALUES ('privacy',1,'2026-12-22','a','b')",
    "CREATE TABLE extra(a); --> statement-breakpoint\n DROP INDEX idx",
  ]) assert.throws(() => applyAdditions(db, sql), /Non-additive/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM task").get().n, 1);

  db.exec(`CREATE TABLE legal_document(kind TEXT NOT NULL, version INTEGER NOT NULL, published_on TEXT NOT NULL, summary TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind, version));
    CREATE TRIGGER legal_next BEFORE INSERT ON legal_document
    WHEN NEW.version <> coalesce((SELECT max(version) FROM legal_document WHERE kind=NEW.kind),0)+1
    BEGIN SELECT RAISE(ABORT,'invalid legal version'); END;`);
  assert.doesNotThrow(() =>
    applyAdditions(db, "INSERT INTO legal_document (kind,version,published_on,summary,body) VALUES ('privacy',1,date('now','+9 hours'),'概要','本文');"),
  );
  assert.equal(db.prepare("SELECT version FROM legal_document WHERE kind='privacy'").get().version, 1);
  assert.throws(
    () => applyAdditions(db, "INSERT INTO legal_document (kind,version,published_on,summary,body) VALUES ('privacy',3,'2026-12-22','飛び番','本文');"),
    /invalid legal version/,
  );
  assert.throws(
    () => applyAdditions(db, "INSERT INTO legal_document (kind,version,published_on,summary,body) VALUES ('privacy',2,'2026-12-22','概要','本文'); DROP TABLE task;"),
    /Non-additive/,
  );
});

test("空の検証 DB でも既存行が満たせない必須列を拒否する", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE existing(id INTEGER PRIMARY KEY)");
  applyAdditions(db, 'ALTER TABLE "existing" ADD COLUMN ok TEXT NOT NULL DEFAULT \'ready\';');
  assert.throws(() => applyAdditions(db, "ALTER TABLE existing ADD missing TEXT NOT NULL"));
  assert.throws(() => applyAdditions(db, "ALTER TABLE existing ADD invalid TEXT NOT NULL DEFAULT NULL"));
});

test("PR・preview・中断では通知しない。main と v* タグの本番反映失敗を通知対象にする", () => {
  const jobs = parse(readFileSync("../.github/workflows/ci.yml", "utf8")).jobs;
  const alert = jobs.release_failure;
  assert.deepEqual(alert.needs, [
    "plan", "checks", "mutations", "e2e", "e2e_pr", "e2e_ios", "verify",
    "release_head", "deploy", "releasable", "release_tag", "deploy_prd",
  ]);
  assert.equal(
    alert.if.replace(/\s+/g, " "),
    "failure() && !cancelled() && !contains(needs.*.result, 'cancelled') && (github.ref == 'refs/heads/main' || (github.ref_type == 'tag' && startsWith(github.ref_name, 'v'))) && (github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.action == 'up')) && contains(needs.*.result, 'failure')",
  );
  const steps = jobs.plan.steps;
  assert.match(steps.at(-5).run, /scan.sh history/);
  assert.equal(steps.at(-4).run, "node infra/ci/migrations.mjs");
  assert.equal(steps.at(-4).env.MIGRATION_BASE, "${{ github.event.pull_request.base.sha || github.event.before || github.sha }}");
  assert.equal(alert.steps.at(-1).env.TAKA_DEPLOY_ALERT_WEBHOOK, "${{ secrets.TAKA_DEPLOY_ALERT_WEBHOOK }}");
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

  const ciFailedJob = parse(readFileSync("../.github/workflows/ci.yml", "utf8"))
    .jobs.release_failure.steps.at(-1).env.FAILED_JOB;
  const ciStages = [...new Set([...ciFailedJob.matchAll(/'([a-z_]+)'/g)].map(m => m[1]))].filter(s => s !== "failure");
  assert.deepEqual(ciStages.sort(), ["dev", "prd", "releasable", "release_head", "release_tag", "verify"]);
  for (const stage of ciStages) {
    await assert.doesNotReject(notify({ GITHUB_RUN_ID: "456", FAILED_JOB: stage }, send));
  }
  await assert.rejects(notify({ GITHUB_RUN_ID: "456", FAILED_JOB: "unknown" }, send), { message: "Invalid stage" });
});

test("保護設定の監査は main/verify、v* タグの releasable 保護、dev/prd 環境制限を確認する", () => {
  const requiredVerify = { context: "verify", integration_id: 15368 };
  const requiredReleasable = { context: "releasable", integration_id: 15368 };
  const tagStatusRule = {
    type: "required_status_checks",
    parameters: { do_not_enforce_on_create: false, required_status_checks: [requiredReleasable] },
  };
  const branchRules = ["deletion", "non_fast_forward", "pull_request"].map(type => ({ type }));
  const tagRules = ["update", "deletion", "non_fast_forward"].map(type => ({ type }));
  const env = { deployment_branch_policy: { custom_branch_policies: true } };
  const main = { type: "branch", name: "main" };
  const releaseTags = { type: "tag", name: "v*" };
  const settings = {
    "/rules/branches/main": [...branchRules, { type: "required_status_checks", parameters: { required_status_checks: [requiredVerify] } }],
    "/rulesets?targets=tag": [{ id: 42, target: "tag", enforcement: "active" }],
    "/rulesets/42": {
      id: 42,
      target: "tag",
      enforcement: "active",
      conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
      rules: [...tagRules, tagStatusRule],
    },
    "/environments/dev": env, "/environments/prd": env,
    "/environments/dev/deployment-branch-policies": { total_count: 2, branch_policies: [main, { type: "branch", name: "staging" }] },
    "/environments/prd/deployment-branch-policies": { total_count: 2, branch_policies: [releaseTags, main] },
    "": { security_and_analysis: { secret_scanning: { status: "enabled" }, secret_scanning_push_protection: { status: "enabled" } } },
  };
  const read = path => settings[path];
  assert.deepEqual(audit(read), []);
  // Tag-only prd environment policy is also valid.
  settings["/environments/prd/deployment-branch-policies"] = { total_count: 1, branch_policies: [releaseTags] };
  assert.deepEqual(audit(read), []);
  // Allowing creation without status checks violates releasable protection.
  tagStatusRule.parameters.do_not_enforce_on_create = true;
  assert.deepEqual(audit(read), ["tags/v*/releasable"]);
  tagStatusRule.parameters.do_not_enforce_on_create = false;
  requiredVerify.integration_id = 1;
  requiredReleasable.integration_id = 1;
  settings["/environments/prd/deployment-branch-policies"] = {
    total_count: 2,
    branch_policies: [releaseTags, { type: "branch", name: "staging" }],
  };
  settings[""] = {};
  assert.deepEqual(audit(read), [
    "main/verify", "tags/v*/releasable", "prd", "secret_scanning", "secret_scanning_push_protection",
  ]);
});
