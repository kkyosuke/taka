import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  writeFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { parse } from "yaml";

const flow = parse(readFileSync("../.github/workflows/ci.yml", "utf8"));
const suites = ["checks", "mutations", "e2e"];
const runChecks = "github.event_name != 'workflow_dispatch' || inputs.action != 'gateway-check'";

test("同一 PR の更新と連続 push で検証を置き換え、手動実行・再実行・反映は分離する", () => {
  // A workflow-wide cancellation could interrupt Pulumi or a D1 migration.
  const pr = "github.event_name == 'pull_request' && github.run_attempt == '1'";
  assert.deepEqual(flow.concurrency, {
    group: "taka-run-${{ " + pr + " && github.ref || github.run_id }}",
    "cancel-in-progress": "${{ " + pr + " }}",
  });
  assert.deepEqual(flow.on.push.branches, ["main"]);
  const scope = "${{ github.event_name == 'push' && github.run_attempt == '1' && github.ref || github.run_id }}";
  for (const name of ["plan", ...suites]) {
    const shard = name === "e2e" ? "${{ matrix.shard }}-" : "";
    assert.deepEqual(flow.jobs[name].concurrency, {
      group: `taka-${name}-${shard}${scope}`,
      "cancel-in-progress": true,
    });
  }
});

test("plan の後に対象の検証を並列で開始し、E2E は全シャードを実行する", () => {
  const { plan, checks, mutations, e2e } = flow.jobs;
  assert.equal(plan.if, runChecks);
  assert.equal(plan.steps[0].with["fetch-depth"], 0);
  assert.equal(plan.steps[0].with["persist-credentials"], false);
  assert.equal(plan.steps.at(-1).env.BASE_SHA, "${{ github.event.pull_request.base.sha }}");
  assert.equal(plan.steps.at(-1).run, "node infra/ci-scope.ts");
  assert.equal(plan.outputs.scope, "${{ steps.scope.outputs.scope }}");
  assert.doesNotMatch(JSON.stringify(plan), /secrets\./);
  assert.equal(checks.if, "needs.plan.outputs.scope != 'docs'");
  assert.equal(mutations.if, checks.if + " && needs.plan.outputs.scope != 'playwright'");
  assert.equal(e2e.if, checks.if + " && needs.plan.outputs.scope != 'no-browser'");
  assert.deepEqual(checks.steps.find((step: { run?: string }) => step.run?.includes("--grep @api")), {
    if: "needs.plan.outputs.scope == 'no-browser'",
    run: "bun run test:e2e --grep @api",
  });
  for (const name of suites) {
    const job = flow.jobs[name];
    assert.equal(job.needs, "plan");
    assert.equal(job.environment, undefined);
    assert.equal(job["continue-on-error"], undefined);
    assert.doesNotMatch(JSON.stringify(job), /secrets\./);
    assert.deepEqual(job.steps.slice(0, 4), checks.steps.slice(0, 4));
  }
  assert.deepEqual(e2e.strategy, {
    "fail-fast": false,
    matrix: { shard: [1, 2, 3, 4, 5, 6, 7, 8] },
  });
  const cache = e2e.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/cache@"));
  assert.ok(cache);
  assert.match(cache.uses, /^actions\/cache@[0-9a-f]{40}$/);
  assert.equal(cache.with.path, "~/.cache/ms-playwright");
  assert.equal(e2e.steps.at(-3).run, "bun run test:e2e --shard=${{ matrix.shard }}/${{ strategy.job-total }}");
});

