import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { parse } from "yaml";

test("検査した実行の ID とハッシュだけを dev と prd へ渡す", () => {
  const jobs = parse(readFileSync("../.github/workflows/ci.yml", "utf8")).jobs;
  const upload = jobs.worker.steps.find(s => s.id === "upload");
  const seal = jobs.worker.steps.find(s => s.id === "seal");
  const key = "${{ secrets.TAKA_RELEASE_KEY }}";
  assert.equal(seal.if, "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'");
  assert.equal(seal.run, "bash infra/ci/bundle.sh seal");
  assert.deepEqual(seal.env, { TAKA_RELEASE_KEY: key });
  assert.equal(upload.if, "steps.seal.outcome == 'success'");
  assert.equal(upload.with.path, "${{ runner.temp }}/taka-bundle/release.tar.gz.gpg");
  assert.equal(jobs.worker.outputs.artifact, "${{ steps.upload.outputs.artifact-id }}");
  for (const job of [jobs.deploy, jobs.deploy_prd]) {
    const get = job.steps.find(s => s.uses?.startsWith("actions/download-artifact@"));
    assert.equal(get.with["artifact-ids"], "${{ needs.worker.outputs.artifact }}");
    assert.equal(get.with["digest-mismatch"], "error");
    assert.deepEqual(job.steps.find(s => s.run?.endsWith("bundle.sh restore")).env, {
      BUNDLE_DIGEST: "${{ needs.worker.outputs.digest }}", TAKA_RELEASE_KEY: key,
    });
    assert.doesNotMatch(JSON.stringify(job.steps), /build:worker|--cwd cron build/);
  }
});

test("成果物の復元時に破損・別の SHA・別のビルドを拒否する", t => {
  const root = mkdtempSync(join(tmpdir(), "release-bundle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH, RUNNER_TEMP: root, GITHUB_OUTPUT: join(root,"output"),
    GITHUB_ACTIONS: "true", GITHUB_SHA: "a".repeat(40), GITHUB_RUN_NUMBER: "19",
  };
  const files = ["cron/dist/index.js", "infra/dist/index.js", "app/.open-next/upload/worker.js",
    "app/.open-next/assets/.well-known/sample"];
  const script = join(process.cwd(), "ci/bundle.sh");
  function run(action, changes = {}) {
    return spawnSync("bash", [script, action], { cwd: root, env: { ...env, ...changes }, encoding: "utf8" });
  }
  for (const file of [...files, "app/.env.local", "app/.generated/release.json", "app/scripts/deployment-release.mjs"]) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), "fixture");
  }
  copyFileSync("../app/scripts/deployment-release.mjs",join(root,"app/scripts/deployment-release.mjs"));
  writeFileSync(join(root,"app/.generated/release.json"), JSON.stringify({ sequence:19, revision:"a".repeat(16) }));
  assert.equal(run("pack").status, 0);
  const digest = readFileSync(env.GITHUB_OUTPUT, "utf8").trim().split("=")[1];
  const archive = join(root, "taka-bundle/release.tar.gz");
  assert.notEqual(run("seal").status, 0);
  assert.notEqual(run("seal", { TAKA_RELEASE_KEY: "short" }).status, 0);
  const key = randomBytes(32).toString("hex");
  const sealed = run("seal", { TAKA_RELEASE_KEY: key });
  assert.equal(sealed.status, 0, sealed.stderr);
  assert.ok(!(sealed.stdout + sealed.stderr).includes(key));
  assert.notDeepEqual(readFileSync(archive + ".gpg"), readFileSync(archive));
  rmSync(archive);
  assert.notEqual(run("restore", { BUNDLE_DIGEST: digest }).status, 0);
  assert.notEqual(run("restore", { BUNDLE_DIGEST: digest, TAKA_RELEASE_KEY: randomBytes(32).toString("hex") }).status, 0);
  env.TAKA_RELEASE_KEY = key;
  for (const file of [...files, "app/.env.local"]) writeFileSync(join(root,file), "changed");
  const restored = run("restore", { BUNDLE_DIGEST: digest });
  assert.equal(restored.status, 0, restored.stderr);
  for (const file of files) assert.equal(readFileSync(join(root,file),"utf8"),"fixture");
  assert.equal(readFileSync(join(root, "app/.env.local"), "utf8"), "changed");
  assert.notEqual(run("restore", { BUNDLE_DIGEST:digest, GITHUB_SHA:"b".repeat(40) }).status, 0);
  assert.notEqual(run("restore", { BUNDLE_DIGEST:digest, GITHUB_RUN_NUMBER:"20" }).status, 0);
  assert.notEqual(run("restore", { BUNDLE_DIGEST:"b".repeat(64) }).status, 0);
  assert.notEqual(run("restore").status, 0);
  writeFileSync(archive + ".gpg", "corrupt");
  assert.notEqual(run("restore", { BUNDLE_DIGEST: digest }).status, 0);
});
