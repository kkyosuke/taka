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
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { parse } from "yaml";

test("main の dev 反映成功後だけ本番に自動反映し、停止時も手動実行を維持する", () => {
  const flow = parse(readFileSync("../.github/workflows/ci.yml", "utf8"));
  const { verify, deploy } = flow.jobs;
  assert.ok("pull_request" in flow.on);
  assert.equal(flow.on.workflow_dispatch.inputs.action.default, "preview");
  assert.doesNotMatch(JSON.stringify(verify), /secrets\./);
  assert.equal(
    deploy.if.trim().replace(/\s+/g, " "),
    "(github.event_name == 'push' && github.ref == 'refs/heads/main') || (github.event_name == 'workflow_dispatch' && ((inputs.target == 'dev' && github.ref_type == 'branch') || (inputs.target == 'prd' && github.ref == 'refs/heads/main')))",
  );
  assert.deepEqual(flow.on.push.branches, ["main"]);
  const target = "${{ github.event_name == 'push' && 'dev' || inputs.target }}";
  assert.equal(deploy.environment, target);
  const release = deploy.steps.at(-1);
  assert.equal(deploy.env.TARGET, target);
  assert.equal(
    release.env.WHITELIST_IPS,
    "${{ env.TARGET == 'dev' && secrets.WHITELIST_IPS || '' }}",
  );
  const prod = flow.jobs.deploy_prd;
  assert.equal(prod.needs, "deploy");
  assert.equal(
    prod.if.trim().replace(/\s+/g, " "),
    "github.event_name == 'push' && github.ref == 'refs/heads/main' && needs.deploy.result == 'success' && (vars.TAKA_AUTO_DEPLOY_PRD == '' || vars.TAKA_AUTO_DEPLOY_PRD == 'true')",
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
  assert.match(deploy.steps.at(-2).run, /GITHUB_SHA/);
  assert.equal(flow.on.workflow_dispatch.inputs.target.default, "dev");
  assert.deepEqual(flow.on.workflow_dispatch.inputs.target.options, [
    "dev",
    "prd",
  ]);
  assert.equal(deploy.concurrency.group, "taka-" + target);
  assert.equal(deploy.needs, "verify");
  assert.equal(deploy.concurrency["cancel-in-progress"], false);
  assert.doesNotMatch(JSON.stringify(deploy.steps.slice(0, -1)), /secrets\./);
  assert.match(deploy.steps.at(-1).run, /release.sh/);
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
      " --target urn:pulumi:prd::taka::cloudflare:index/d1Database:D1Database::taka-db",
    "stack output databaseId --stack prd",
  ];
  assert.deepEqual(run("preview", true), preview);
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
    globalThis.fetch = async url => {
      const path = new URL(url).pathname;
      console.log(path);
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
      });
      if (path === "/" && process.argv[2] === "prd") {
        return new Response(process.argv[3] === "old-site" ? "private-detail" :
          '<section id="plugins">codex plugin add taka@taka ' + origin + '/mcp</section>');
      }
      if (process.argv[2] !== "dev") return new Response(null, {status:path === "/api/tasks" ? 401 : 200});
      if (process.argv[3] === "unprotected") return new Response(null);
      return Response.json({code:process.argv[3]}, {status:403});
    };
    await import("./smoke.mjs");
  `;
  function run(stack: string, code: string, mcp = 401) {
    return spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script, "smoke", stack, code, String(mcp)],
      {
        encoding: "utf8",
        env: { CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org" },
        timeout: 5000,
      },
    );
  }
  const dev = run("dev", "IP_NOT_ALLOWED");
  assert.equal(dev.status, 0, dev.stderr);
  assert.match(dev.stdout, /brand\/icon.svg/);
  assert.match(dev.stdout, /oauth-authorization-server/);
  assert.equal(run("dev", "FORBIDDEN").status, 1);
  assert.equal(run("dev", "unprotected").status, 1);
  assert.equal(run("dev", "IP_NOT_ALLOWED", 403).status, 1);
  const prd = run("prd", "OK");
  assert.equal(prd.status, 0, prd.stderr);
  for (const issue of ["old-site", "wrong-issuer", "wrong-resource"]) {
    const failed = run("prd", issue);
    assert.equal(failed.status, 1, issue);
    assert.match(failed.stderr, /with plugin configuration/);
    assert.doesNotMatch(failed.stderr, /private-detail/);
  }
});