test("必須の verify は PR で明示したスキップだけを認め、失敗・中断を見逃さない", () => {
  const { verify } = flow.jobs;
  assert.deepEqual(verify.needs, ["plan", ...suites]);
  assert.equal(verify.if, `always() && (${runChecks})`);
  assert.equal(verify.steps.length, 1);
  const [gate] = verify.steps;
  assert.equal(gate.if, undefined);
  assert.deepEqual(gate.env, {
    PLAN: "${{ needs.plan.result }}",
    SCOPE: "${{ needs.plan.outputs.scope }}",
    CHECKS: "${{ needs.checks.result }}",
    MUTATIONS: "${{ needs.mutations.result }}",
    E2E: "${{ needs.e2e.result }}",
  });
  const success = { PLAN: "success", CHECKS: "success", MUTATIONS: "success", E2E: "success" };
  function run(results: Record<string, string>, event = "pull_request") {
    const env = { GITHUB_EVENT_NAME: event, ...results };
    return spawnSync("bash", ["-e", "-c", gate.run], { env }).status;
  }
  for (const SCOPE of ["", "unknown"]) assert.equal(run({ ...success, SCOPE }), 1);
  for (const expected of [
    { ...success, SCOPE: "full" },
    { ...success, SCOPE: "docs", CHECKS: "skipped", MUTATIONS: "skipped", E2E: "skipped" },
    { ...success, SCOPE: "playwright", MUTATIONS: "skipped" },
    { ...success, SCOPE: "no-browser", E2E: "skipped" },
  ]) {
    assert.equal(run(expected), 0);
    for (const event of ["push", "workflow_dispatch"])
      assert.equal(run(expected, event), expected.SCOPE === "full" ? 0 : 1);
    for (const name of Object.keys(success) as (keyof typeof success)[]) {
      for (const result of ["failure", "cancelled", "skipped", "success", ""]) {
        if (result !== expected[name])
          assert.equal(run({ ...expected, [name]: result }), 1, `${expected.SCOPE} ${name}=${result}`);
      }
    }
  }
});

test("検証済みの配布物だけを復元し、dev と prd は同じ ID で再ビルドしない", (t) => {
  const { checks, verify, deploy, deploy_prd } = flow.jobs;
  const [pack, upload] = checks.steps.slice(-2);
  assert.equal(checks.steps.at(-3).run, "bash infra/test-preview.sh");
  assert.equal(checks.steps.at(-5).run, "bun run --cwd app build:worker && bun run --cwd app test:worker");
  assert.equal(upload.id, "bundle");
  assert.equal(upload.if, "github.event_name != 'pull_request'");
  assert.match(upload.uses, /^actions\/upload-artifact@[0-9a-f]{40}$/);
  assert.equal(upload.with.name, "release-${{ github.sha }}-${{ github.run_attempt }}");
  assert.equal(pack.id, "pack");
  assert.equal(pack.run, "bash infra/ci/bundle.sh pack");
  assert.equal(upload.with.path, "${{ steps.pack.outputs.path }}");
  assert.equal(upload.with["if-no-files-found"], "error");
  assert.equal(checks.outputs.artifact, "${{ steps.bundle.outputs.artifact-id }}");
  assert.equal(verify.outputs.artifact, "${{ needs.checks.outputs.artifact }}");
  assert.deepEqual(deploy.steps, deploy_prd.steps);
  assert.doesNotMatch(JSON.stringify(deploy.steps), /\bbuild\b|test:worker/);
  const [guard, download, install, unpack] = deploy.steps.slice(4, 8);
  assert.equal(install.if, "vars.TAKA_RELEASE_RECIPIENT != ''");
  assert.equal(unpack.run, "bash infra/ci/bundle.sh restore");
  assert.equal(unpack.env.TAKA_RELEASE_RECIPIENT, pack.env.TAKA_RELEASE_RECIPIENT);
  assert.equal(unpack.env.TAKA_RELEASE_IDENTITY, "${{ vars.TAKA_RELEASE_RECIPIENT != '' && secrets.TAKA_RELEASE_IDENTITY || '' }}");
  const id = "${{ needs.verify.outputs.artifact }}";
  assert.equal(guard.env.ARTIFACT_ID, id);
  assert.match(download.uses, /^actions\/download-artifact@[0-9a-f]{40}$/);
  assert.deepEqual(download.with, {
    "artifact-ids": id, "digest-mismatch": "error", "merge-multiple": true, path: "${{ runner.temp }}",
  });

  const dir = mkdtempSync(join(tmpdir(), "taka-bundle-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "source"), dest = join(dir, "dest");
  mkdirSync(dest);
  for (const cwd of [source, dest]) {
    mkdirSync(join(cwd, "app/scripts"), { recursive: true });
    mkdirSync(join(cwd, "infra/ci"), { recursive: true });
    cpSync("../app/scripts/deployment-release.mjs", join(cwd, "app/scripts/deployment-release.mjs"));
    cpSync("ci/bundle.sh", join(cwd, "infra/ci/bundle.sh"));
  }
  const run = (cmd: string, cwd: string, ARTIFACT_ID = "", GITHUB_RUN_NUMBER = "19", GITHUB_SHA = "a".repeat(40)) =>
    spawnSync("bash", ["-e", "-c", cmd], { cwd, env: {
      PATH: process.env.PATH, RUNNER_TEMP: dir, ARTIFACT_ID,
      GITHUB_ACTIONS: "true", GITHUB_OUTPUT: join(dir, "output"), GITHUB_SHA, GITHUB_RUN_NUMBER,
    } }).status;
  for (const invalid of ["", "0", "12,34"]) assert.equal(run(guard.run, dest, invalid), 1);
  assert.equal(run(guard.run, dest, "123"), 0);
  const files = [
    "app/.open-next/upload/worker.js", "app/.open-next/assets/.well-known/example",
    "cron/dist/index.js", "infra/dist/index.js",
  ];
  for (const file of [...files, "app/.env.local", "app/.open-next/upload/worker.js.map", "infra/dist/keys/test"]) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), file);
  }
  const metadata = "app/.generated/release.json";
  mkdirSync(join(source, "app/.generated"));
  writeFileSync(join(source, metadata), JSON.stringify({ sequence: 19, revision: "a".repeat(16) }));
  assert.notEqual(run(pack.run, source, "", "18"), 0);
  assert.equal(run(pack.run, source), 0);
  assert.equal(readFileSync(join(dir, "output"), "utf8"), "path=" + join(dir, "release.tar") + "\n");
  assert.notEqual(run(unpack.run, dest, "", "18"), 0);
  assert.notEqual(run(unpack.run, dest, "", "19", "b".repeat(40)), 0);
  assert.equal(run(unpack.run, dest), 0);
  for (const file of files) assert.equal(readFileSync(join(dest, file), "utf8"), file);
  const restored = readdirSync(dest, { recursive: true, withFileTypes: true });
  assert.equal(restored.filter(entry => entry.isFile()).length, files.length + 3);
  assert.equal(readFileSync(join(dest, metadata), "utf8"), readFileSync(join(source, metadata), "utf8"));
  rmSync(join(source, files[0]));
  assert.notEqual(run(pack.run, source), 0);
});

