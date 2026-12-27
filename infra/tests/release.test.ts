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
const suites = ["checks", "mutations", "e2e", "e2e_pr"];
const runChecks =
  "github.ref_type != 'tag' && (github.event_name != 'workflow_dispatch' || (inputs.action != 'gateway-check' && inputs.action != 'live-gateway-check'))";

test("同一 PR の更新と連続 push で検証を置き換え、手動実行・再実行・反映は分離する", () => {
  // A workflow-wide cancellation could interrupt Pulumi or a D1 migration.
  const pr = "github.event_name == 'pull_request' && github.run_attempt == '1'";
  assert.deepEqual(flow.concurrency, {
    group: "taka-run-${{ " + pr + " && github.ref || github.run_id }}",
    "cancel-in-progress": "${{ " + pr + " }}",
  });
  assert.deepEqual(flow.on.push, { branches: ["main"], tags: ["v*"] });
  const scope = "${{ github.event_name == 'push' && github.run_attempt == '1' && github.ref || github.run_id }}";
  for (const name of ["plan", ...suites]) {
    const shard = name === "e2e" ? "${{ matrix.shard }}-" : "";
    const key = name === "e2e_pr" ? "e2e-pr" : name;
    assert.deepEqual(flow.jobs[name].concurrency, {
      group: `taka-${key}-${shard}${scope}`,
      "cancel-in-progress": true,
    });
  }
});

