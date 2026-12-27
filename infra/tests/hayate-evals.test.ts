import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const workflow = parse(readFileSync("../.github/workflows/hayate-evals.yml", "utf8"));
const job = workflow.jobs.evaluate;

test("Gemini は main 宛ての AI 関連 PR のみ。画面や文書だけの変更で実行しない", () => {
  assert.deepEqual(Object.keys(workflow.on), ["pull_request"]);
  const trigger = workflow.on.pull_request;
  assert.deepEqual(trigger.branches, ["main"]);
  assert.deepEqual(trigger.types, ["opened", "synchronize", "reopened", "ready_for_review"]);
  const matches = (file: string) => trigger.paths.some((path: string) => matchesGlob(file, path));
  for (const file of [
    "app/src/server/tasks/ask.ts", "app/src/server/tasks/hayate-tools.ts",
    "app/src/server/tasks/hayate-prompt.ts", "app/src/server/tasks/hayate-contexts.ts",
    "app/src/server/tasks/hayate-images.ts", "app/src/server/ai-usage.ts",
    "app/src/server/ai-limit.ts", "app/src/server/intake-runner/gemini-gateway.ts",
    "app/src/server/live/session.ts", "app/src/shared/hayate-groups.ts",
    "app/scripts/ai-eval/cases.ts", "app/public/live/hayate.js",
    "app/public/live/hayate-quick.js", "app/public/live/hayate-live.js",
    "mcp/src/reply-options.ts", "mcp/src/instruction-hooks.ts",
  ]) assert.ok(matches(file), file);
  for (const file of ["app/public/live/hayate.css", "docs/requirements.md", "app/tests/db/tasks.test.ts"])
    assert.ok(!matches(file), file);
  assert.equal(workflow.concurrency["cancel-in-progress"], true);
  assert.match(workflow.concurrency.group, /pull_request\.number/);
});

test("評価ジョブは同一リポジトリの信頼済み PR に限定し、評価実行時だけ ci の鍵を渡す", () => {
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(workflow.jobs), ["evaluate"]);
  assert.deepEqual(job.if.trim().split(/\s*&&\s*/), [
    "!github.event.pull_request.draft",
    "github.event.pull_request.head.repo.full_name == github.repository",
    "github.event.pull_request.user.type == 'User'",
    "github.event.sender.type == 'User'",
    'contains(fromJSON(\'["OWNER","MEMBER","COLLABORATOR"]\'), github.event.pull_request.author_association)',
  ]);
  assert.equal(job.environment, "ci");
  assert.ok(job["timeout-minutes"] <= 10);
  assert.equal(job.steps[0].with["persist-credentials"], false);
  assert.equal(job.steps.at(-2).run, "bun install --frozen-lockfile --ignore-scripts");
  const evaluate = job.steps.at(-1);
  assert.equal(evaluate["working-directory"], "app");
  assert.equal(evaluate.run, "node scripts/ai-eval/run.ts");
  assert.deepEqual(evaluate.env, { GEMINI_API_KEY: "${{ secrets.GEMINI_API_KEY }}" });
  const yaml = JSON.stringify(workflow);
  assert.equal(yaml.match(/secrets\./g)?.length, 1);
  assert.doesNotMatch(yaml, /deploy|wrangler|pulumi|CLOUDFLARE|TAKA_CRON_SECRET/i);
});