test("main の dev 反映成功後だけ本番に自動反映し、停止時も手動実行を維持する", () => {
  const { verify, deploy } = flow.jobs;
  assert.ok("pull_request" in flow.on);
  assert.equal(flow.on.workflow_dispatch.inputs.action.default, "preview");
  assert.doesNotMatch(JSON.stringify(verify), /secrets\./);
  assert.equal(
    flow.jobs.release_head.if.trim().replace(/\s+/g, " "),
    "(github.event_name == 'push' && github.ref == 'refs/heads/main') || (github.event_name == 'workflow_dispatch' && (inputs.action == 'preview' || inputs.action == 'up') && ((inputs.target == 'dev' && github.ref_type == 'branch') || (inputs.target == 'prd' && github.ref == 'refs/heads/main')))",
  );
  const target = "${{ github.event_name == 'push' && 'dev' || inputs.target }}";
  assert.equal(deploy.environment, target);
  const release = deploy.steps.at(-1);
  assert.equal(deploy.env.TARGET, target);
  assert.deepEqual(deploy.outputs, {
    deployed: "${{ steps.release.outputs.deployed }}",
  });
  assert.equal(release.id, "release");
  assert.equal(release.if, "steps.head.outputs.current == 'true'");
  assert.equal(release.shell, "bash");
  assert.equal(
    release.env.WHITELIST_IPS,
    "${{ env.TARGET == 'dev' && secrets.WHITELIST_IPS || '' }}",
  );
  const prod = flow.jobs.deploy_prd;
  assert.deepEqual(prod.needs, ["verify", "deploy"]);
  assert.equal(
    prod.if.trim().replace(/\s+/g, " "),
    "github.event_name == 'push' && github.ref == 'refs/heads/main' && needs.deploy.result == 'success' && needs.deploy.outputs.deployed == 'true' && (vars.TAKA_AUTO_DEPLOY_PRD == '' || vars.TAKA_AUTO_DEPLOY_PRD == 'true')",
  );
  assert.equal(prod.environment, "prd");
  assert.equal(prod.env.TARGET, "prd");
  assert.equal(prod.concurrency.group, "taka-prd");
  assert.equal(prod.concurrency["cancel-in-progress"], false);
  assert.deepEqual(prod.steps, deploy.steps);
  assert.equal(
    release.env.ACTION,
    "${{ github.event_name == 'push' && 'up' || inputs.action }}",
  );
  assert.equal(
    release.env.CREATE_STACK,
    "${{ github.event_name == 'workflow_dispatch' && inputs.create_stack }}",
  );
  const head = deploy.steps.at(-2);
  assert.equal(head.id, "head");
  assert.equal(head.run, "bash infra/check-release-head.sh");
  assert.equal(flow.on.workflow_dispatch.inputs.target.default, "dev");
  assert.deepEqual(flow.on.workflow_dispatch.inputs.target.options, [
    "dev",
    "prd",
  ]);
  assert.equal(deploy.concurrency.group, "taka-" + target);
  assert.deepEqual(deploy.needs, ["verify", "release_head"]);
  assert.equal(deploy.if, "needs.release_head.outputs.current == 'true'");
  assert.equal(flow.jobs.release_head.needs, "verify");
  assert.deepEqual(flow.jobs.release_head.steps.at(-1), head);
  assert.equal(flow.jobs.release_head.outputs.current, "${{ steps.head.outputs.current }}");
  assert.equal(deploy.concurrency["cancel-in-progress"], false);
  assert.doesNotMatch(JSON.stringify(deploy.steps.slice(0, -1)).replace("secrets.TAKA_RELEASE_IDENTITY", ""), /secrets\./);
  assert.match(deploy.steps.at(-1).run, /release.sh/);
  assert.equal(release.env.TAKA_GITHUB_CLIENT_ID, "${{ vars.TAKA_GITHUB_CLIENT_ID }}");
  assert.equal(release.env.TAKA_GITHUB_APP_SLUG, "${{ vars.TAKA_GITHUB_APP_SLUG }}");
  assert.equal(release.env.TAKA_GITHUB_CLIENT_SECRET, "${{ secrets.TAKA_GITHUB_CLIENT_SECRET }}");
});
test("Gemini 疎通は手動かつ prd は main に限定し、デプロイと秘密情報を分離する", () => {
  const { gateway_check: check, ...others } = flow.jobs;
  assert.deepEqual(flow.on.workflow_dispatch.inputs.action.options, ["preview", "up", "gateway-check"]);
  assert.equal(check.if.trim().replace(/\s+/g, " "),
    "github.event_name == 'workflow_dispatch' && inputs.action == 'gateway-check' && ((inputs.target == 'dev' && github.ref_type == 'branch') || (inputs.target == 'prd' && github.ref == 'refs/heads/main'))");
  assert.equal(check.environment, "${{ inputs.target }}");
  assert.equal(check.steps.length, 3);
  assert.deepEqual(check.steps.slice(0, 2), others.checks.steps.slice(0, 2));
  assert.equal(check.steps[2].run, "node app/scripts/check-intake-gateway.ts");
  assert.deepEqual(check.steps[2].env, {
    TAKA_STAGE: "${{ inputs.target }}",
    CLOUDFLARE_CUSTOM_DOMAIN: "${{ vars.CLOUDFLARE_CUSTOM_DOMAIN }}",
    TAKA_CRON_SECRET: "${{ secrets.TAKA_CRON_SECRET }}",
  });
  assert.doesNotMatch(JSON.stringify([others.verify, flow.env, check]), /CF_AIG_TOKEN|GEMINI_API_KEY|CLOUDFLARE_API_TOKEN|PULUMI|R2_SECRET/);
  for (const job of [others.deploy, others.deploy_prd])
    assert.equal(job.steps.at(-1).env.GEMINI_API_KEY, "${{ secrets.GEMINI_API_KEY }}");
});
test("デプロイ直前の照合: 一致のみ反映し、古い実行は成功のままスキップする", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "taka-release-head-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  mkdirSync(join(dir, "infra"));
  cpSync("check-release-head.sh", join(dir, "infra/check-release-head.sh"));
  const out = join(dir, "output");
  const summary = join(dir, "summary");
  const trace = join(dir, "trace");
  const current = "a".repeat(40);
  const newer = "b".repeat(40);
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/bash
set -eu
[[ "$1" == api && "$2" == repos/example/taka/git/ref/heads/feature/test ]]
[[ "$3" == --jq && "$4" == 'select(.object.type == "commit" and (.object.sha | type) == "string") | [.ref, .object.sha] | @tsv' ]]
printf '%s\t%s\n' "$RESPONSE_REF" "$RESPONSE"
if [[ "$FAIL_API" == 1 ]]; then echo private-api-detail >&2; exit 4; fi
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(dir, "infra/release.sh"),
    `printf '%s\n' "$*" >> "$TRACE"
exit "$RELEASE_STATUS"`,
  );
  const [head, release] = flow.jobs.deploy.steps.slice(-2);
  function run({
    response = current,
    responseRef = "refs/heads/feature/test",
    requested = current,
    failApi = false,
    action = "up",
    stack = "dev",
    releaseStatus = 0,
  } = {}) {
    for (const path of [out, summary, trace]) writeFileSync(path, "");
    const env = {
      PATH: dir + ":" + process.env.PATH,
      GITHUB_OUTPUT: out,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_REPOSITORY: "example/taka",
      GITHUB_REF_NAME: "feature/test",
      GITHUB_SHA: requested,
      RESPONSE: response,
      RESPONSE_REF: responseRef,
      FAIL_API: failApi ? "1" : "0",
      ACTION: action,
      TARGET: stack,
      TRACE: trace,
      RELEASE_STATUS: String(releaseStatus),
    };
    const checked = spawnSync("bash", ["-e", "-o", "pipefail", "-c", head.run], {
      cwd: dir,
      env,
      encoding: "utf8",
    });
    // The workflow's condition above is asserted separately.
    const guardOutput = readFileSync(out, "utf8");
    writeFileSync(out, "");
    const deployed =
      checked.status === 0 && guardOutput === "current=true\n"
        ? spawnSync("bash", ["-e", "-o", "pipefail", "-c", release.run], {
            cwd: dir,
            env,
            encoding: "utf8",
          })
        : null;
    return {
      checked,
      guardOutput,
      deployed,
      releaseOutput: readFileSync(out, "utf8"),
      summary: readFileSync(summary, "utf8"),
      trace: readFileSync(trace, "utf8"),
    };
  }

  const equal = run();
  assert.equal(equal.checked.status, 0, equal.checked.stderr);
  assert.equal(equal.guardOutput, "current=true\n");
  assert.equal(equal.deployed?.status, 0);
  assert.equal(equal.releaseOutput, "deployed=true\n");
  assert.equal(equal.trace, "up dev\n");
  assert.equal(equal.summary, "");

  for (const [action, stack] of [["up", "dev"], ["up", "prd"], ["preview", "prd"]]) {
    const skipped = run({ response: newer, action, stack });
    assert.equal(skipped.checked.status, 0);
    assert.equal(skipped.guardOutput, "current=false\n");
    assert.match(skipped.checked.stdout, /::notice title=Deployment superseded/);
    assert.match(skipped.summary, /Deployment superseded/);
    assert.match(skipped.summary, new RegExp(newer));
    assert.equal(skipped.deployed, null);
    assert.equal(skipped.trace, "");
    assert.equal(skipped.releaseOutput, "");
  }

  for (const options of [
    { failApi: true }, // Exit status wins even if partial stdout contains a good SHA.
    { response: "" },
    { response: "null" },
    { response: "a".repeat(39) },
    { response: "0".repeat(40) },
    { response: current + "\nextra" },
    { requested: "malformed" },
    { responseRef: "refs/heads/feature/wrong" },
  ]) {
    const failed = run(options);
    assert.equal(failed.checked.status, 1, JSON.stringify(options));
    assert.match(failed.checked.stderr, /::error title=Deployment guard/);
    assert.doesNotMatch(failed.checked.stderr, /private-api-detail/);
    assert.equal(failed.guardOutput, "");
    assert.equal(failed.deployed, null);
    assert.equal(failed.trace, "");
    assert.equal(failed.releaseOutput, "");
  }

  const preview = run({ action: "preview", stack: "prd" });
  assert.equal(preview.deployed?.status, 0);
  assert.equal(preview.trace, "preview prd\n");
  assert.equal(preview.releaseOutput, "");
  const failure = run({ releaseStatus: 21 });
  assert.equal(failure.deployed?.status, 21);
  assert.equal(failure.trace, "up dev\n");
  assert.equal(failure.releaseOutput, "");
});