test("plan の後に対象の検証を並列で開始し、PR は簡易＋差分変異・main は全件を実行する", () => {
  const { plan, checks, mutations, e2e, e2e_pr } = flow.jobs;
  assert.equal(plan.if, runChecks);
  assert.equal(plan.steps[0].with["fetch-depth"], 0);
  assert.equal(plan.steps[0].with["persist-credentials"], false);
  assert.equal(plan.steps.at(-1).env.BASE_SHA, "${{ github.event.pull_request.base.sha }}");
  assert.equal(plan.steps.at(-1).run, "node infra/ci-scope.ts");
  assert.equal(plan.outputs.scope, "${{ steps.scope.outputs.scope }}");
  assert.equal(plan.outputs.specs, "${{ steps.scope.outputs.specs }}");
  assert.equal(plan.outputs.worker, "${{ steps.scope.outputs.worker }}");
  assert.equal(plan.outputs.app_mutations, "${{ steps.scope.outputs.app_mutations }}");
  assert.equal(plan.outputs.mcp_mutations, "${{ steps.scope.outputs.mcp_mutations }}");
  assert.equal(plan.outputs.infra_mutations, "${{ steps.scope.outputs.infra_mutations }}");
  assert.doesNotMatch(JSON.stringify(plan), /secrets\./);
  assert.equal(checks.if, "needs.plan.outputs.scope != 'docs'");
  assert.equal(e2e_pr.if, "needs.plan.outputs.scope == 'pr-specs'");
  assert.equal(
    mutations.if.trim().replace(/\s+/g, " "),
    "needs.plan.outputs.scope == 'full' || (needs.plan.outputs.scope != 'docs' && (needs.plan.outputs.app_mutations != '' || needs.plan.outputs.mcp_mutations == 'true' || needs.plan.outputs.infra_mutations == 'true'))",
  );
  assert.equal(e2e.if, "needs.plan.outputs.scope == 'full'");
  const [appMut, mcpMut, infraMut] = mutations.steps.slice(-3);
  assert.equal(appMut.if, "needs.plan.outputs.scope == 'full' || needs.plan.outputs.app_mutations != ''");
  assert.deepEqual(appMut.env, {
    SCOPE: "${{ needs.plan.outputs.scope }}",
    APP_MUTATIONS: "${{ needs.plan.outputs.app_mutations }}",
  });
  assert.match(appMut.run, /node tests\/planning-mutations\.mjs --suite "\$APP_MUTATIONS"/);
  assert.equal(mcpMut.if, "needs.plan.outputs.scope == 'full' || needs.plan.outputs.mcp_mutations == 'true'");
  assert.equal(mcpMut.run, "bun run --cwd mcp test:mutation");
  assert.equal(infraMut.if, "needs.plan.outputs.scope == 'full' || needs.plan.outputs.infra_mutations == 'true'");
  assert.equal(infraMut.run, "bun run --cwd infra test:mutation");
  assert.deepEqual(checks.steps.find((step: { run?: string }) => step.run?.includes("--grep @api")), {
    if: "needs.plan.outputs.scope != 'full'",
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
  for (const browserJob of [e2e, e2e_pr]) {
    const cache = browserJob.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/cache@"));
    assert.ok(cache);
    assert.match(cache.uses, /^actions\/cache@[0-9a-f]{40}$/);
    assert.equal(cache.with.path, "~/.cache/ms-playwright");
  }
  assert.equal(e2e.steps.at(-3).run, "bun run test:e2e --shard=${{ matrix.shard }}/${{ strategy.job-total }}");
  assert.equal(e2e_pr.steps.at(-3).env.CHANGED_SPECS, "${{ needs.plan.outputs.specs }}");
  assert.match(e2e_pr.steps.at(-3).run, /bun run test:e2e "\$\{specs\[@\]\}"/);
});

test("Actions の左ラベルを役割別に統一しつつ、必須チェック verify と releasable のコンテキスト名を維持する", () => {
  assert.equal(flow.jobs.verify.name, undefined);
  assert.equal(flow.jobs.releasable.name, undefined);
  const expectedNames: Record<string, string> = {
    plan: "CI / Plan",
    checks: "CI / Checks",
    e2e_pr: "CI / E2E (PR)",
    mutations: "CI / Mutations",
    e2e: "CI / E2E",
    gateway_check: "Probe / Gateway",
    live_gateway_check: "Probe / Live",
    release_head: "Deploy / Head",
    deploy: "Deploy / ${{ github.event_name == 'workflow_dispatch' && inputs.target || 'dev' }}",
    release_tag: "Release / Tag",
    deploy_prd: "Deploy / prd",
    release_failure: "Release / Alert",
  };
  const nonRequiredJobs = Object.keys(flow.jobs).filter((id) => id !== "verify" && id !== "releasable");
  assert.deepEqual(nonRequiredJobs.sort(), Object.keys(expectedNames).sort());
  for (const [id, expectedName] of Object.entries(expectedNames)) {
    assert.equal(flow.jobs[id].name, expectedName, id);
    assert.match(expectedName, /^(?:CI|Deploy|Release|Probe) \/ .+$/);
    // Matrix job name must not interpolate matrix.* directly (skipped PR runs would show empty placeholders).
    assert.doesNotMatch(expectedName, /matrix\./);
  }
});

test("必須の verify は PR の簡易計画・差分変異だけを認め、main・失敗・中断を見逃さず Summary を出力する", (t) => {
  const { verify } = flow.jobs;
  assert.deepEqual(verify.needs, ["plan", ...suites]);
  assert.equal(verify.if.trim().replace(/\s+/g, " "), `always() && ${runChecks}`);
  assert.equal(verify.steps.length, 1);
  const [gate] = verify.steps;
  assert.equal(gate.if, undefined);
  assert.deepEqual(gate.env, {
    PLAN: "${{ needs.plan.result }}",
    SCOPE: "${{ needs.plan.outputs.scope }}",
    SPECS: "${{ needs.plan.outputs.specs }}",
    WORKER: "${{ needs.plan.outputs.worker }}",
    APP_MUTATIONS: "${{ needs.plan.outputs.app_mutations }}",
    MCP_MUTATIONS: "${{ needs.plan.outputs.mcp_mutations }}",
    INFRA_MUTATIONS: "${{ needs.plan.outputs.infra_mutations }}",
    CHECKS: "${{ needs.checks.result }}",
    MUTATIONS: "${{ needs.mutations.result }}",
    E2E: "${{ needs.e2e.result }}",
    E2E_PR: "${{ needs.e2e_pr.result }}",
  });
  const base = {
    PLAN: "success",
    CHECKS: "success",
    MUTATIONS: "success",
    E2E: "success",
    E2E_PR: "skipped",
    SPECS: "",
    WORKER: "false",
    APP_MUTATIONS: "",
    MCP_MUTATIONS: "false",
    INFRA_MUTATIONS: "false",
  };
  function run(results: Record<string, string>, event = "pull_request", summaryPath?: string) {
    const env: Record<string, string> = { GITHUB_EVENT_NAME: event, ...results };
    if (summaryPath) env.GITHUB_STEP_SUMMARY = summaryPath;
    return spawnSync("bash", ["-e", "-c", gate.run], { env }).status;
  }
  for (const SCOPE of ["", "unknown"]) assert.equal(run({ ...base, SCOPE }), 1);
  // pr-specs without non-empty SPECS must fail.
  assert.equal(
    run({ ...base, SCOPE: "pr-specs", MUTATIONS: "skipped", E2E: "skipped", E2E_PR: "success", SPECS: "" }),
    1,
  );
  // docs with leaked worker or mutation flags must fail.
  assert.equal(
    run({ ...base, SCOPE: "docs", CHECKS: "skipped", MUTATIONS: "skipped", E2E: "skipped", E2E_PR: "skipped", WORKER: "true" }),
    1,
  );
  assert.equal(
    run({ ...base, SCOPE: "docs", CHECKS: "skipped", MUTATIONS: "skipped", E2E: "skipped", E2E_PR: "skipped", INFRA_MUTATIONS: "true" }),
    1,
  );
  for (const expected of [
    { ...base, SCOPE: "full" },
    { ...base, SCOPE: "docs", CHECKS: "skipped", MUTATIONS: "skipped", E2E: "skipped", E2E_PR: "skipped" },
    { ...base, SCOPE: "pr-fast", CHECKS: "success", MUTATIONS: "skipped", E2E: "skipped", E2E_PR: "skipped" },
    { ...base, SCOPE: "pr-fast", CHECKS: "success", MUTATIONS: "skipped", E2E: "skipped", E2E_PR: "skipped", WORKER: "true" },
    { ...base, SCOPE: "pr-fast", CHECKS: "success", MUTATIONS: "success", E2E: "skipped", E2E_PR: "skipped", APP_MUTATIONS: "billing" },
    { ...base, SCOPE: "pr-fast", CHECKS: "success", MUTATIONS: "success", E2E: "skipped", E2E_PR: "skipped", MCP_MUTATIONS: "true" },
    { ...base, SCOPE: "pr-fast", CHECKS: "success", MUTATIONS: "success", E2E: "skipped", E2E_PR: "skipped", INFRA_MUTATIONS: "true" },
    { ...base, SCOPE: "pr-specs", CHECKS: "success", MUTATIONS: "skipped", E2E: "skipped", E2E_PR: "success", SPECS: "tests/legal.spec.ts" },
    { ...base, SCOPE: "pr-specs", CHECKS: "success", MUTATIONS: "success", E2E: "skipped", E2E_PR: "success", SPECS: "tests/legal.spec.ts", APP_MUTATIONS: "hayate-live-parity" },
  ]) {
    assert.equal(run(expected), 0, expected.SCOPE);
    for (const event of ["push", "workflow_dispatch"])
      assert.equal(run(expected, event), expected.SCOPE === "full" ? 0 : 1);
    for (const name of ["PLAN", "CHECKS", "MUTATIONS", "E2E", "E2E_PR"] as const) {
      for (const result of ["failure", "cancelled", "skipped", "success", ""]) {
        if (result !== expected[name])
          assert.equal(run({ ...expected, [name]: result }), 1, `${expected.SCOPE} ${name}=${result}`);
      }
    }
  }

  // Verify renders PASS and FAIL dashboards to GITHUB_STEP_SUMMARY (even on gate failure).
  const dir = mkdtempSync(join(tmpdir(), "taka-verify-summary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const summaryPath = join(dir, "summary.md");

  writeFileSync(summaryPath, "");
  assert.equal(run({ ...base, SCOPE: "full" }, "push", summaryPath), 0);
  const passSummary = readFileSync(summaryPath, "utf8");
  assert.match(passSummary, /## 🟢 検証ゲート　PASS/);
  assert.match(passSummary, /\| `CI \/ E2E` \| ✅ 成功 \| 実行（8 分割） \|/);
  assert.match(passSummary, /\| `CI \/ E2E \(PR\)` \| ⏭️ スキップ \| 対象外 \|/);

  writeFileSync(summaryPath, "");
  assert.equal(run({ ...base, SCOPE: "full", E2E: "failure", CHECKS: "cancelled" }, "push", summaryPath), 1);
  const failSummary = readFileSync(summaryPath, "utf8");
  assert.match(failSummary, /## 🔴 検証ゲート　FAIL/);
  assert.match(failSummary, /scope: `full`/);
  assert.match(failSummary, /\| `CI \/ Checks` \| 🚫 中断 \| 実行 \|/);
  assert.match(failSummary, /\| `CI \/ E2E` \| ❌ 失敗 \| 実行（8 分割） \|/);

  writeFileSync(summaryPath, "");
  assert.equal(run({ ...base, SCOPE: "bad | injected" }, "pull_request", summaryPath), 1);
  const badScopeSummary = readFileSync(summaryPath, "utf8");
  assert.match(badScopeSummary, /scope: `unknown`/);
  assert.doesNotMatch(badScopeSummary, /injected/);

  // releasable writes a concise release-ready Summary card.
  writeFileSync(summaryPath, "");
  const releasableRun = spawnSync("bash", ["-e", "-c", flow.jobs.releasable.steps[0].run], {
    env: { GITHUB_SHA: "a1b2c3d".padEnd(40, "0"), GITHUB_STEP_SUMMARY: summaryPath },
    encoding: "utf8",
  });
  assert.equal(releasableRun.status, 0, releasableRun.stderr);
  const releasableSummary = readFileSync(summaryPath, "utf8");
  assert.match(releasableSummary, /## 🚀 リリース可能（`dev` 反映済み）/);
  assert.match(releasableSummary, /`a1b2c3d`/);
});

test("検証済みの配布物だけを復元し、dev と prd は同じ検証済み成果物を再ビルドせず使う", (t) => {
  const { checks, verify, deploy, deploy_prd } = flow.jobs;
  const [pack, upload] = checks.steps.slice(-2);
  assert.equal(checks.steps.at(-3).run, "bash infra/test-preview.sh");
  assert.equal(checks.steps.at(-6).if, "needs.plan.outputs.scope == 'full' || needs.plan.outputs.worker == 'true'");
  assert.equal(checks.steps.at(-5).if, "needs.plan.outputs.scope == 'full' || needs.plan.outputs.worker == 'true'");
  assert.equal(checks.steps.at(-5).run, "bun run --cwd app build:worker && bun run --cwd app test:worker");
  assert.equal(upload.id, "bundle");
  assert.equal(upload.if, "needs.plan.outputs.scope == 'full' && github.event_name != 'pull_request'");
  assert.match(upload.uses, /^actions\/upload-artifact@[0-9a-f]{40}$/);
  assert.equal(upload.with.name, "release-${{ github.sha }}-${{ github.run_attempt }}");
  assert.equal(upload.with["retention-days"], 30);
  assert.equal(pack.id, "pack");
  assert.equal(pack.if, "needs.plan.outputs.scope == 'full'");
  assert.equal(pack.run, "bash infra/ci/bundle.sh pack");
  assert.equal(upload.with.path, "${{ steps.pack.outputs.path }}");
  assert.equal(upload.with["if-no-files-found"], "error");
  assert.equal(checks.outputs.artifact, "${{ steps.bundle.outputs.artifact-id }}");
  assert.equal(verify.outputs.artifact, "${{ needs.checks.outputs.artifact }}");
  for (const job of [deploy, deploy_prd])
    assert.doesNotMatch(JSON.stringify(job.steps), /\bbuild\b|test:worker/);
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

  // prd restores the verified main artifact from the releasable run by run-id + artifact-ids.
  const [prdGuard, prdDownload, prdInstall, prdUnpack] = deploy_prd.steps.slice(4, 8);
  assert.equal(prdGuard.env.ARTIFACT_ID, "${{ needs.release_tag.outputs.artifact }}");
  assert.equal(prdGuard.env.RUN_ID, "${{ needs.release_tag.outputs.run_id }}");
  assert.equal(prdGuard.env.RUN_NUMBER, "${{ needs.release_tag.outputs.run_number }}");
  assert.equal(prdGuard.env.RELEASE_VERSION, "${{ needs.release_tag.outputs.version }}");
  assert.match(prdDownload.uses, /^actions\/download-artifact@[0-9a-f]{40}$/);
  assert.deepEqual(prdDownload.with, {
    "github-token": "${{ github.token }}",
    "run-id": "${{ needs.release_tag.outputs.run_id }}",
    "artifact-ids": "${{ needs.release_tag.outputs.artifact }}",
    "digest-mismatch": "error",
    "merge-multiple": true,
    path: "${{ runner.temp }}",
  });
  assert.equal(prdInstall.if, "vars.TAKA_RELEASE_RECIPIENT != ''");
  assert.equal(prdUnpack.run, "bash infra/ci/bundle.sh restore");
  assert.equal(prdUnpack.env.TAKA_RELEASE_IDENTITY, unpack.env.TAKA_RELEASE_IDENTITY);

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
  const run = (
    cmd: string,
    cwd: string,
    ARTIFACT_ID = "",
    GITHUB_RUN_NUMBER = "19",
    GITHUB_SHA = "a".repeat(40),
    extra: Record<string, string> = {},
  ) =>
    spawnSync("bash", ["-e", "-c", cmd], { cwd, env: {
      PATH: process.env.PATH, RUNNER_TEMP: dir, ARTIFACT_ID,
      GITHUB_ACTIONS: "true", GITHUB_OUTPUT: join(dir, "output"), GITHUB_SHA, GITHUB_RUN_NUMBER,
      ...extra,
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
  // Cross-run restore succeeds when TAKA_RELEASE_RUN_NUMBER matches the main build run number.
  assert.equal(run(unpack.run, dest, "", "999", "a".repeat(40), { TAKA_RELEASE_RUN_NUMBER: "19" }), 0);
  assert.notEqual(run(unpack.run, dest, "", "19", "a".repeat(40), { TAKA_RELEASE_RUN_NUMBER: "20" }), 0);
  for (const file of files) assert.equal(readFileSync(join(dest, file), "utf8"), file);
  const restored = readdirSync(dest, { recursive: true, withFileTypes: true });
  assert.equal(restored.filter(entry => entry.isFile()).length, files.length + 3);
  assert.equal(readFileSync(join(dest, metadata), "utf8"), readFileSync(join(source, metadata), "utf8"));
  rmSync(join(source, files[0]));
  assert.notEqual(run(pack.run, source), 0);
});

test("main はフルテストと dev 反映後に releasable を記録し、prd は SemVer タグ起点でのみ反映する", () => {
  const { verify, deploy, releasable, release_tag, deploy_prd } = flow.jobs;
  assert.ok("pull_request" in flow.on);
  assert.equal(flow.on.workflow_dispatch.inputs.action.default, "preview");
  assert.doesNotMatch(JSON.stringify([verify, releasable, release_tag]), /secrets\./);
  assert.equal(
    flow.jobs.release_head.if.trim().replace(/\s+/g, " "),
    "!cancelled() && needs.verify.result == 'success' && ((github.event_name == 'push' && github.ref == 'refs/heads/main') || (github.event_name == 'workflow_dispatch' && ((inputs.target == 'dev' && github.ref_type == 'branch' && (inputs.action == 'preview' || inputs.action == 'up')) || (inputs.target == 'prd' && github.ref == 'refs/heads/main' && inputs.action == 'preview'))))",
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
    release.env.TAKA_USER_WHITELISTS,
    "${{ env.TARGET == 'dev' && secrets.TAKA_USER_WHITELISTS || '' }}",
  );
  assert.equal(release.env.WHITELIST_IPS, undefined);

  // main push records releasable only after verify + dev deploy succeeded.
  assert.deepEqual(releasable.needs, ["verify", "deploy"]);
  assert.equal(
    releasable.if.trim().replace(/\s+/g, " "),
    "!cancelled() && github.event_name == 'push' && github.ref == 'refs/heads/main' && needs.verify.result == 'success' && needs.deploy.result == 'success' && needs.deploy.outputs.deployed == 'true'",
  );

  // prd deploys only via verified v* SemVer tags (auto-deploy on main is removed).
  assert.doesNotMatch(JSON.stringify(flow), /TAKA_AUTO_DEPLOY_PRD/);
  assert.equal(
    release_tag.if.trim().replace(/\s+/g, " "),
    "(github.event_name == 'push' && github.ref_type == 'tag' && startsWith(github.ref_name, 'v')) || (github.event_name == 'workflow_dispatch' && inputs.target == 'prd' && (inputs.action == 'preview' || inputs.action == 'up') && github.ref_type == 'tag' && startsWith(github.ref_name, 'v'))",
  );
  assert.deepEqual(release_tag.permissions, { contents: "read", checks: "read", actions: "read" });
  assert.equal(release_tag.steps.at(-1).run, "node infra/ci/release-tag.mjs");

  assert.equal(deploy_prd.needs, "release_tag");
  assert.equal(deploy_prd.if, "needs.release_tag.result == 'success'");
  assert.deepEqual(deploy_prd.permissions, { contents: "read", actions: "read" });
  assert.equal(deploy_prd.environment, "prd");
  assert.deepEqual(deploy_prd.env, {
    TARGET: "prd",
    TAKA_RELEASE_RUN_NUMBER: "${{ needs.release_tag.outputs.run_number }}",
    TAKA_RELEASE_VERSION: "${{ needs.release_tag.outputs.version }}",
  });
  assert.equal(deploy_prd.concurrency.group, "taka-prd");
  assert.equal(deploy_prd.concurrency["cancel-in-progress"], false);
  const [latestStep, prdRelease] = deploy_prd.steps.slice(-2);
  assert.equal(latestStep.id, "latest");
  assert.equal(latestStep.run, "node infra/ci/release-tag.mjs --check-latest");
  assert.equal(prdRelease.id, "release");
  assert.equal(prdRelease.if, "steps.latest.outputs.current == 'true'");
  assert.match(prdRelease.run, /release\.sh/);
  assert.doesNotMatch(
    JSON.stringify(deploy_prd.steps.slice(0, -1)).replace("secrets.TAKA_RELEASE_IDENTITY", ""),
    /secrets\./,
  );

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
  assert.equal(
    deploy.if.trim().replace(/\s+/g, " "),
    "!cancelled() && needs.verify.result == 'success' && needs.release_head.result == 'success' && needs.release_head.outputs.current == 'true'",
  );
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

test("verify 配下のジョブは上流の e2e_pr スキップで連鎖スキップされないよう明示的に状態関数を持つ", () => {
  const jobs = flow.jobs as Record<string, { needs?: string | string[]; if?: string }>;
  const ancestors = (name: string, seen = new Set<string>()): Set<string> => {
    const raw = jobs[name]?.needs;
    const deps = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const dep of deps) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      ancestors(dep, seen);
    }
    return seen;
  };
  const statusFn = /\b(?:always|cancelled|failure)\s*\(\s*\)/;
  const downstreamOfVerify = Object.keys(jobs).filter((name) => ancestors(name).has("verify"));
  assert.deepEqual(downstreamOfVerify.sort(), [
    "deploy",
    "releasable",
    "release_failure",
    "release_head",
  ]);
  for (const name of downstreamOfVerify) {
    const cond = (jobs[name].if ?? "").trim();
    assert.match(
      cond,
      statusFn,
      `${name} depends transitively on skipped e2e_pr via verify and must include an explicit status check function`,
    );
  }
  for (const name of ["release_head", "deploy", "releasable"]) {
    const cond = (jobs[name].if ?? "").trim();
    assert.match(cond, /!cancelled\(\)/, `${name} should use !cancelled() to preserve cancellation`);
    assert.match(cond, /needs\.verify\.result == 'success'/, `${name} must require verify to succeed`);
  }
  assert.match((jobs.deploy.if ?? "").trim(), /needs\.release_head\.result == 'success'/);
  assert.match((jobs.releasable.if ?? "").trim(), /needs\.deploy\.result == 'success'/);
});

test("Gemini 疎通は手動かつ prd は main または v* タグに限定し、デプロイと秘密情報を分離する", () => {
  const { gateway_check: check, live_gateway_check: liveCheck, ...others } = flow.jobs;
  assert.deepEqual(flow.on.workflow_dispatch.inputs.action.options, [
    "preview",
    "up",
    "gateway-check",
    "live-gateway-check",
  ]);
  assert.equal(check.if.trim().replace(/\s+/g, " "),
    "github.event_name == 'workflow_dispatch' && inputs.action == 'gateway-check' && ((inputs.target == 'dev' && github.ref_type == 'branch') || (inputs.target == 'prd' && (github.ref == 'refs/heads/main' || (github.ref_type == 'tag' && startsWith(github.ref_name, 'v')))))");
  assert.equal(liveCheck.if.trim().replace(/\s+/g, " "),
    "github.event_name == 'workflow_dispatch' && inputs.action == 'live-gateway-check' && ((inputs.target == 'dev' && github.ref_type == 'branch') || (inputs.target == 'prd' && (github.ref == 'refs/heads/main' || (github.ref_type == 'tag' && startsWith(github.ref_name, 'v')))))");
  for (const [probeJob, script] of [
    [check, "node app/scripts/check-intake-gateway.ts"],
    [liveCheck, "node app/scripts/check-live-gateway.ts"],
  ] as const) {
    assert.equal(probeJob.environment, "${{ inputs.target }}");
    assert.equal(probeJob.steps.length, 3);
    assert.deepEqual(probeJob.steps.slice(0, 2), others.checks.steps.slice(0, 2));
    assert.equal(probeJob.steps[2].run, script);
    assert.deepEqual(probeJob.steps[2].env, {
      TAKA_STAGE: "${{ inputs.target }}",
      CLOUDFLARE_CUSTOM_DOMAIN: "${{ vars.CLOUDFLARE_CUSTOM_DOMAIN }}",
      TAKA_CRON_SECRET: "${{ secrets.TAKA_CRON_SECRET }}",
    });
  }
  assert.doesNotMatch(
    JSON.stringify([others.verify, flow.env, check, liveCheck]),
    /CF_AIG_TOKEN|AI_GATEWAY_TOKEN|GEMINI_API_KEY|CLOUDFLARE_API_TOKEN|PULUMI|R2_SECRET/,
  );
  for (const job of [others.deploy, others.deploy_prd]) {
    assert.equal(job.steps.at(-1).env.GEMINI_API_KEY, "${{ secrets.GEMINI_API_KEY }}");
    assert.equal(job.steps.at(-1).env.AI_GATEWAY_TOKEN, "${{ secrets.AI_GATEWAY_TOKEN }}");
  }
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
  assert.doesNotMatch(equal.summary, /Deployment superseded/);
  assert.match(equal.summary, /## ☁️ Cloudflare 反映完了　`dev`/);
  assert.match(equal.summary, /`aaaaaaa`/);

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
  assert.match(preview.summary, /## 🔎 Cloudflare 差分プレビュー完了　`prd`/);
  const failure = run({ releaseStatus: 21 });
  assert.equal(failure.deployed?.status, 21);
  assert.equal(failure.trace, "up dev\n");
  assert.equal(failure.releaseOutput, "");
  assert.equal(failure.summary, "");

  // deploy_prd writes a concise release summary after release.sh succeeds.
  const prdRelease = flow.jobs.deploy_prd.steps.at(-1);
  for (const [action, expectedHeading] of [
    ["up", /## 🏁 本番反映完了　`v1\.2\.3`/],
    ["preview", /## 🔎 本番差分プレビュー完了　`v1\.2\.3`/],
  ] as const) {
    writeFileSync(summary, "");
    writeFileSync(trace, "");
    const proc = spawnSync("bash", ["-e", "-o", "pipefail", "-c", prdRelease.run], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: dir + ":" + process.env.PATH,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_SHA: current,
        ACTION: action,
        TARGET: "prd",
        TAKA_RELEASE_VERSION: "v1.2.3",
        TRACE: trace,
        RELEASE_STATUS: "0",
      },
    });
    assert.equal(proc.status, 0, proc.stderr);
    const prdSummary = readFileSync(summary, "utf8");
    assert.match(prdSummary, expectedHeading);
    assert.match(prdSummary, /`aaaaaaa`/);
  }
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
if [[ "$1" == up && "$*" != *--target* && "$RESULT" == 4 ]]; then
  echo 'error: cloudflare:index/zeroTrustAccessApplication:ZeroTrustAccessApplication (dev-public-access-app): 403 Forbidden private-detail' >&2
  exit 1
fi
if [[ "$1" == up && "$*" != *--target* && "$RESULT" == 5 ]]; then
  echo 'error: cloudflare:index/accountToken:AccountToken (ai-gateway-live-token): 403 Forbidden private-detail' >&2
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
      TAKA_USER_WHITELISTS: "owner@example.org",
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
    if (result === 4) {
      assert.match(proc.stderr, /::error .*Access: Apps and Policies Edit.*403/);
      assert.doesNotMatch(proc.stderr, /private-detail/);
    }
    if (result === 5) {
      assert.match(proc.stderr, /::error .*Account API Tokens Edit.*403/);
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
  assert.deepEqual(
    run("up", false, 4, id, "dev"),
    [...db, "migrate", up].map((s) => s.replaceAll("prd", "dev")),
  );
  assert.deepEqual(run("up", false, 5), [...db, "migrate", up]);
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

  const badAccess = spawnSync(process.execPath, ["preflight.mjs", "dev"], {
    env: {
      CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      CLOUDFLARE_API_TOKEN: "example-private",
      CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org",
      R2_STATE_BUCKET: "taka-state",
      AWS_ACCESS_KEY_ID: "k",
      AWS_SECRET_ACCESS_KEY: "s",
      PULUMI_CONFIG_PASSPHRASE: "p",
      BETTER_AUTH_SECRET: "a".repeat(32),
      TAKA_CRON_SECRET: "b".repeat(32),
      TAKA_EMAIL_FROM: "noreply@example.org",
      TAKA_USER_WHITELISTS: "secret-bad-address",
    },
    encoding: "utf8",
  });
  assert.equal(badAccess.status, 1);
  assert.match(badAccess.stderr, /::error .*TAKA_USER_WHITELISTS/);
  assert.doesNotMatch(badAccess.stderr, /secret-bad-address/);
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

test("dev は公開画面の Cloudflare Access 保護とアプリ・MCP の通常応答を、prd は通常アクセスを確認する", () => {
  const script = `
    import timers from "node:timers/promises";
    import {syncBuiltinESMExports} from "node:module";
    timers.setTimeout = async () => {};
    syncBuiltinESMExports();
    const devProtected = new Set([
      "/", "/terms", "/privacy", "/tokushoho", "/demo", "/demo.mp4", "/sitemap.xml", "/.well-known/openai-apps-challenge",
    ]);
    globalThis.fetch = async (url, options) => {
      const path = new URL(url).pathname;
      const origin = new URL(url).origin;
      const stage = process.argv[2];
      const mode = process.argv[3];
      console.log(path);
      const devHeaders = stage === "dev" && mode !== "missing-noindex"
        ? { "X-Robots-Tag": "noindex, nofollow" }
        : {};
      if (stage === "dev" && devProtected.has(path)) {
        if (mode === "unprotected") return new Response("leaked", { status: 200 });
        if (mode === "wrong-redirect")
          return new Response(null, { status: 302, headers: { Location: "https://evil.example/cdn-cgi/access/login/taka" } });
        if (mode === "wrong-redirect-path")
          return new Response(null, { status: 302, headers: { Location: "https://team.cloudflareaccess.com/other" } });
        return new Response(null, {
          status: 302,
          headers: { Location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/taka.example.org?kid=1" },
        });
      }
      if (path === "/demo" && stage === "prd") {
        return new Response(mode === "no-player" ? "private-detail" :
          '<video controls><source src="/demo.mp4" type="video/mp4"></video>');
      }
      if (path === "/demo.mp4" && stage === "prd") {
        if (new Headers(options.headers).get("range") !== "bytes=0-15") throw Error("Range");
        return new Response(mode === "broken-video" ? "private-detail" : "0000ftypisom0000", {
          status: mode === "no-seek" ? 200 : 206,
          headers: {"Content-Type":"video/mp4", "Content-Range":"bytes 0-15/1000"},
        });
      }
      if (path === "/mcp") return new Response(null, { status: Number(process.argv[4]), headers: devHeaders });
      if (path.endsWith("oauth-authorization-server")) return Response.json({
        issuer: mode === "wrong-issuer" ? "https://other.example" : origin,
        registration_endpoint: origin + "/oauth/register",
        authorization_response_iss_parameter_supported: true,
        code_challenge_methods_supported: ["S256"]
      }, { headers: devHeaders });
      if (path.endsWith("oauth-protected-resource/mcp")) return Response.json({
        resource: origin + (mode === "wrong-resource" ? "/other" : "/mcp"),
        authorization_servers: [origin]
      }, { headers: { ...devHeaders, "X-TAKA-Release": process.argv[5] === "stale" ? "18:aaaaaaaaaaaaaaaa" :
        process.argv[5] === "wrong" ? "19:bbbbbbbbbbbbbbbb" : "19:aaaaaaaaaaaaaaaa" } });
      if (path === "/api/release")
        return Response.json({
          sequence: process.argv[5] === "stale" ? 18 : 19,
          revision: process.argv[5] === "wrong" ? "bbbbbbbbbbbbbbbb" : "aaaaaaaaaaaaaaaa",
          ...(process.argv[6] ? { version: process.argv[6] } : {}),
        }, { headers: devHeaders });
      if (path === "/" && stage === "prd") {
        return new Response(mode === "old-site" ? "private-detail" :
          '<section id="plugins">codex plugin marketplace add kkyosuke/' +
          (mode === "old-marketplace" ? "taka" : "taka-plugin") +
          '\\ncodex plugin add taka@taka ' + origin + '/mcp</section>');
      }
      return new Response(null, { status: path === "/api/tasks" ? 401 : 200, headers: devHeaders });
    };
    await import("./smoke.mjs");
  `;
  function run(
    stack: string,
    mode: string,
    mcp = 401,
    version = "current",
    servedTag = "",
    extraEnv: Record<string, string> = {},
  ) {
    return spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script, "smoke", stack, mode, String(mcp), version, servedTag],
      {
        encoding: "utf8",
        env: {
          CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org",
          GITHUB_ACTIONS: "true",
          GITHUB_SHA: "a".repeat(40),
          GITHUB_RUN_NUMBER: "19",
          ...extraEnv,
        },
        timeout: 5000,
      },
    );
  }
  const dev = run("dev", "OK");
  assert.equal(dev.status, 0, dev.stderr);
  for (const path of [
    "/",
    "/terms",
    "/privacy",
    "/tokushoho",
    "/sitemap.xml",
    "/.well-known/openai-apps-challenge",
    "/login",
    "/brand/icon.svg",
    "/taka.webmanifest",
    "/demo",
    "/demo.mp4",
    "/api/tasks",
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource/mcp",
    "/mcp",
    "/api/release",
  ]) {
    assert.match(dev.stdout, new RegExp("^" + path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "m"));
  }
  for (const mode of ["unprotected", "wrong-redirect", "wrong-redirect-path"]) {
    const failed = run("dev", mode);
    assert.equal(failed.status, 1, mode);
    assert.match(failed.stderr, /Cloudflare Access login redirect/);
  }
  const missingNoindex = run("dev", "missing-noindex");
  assert.equal(missingNoindex.status, 1);
  assert.match(missingNoindex.stderr, /X-Robots-Tag: noindex, nofollow/);
  assert.equal(run("dev", "OK", 403).status, 1);
  for (const stack of ["dev", "prd"]) {
    for (const version of ["stale", "wrong"]) {
      const stale = run(stack, "OK", 401, version);
      assert.equal(stale.status, 1);
      assert.match(stale.stderr, /current deployment version/);
    }
  }
  const prd = run("prd", "OK");
  assert.equal(prd.status, 0, prd.stderr);
  const taggedPrd = run("prd", "OK", 401, "current", "v0.1.0", {
    GITHUB_RUN_NUMBER: "999",
    TAKA_RELEASE_RUN_NUMBER: "19",
    TAKA_RELEASE_VERSION: "v0.1.0",
  });
  assert.equal(taggedPrd.status, 0, taggedPrd.stderr);
  const wrongTag = run("prd", "OK", 401, "current", "v0.0.9", {
    TAKA_RELEASE_VERSION: "v0.1.0",
  });
  assert.equal(wrongTag.status, 1);
  assert.match(wrongTag.stderr, /current deployment version/);
  const invalidTag = run("prd", "OK", 401, "current", "v0.1.0", {
    TAKA_RELEASE_VERSION: "invalid",
  });
  assert.equal(invalidTag.status, 1);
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

test("infra/index.ts は dev で Access を Worker 反映前に作成し、全環境で runWorkerFirst: false と分離レート制限を使う", async () => {
  const infraIndex = readFileSync("index.ts", "utf8");
  assert.match(infraIndex, /new cf\.ZeroTrustAccessPolicy\(/);
  assert.match(infraIndex, /new cf\.ZeroTrustAccessApplication\(/);
  assert.match(infraIndex, /additionalSecretOutputs:\s*\["includes"\]/);
  assert.match(infraIndex, /runWorkerFirst:\s*false/);
  assert.match(infraIndex, /\.\.\.rateLimitBindings\(app\.ratelimits,\s*cfg\.stage\)/);
  assert.match(infraIndex, /accessApp \? \[accessApp\] : \[\]/);
  assert.doesNotMatch(infraIndex, /WHITELIST_IPS/);

  const { rateLimitBindings } = await import("../config.ts");
  const wrangler = JSON.parse(readFileSync("../app/wrangler.json", "utf8"));
  const devBindings = rateLimitBindings(wrangler.ratelimits, "dev");
  const prdBindings = rateLimitBindings(wrangler.ratelimits, "prd");
  assert.deepEqual(
    devBindings.map((b) => b.name),
    ["AUTH_LIMIT", "WEB_LIMIT", "MCP_LIMIT", "PUSH_TEST_LIMIT", "AI_LIMIT"],
  );
  assert.deepEqual(
    prdBindings.map((b) => b.name),
    ["AUTH_LIMIT", "WEB_LIMIT", "MCP_LIMIT", "PUSH_TEST_LIMIT", "AI_LIMIT"],
  );
  const prdIds = new Set(prdBindings.map((b) => b.namespaceId));
  for (const b of devBindings) {
    assert.equal(prdIds.has(b.namespaceId), false, `dev namespace ${b.namespaceId} must not collide with prd`);
  }
  assert.match(infraIndex, /new cf\.AccountToken\(\s*"ai-gateway-live-token"/);
  assert.match(infraIndex, /dependsOn:\s*\[gateway\],\s*additionalSecretOutputs:\s*\["value"\]/);
  assert.match(infraIndex, /cfg\.aiGatewayToken \?\? managedAiGatewayToken\?\.value/);
  assert.match(infraIndex, /secret\("AI_GATEWAY_TOKEN",\s*liveGatewayToken\)/);
});

