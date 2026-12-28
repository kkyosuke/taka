import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const workflow = parse(readFileSync("../.github/workflows/ios-simulator.yml", "utf8"));
const job = workflow.jobs.simulator_smoke;

test("iOS Simulator スモークは UI/iOS 関連の PR・main push と手動実行に対応し文書だけの変更では走らない", () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), ["pull_request", "push", "workflow_dispatch"]);
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.deepEqual(workflow.on.pull_request.branches, ["main"]);

  for (const trigger of [workflow.on.push, workflow.on.pull_request]) {
    const matches = (file: string) => trigger.paths.some((pattern: string) => matchesGlob(file, pattern));
    for (const file of [
      ".github/workflows/ios-simulator.yml",
      "app/scripts/ios-simulator-smoke.ts",
      "app/public/live/viewport-zoom-lock.js",
      "app/public/taka.webmanifest",
      "docs/mockups/app.css",
      "app/src/app/login/page.tsx",
      "app/src/ui/board-choice.tsx",
      "app/src/shared/home-screen.ts",
    ]) {
      assert.ok(matches(file), file);
    }
    for (const file of ["docs/requirements.md", "mcp/src/server.ts", "cron/src/index.ts"]) {
      assert.ok(!matches(file), file);
    }
  }
  assert.equal(workflow.concurrency["cancel-in-progress"], true);
});

test("iOS Simulator スモークは秘密情報なしで macos-15 上の SafariDriver と実 MobileSafari を検証する", () => {
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(workflow.jobs), ["simulator_smoke"]);
  assert.equal(job["runs-on"], "macos-15");
  assert.equal(job.environment, undefined);
  assert.ok(job["timeout-minutes"] <= 30);
  for (const step of job.steps as Array<{ uses?: string }>) {
    if (step.uses) assert.match(step.uses, /@[0-9a-f]{40}$/, step.uses);
  }
  assert.equal(job.steps[0].with["persist-credentials"], false);
  const enableStep = job.steps.find((s: { run?: string }) => s.run?.includes("safaridriver --enable"));
  assert.ok(enableStep);
  const smokeStep = job.steps.at(-1);
  assert.equal(smokeStep.run, "bun run test:ios:simulator");
  assert.equal(smokeStep.env.TAKA_IOS_SIMULATOR_DEVICE, "${{ inputs.device || '' }}");
  const serialized = JSON.stringify(workflow);
  assert.doesNotMatch(serialized, /secrets\./);
  assert.doesNotMatch(serialized, /deploy|wrangler|pulumi|CLOUDFLARE/i);
});