test("preview は読み取りのみ。D1 の異常で公開を止め、再試行で移行後に公開する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "taka-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  for (const path of ["infra", "app", "node_modules/.bin"])
    mkdirSync(join(dir, path), { recursive: true });
  for (const file of ["release.sh", "config.ts", "preflight.mjs"])
    cpSync(file, join(dir, "infra", file));
  cpSync("../app/wrangler.json", join(dir, "app/wrangler.json"));
  const trace = join(dir, "log");
  const id = "12345678-1234-1234-1234-123456789012";
  writeFileSync(
    join(dir, "pulumi"),
    `#!/bin/bash
echo "$@" >> "$TRACE"
if [[ "$1" == up && "$*" == *R2Bucket* && "$RESULT" == 3 ]]; then
  echo 'error: cloudflare:index/r2Bucket:R2Bucket: 403 Forbidden private-detail' >&2
  exit 1
fi
if [[ "$1" == up && "$*" != *--target* && "$RESULT" == 2 ]]; then
  echo 'error: cloudflare:index/workerVersion:WorkerVersion (web-version): 403 Forbidden private-detail' >&2
  exit 1
fi
if [[ "$2" == output ]]; then echo "$ID"; fi
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(dir, "node_modules/.bin/wrangler"),
    `#!/bin/bash
set -eu
[[ "$*" == 'd1 migrations apply DB --remote --config '* ]] || exit 2
grep -q "$ID" "$7"
grep -q "$EXPECTED_DB" "$7"
echo migrate >> "$TRACE"
if [[ "$RESULT" == 1 ]]; then exit 1; fi
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(dir, "infra/smoke.mjs"),
    'import {appendFileSync} from "node:fs";appendFileSync(process.env.TRACE,"smoke\\n");',
  );
  function run(
    action: string,
    success: boolean,
    result = 0,
    database = id,
    stack = "prd",
  ) {
    writeFileSync(trace, "");
    const env = {
      PATH: dir + ":" + process.env.PATH,
      TRACE: trace,
      ID: database,
      EXPECTED_DB: "taka-" + stack,
      RESULT: String(result),
      CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org",
      CLOUDFLARE_API_TOKEN: "test",
      R2_STATE_BUCKET: "test",
      AWS_ACCESS_KEY_ID: "test",
      AWS_SECRET_ACCESS_KEY: "test",
      PULUMI_CONFIG_PASSPHRASE: "test",
      BETTER_AUTH_SECRET: "a".repeat(32),
      TAKA_CRON_SECRET: "b".repeat(32),
      TAKA_EMAIL_FROM: "test@example.org",
      WHITELIST_IPS: "192.0.2.1",
    };
    const proc = spawnSync("bash", ["infra/release.sh", action, stack], {
      cwd: dir,
      env,
      encoding: "utf8",
    });
    assert.equal(proc.status === 0, success, proc.stderr);
    if (result === 1) assert.match(proc.stderr, /::error .*D1 migrations/);
    if (result === 2) {
      const annotation = proc.stderr
        .split("\n")
        .find((s) => s.startsWith("::error"));
      assert.match(annotation ?? "", /Workers.*403.*WorkerVersion/);
      assert.doesNotMatch(annotation ?? "", /private-detail/);
    }
    if (result === 3) {
      assert.match(proc.stderr, /::error .*Workers R2 Storage Edit.*403/);
      assert.doesNotMatch(proc.stderr, /private-detail/);
    }
    if (database === "invalid") assert.match(proc.stderr, /::error .*D1 ID/);
    assert.deepEqual(readdirSync(join(dir, "app")), ["wrangler.json"]);
    return readFileSync(trace, "utf8").trim().split("\n");
  }
  const preview = [
    "stack select prd --non-interactive",
    "preview --stack prd --non-interactive",
  ];
  const up = "up --stack prd --non-interactive --yes";
  const db = [
    ...preview,
    up +
      " --target urn:pulumi:prd::taka::cloudflare:index/d1Database:D1Database::taka-db" +
      " --target urn:pulumi:prd::taka::cloudflare:index/r2Bucket:R2Bucket::taka-attachments",
    "stack output databaseId --stack prd",
  ];
  assert.deepEqual(run("preview", true), preview);
  assert.deepEqual(run("up", false, 3), db.slice(0, -1));
  assert.deepEqual(run("up", false, 0, "invalid"), db);
  assert.deepEqual(run("up", false, 1), [...db, "migrate"]);
  assert.deepEqual(run("up", false, 2), [...db, "migrate", up]);
  const success = [...db, "migrate", up, "smoke"];
  assert.deepEqual(run("up", true), success);
  assert.deepEqual(
    run("up", true, 0, id, "dev"),
    success.map((s) => s.replaceAll("prd", "dev")),
  );
  assert.deepEqual(run("up", false, 0, id, "unknown"), [""]);
});

test("設定不足を値を含めず Actions のエラー欄に表示する", () => {
  const proc = spawnSync(process.execPath, ["preflight.mjs", "dev"], {
    env: {
      CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      CLOUDFLARE_API_TOKEN: "example-private",
      CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org",
      R2_STATE_BUCKET: "https://private.example.org",
      BETTER_AUTH_SECRET: "example-short",
    },
    encoding: "utf8",
  });
  assert.equal(proc.status, 1);
  assert.match(proc.stderr, /::error .*R2_STATE_BUCKET/);
  assert.match(proc.stderr, /::error .*BETTER_AUTH_SECRET/);
  assert.match(proc.stderr, /::error .*R2_ACCESS_KEY_ID/);
  assert.doesNotMatch(proc.stderr, /private|example-short/);
  assert.equal(proc.stdout, "");
});

test("HTTPS 検査がリトライを使い切ったらパスとステータスだけを報告する", () => {
  const script = `
    import timers from "node:timers/promises";
    import {syncBuiltinESMExports} from "node:module";
    timers.setTimeout = async () => {};
    syncBuiltinESMExports();
    let attempts = 0;
    globalThis.fetch = async url => {
      if (!url.endsWith("/login")) return { status: 200 };
      attempts++;
      if (attempts > 12) throw Error("too many attempts");
      return { status: 503, statusText: "private-detail" };
    };
    process.on("exit", () => console.log(attempts));
    await import("./smoke.mjs");
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      encoding: "utf8",
      timeout: 5000,
    },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout.trim(), "12");
  assert.equal(
    result.stderr.trim(),
    "::error title=HTTPS check::/login expected 200, got 503",
  );
});

test("dev は許可外 IP の拒否と MCP の公開を、prd は通常アクセスを確認する", () => {
  const script = `
    import timers from "node:timers/promises";
    import {syncBuiltinESMExports} from "node:module";
    timers.setTimeout = async () => {};
    syncBuiltinESMExports();
    globalThis.fetch = async (url, options) => {
      const path = new URL(url).pathname;
      console.log(path);
      if (path === "/demo" && process.argv[2] === "prd") {
        return new Response(process.argv[3] === "no-player" ? "private-detail" :
          '<video controls><source src="/demo.mp4" type="video/mp4"></video>');
      }
      if (path === "/demo.mp4" && process.argv[2] === "prd") {
        if (new Headers(options.headers).get("range") !== "bytes=0-15") throw Error("Range");
        return new Response(process.argv[3] === "broken-video" ? "private-detail" : "0000ftypisom0000", {
          status: process.argv[3] === "no-seek" ? 200 : 206,
          headers: {"Content-Type":"video/mp4", "Content-Range":"bytes 0-15/1000"},
        });
      }
      if (path === "/mcp") return new Response(null, {status: Number(process.argv[4])});
      const origin = new URL(url).origin;
      if (path.endsWith("oauth-authorization-server")) return Response.json({
        issuer: process.argv[3] === "wrong-issuer" ? "https://other.example" : origin,
        registration_endpoint: origin + "/oauth/register",
        authorization_response_iss_parameter_supported: true,
        code_challenge_methods_supported: ["S256"]
      });
      if (path.endsWith("oauth-protected-resource/mcp")) return Response.json({
        resource: origin + (process.argv[3] === "wrong-resource" ? "/other" : "/mcp"),
        authorization_servers: [origin]
      }, { headers: { "X-TAKA-Release": process.argv[5] === "stale" ? "18:aaaaaaaaaaaaaaaa" :
        process.argv[5] === "wrong" ? "19:bbbbbbbbbbbbbbbb" : "19:aaaaaaaaaaaaaaaa" } });
      if (path === "/api/release" && process.argv[2] === "prd")
        return Response.json({ sequence: process.argv[5] === "stale" ? 18 : 19,
          revision: process.argv[5] === "wrong" ? "bbbbbbbbbbbbbbbb" : "aaaaaaaaaaaaaaaa" });
      if (path === "/" && process.argv[2] === "prd") {
        return new Response(process.argv[3] === "old-site" ? "private-detail" :
          '<section id="plugins">codex plugin marketplace add kkyosuke/' +
          (process.argv[3] === "old-marketplace" ? "taka" : "taka-plugin") +
          '\\ncodex plugin add taka@taka ' + origin + '/mcp</section>');
      }
      if (process.argv[2] !== "dev") return new Response(null, {status:path === "/api/tasks" ? 401 : 200});
      if (process.argv[3] === "unprotected") return new Response(null);
      return Response.json({code:process.argv[3]}, {status:403});
    };
    await import("./smoke.mjs");
  `;
  function run(stack: string, code: string, mcp = 401, version = "current") {
    return spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script, "smoke", stack, code, String(mcp), version],
      {
        encoding: "utf8",
        env: { CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org", GITHUB_ACTIONS: "true",
          GITHUB_SHA: "a".repeat(40), GITHUB_RUN_NUMBER: "19" },
        timeout: 5000,
      },
    );
  }
  const dev = run("dev", "IP_NOT_ALLOWED");
  assert.equal(dev.status, 0, dev.stderr);
  assert.match(dev.stdout, /brand\/icon.svg/);
  assert.match(dev.stdout, /^\/demo$/m);
  assert.match(dev.stdout, /^\/demo\.mp4$/m);
  assert.match(dev.stdout, /oauth-authorization-server/);
  assert.equal(run("dev", "FORBIDDEN").status, 1);
  assert.equal(run("dev", "unprotected").status, 1);
  assert.equal(run("dev", "IP_NOT_ALLOWED", 403).status, 1);
  assert.match(dev.stdout, /api\/release/);
  for (const stack of ["dev", "prd"]) {
    for (const version of ["stale", "wrong"]) {
      const stale = run(stack, "IP_NOT_ALLOWED", 401, version);
      assert.equal(stale.status, 1);
      assert.match(stale.stderr, /current deployment version/);
    }
  }
  const prd = run("prd", "OK");
  assert.equal(prd.status, 0, prd.stderr);
  assert.match(prd.stdout, /^\/demo$/m);
  assert.match(prd.stdout, /^\/demo\.mp4$/m);
  for (const issue of ["no-player", "no-seek", "broken-video"]) {
    const failed = run("prd", issue);
    assert.equal(failed.status, 1, issue);
    assert.match(failed.stderr, /\/demo.*expected/);
    assert.doesNotMatch(failed.stderr, /private-detail/);
  }
  for (const issue of ["old-site", "old-marketplace", "wrong-issuer", "wrong-resource"]) {
    const failed = run("prd", issue);
    assert.equal(failed.status, 1, issue);
    assert.match(failed.stderr, /with plugin configuration/);
    assert.doesNotMatch(failed.stderr, /private-detail/);
  }
});

test("web WorkerVersion は app/assets.headers を _headers (text/plain) モジュールとして添付しハッシュに含める", () => {
  const infraIndex = readFileSync("index.ts", "utf8");
  assert.match(infraIndex, /if \(headersFile\) add\(headersFile\);/);
  assert.match(
    infraIndex,
    /name:\s*"_headers",\s*contentFile:\s*resolve\(headersFile\),\s*contentType:\s*"text\/plain"/,
  );
  assert.match(infraIndex, /"\.\.\/\.\.\/app\/assets\.headers"/);
  assert.ok(readFileSync("../app/assets.headers", "utf8").includes("/live/bundles/*"));
});

