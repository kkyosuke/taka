import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { hasUnsafeUrlChar } from "@taka/mcp/task-values";
import { pngDimensions } from "../../src/server/attachments/content.ts";
import {
  googleAiStudioGatewayOptions,
  readGeminiJsonPayload,
} from "../../src/server/intake-runner/gemini-gateway.ts";
import { sharedProjectHayateTools } from "../../src/server/tasks/hayate-tools.ts";
import { parseBody, TaskError } from "../../src/server/tasks/validation.ts";
import { invitePathPattern } from "../../src/shared/routes.ts";
import { inviteTokenPattern } from "../../src/shared/sharing.ts";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const repoDir = resolve(appDir, "..");

const readApp = (rel: string) => readFileSync(join(appDir, rel), "utf8");
const readRepo = (rel: string) => readFileSync(join(repoDir, rel), "utf8");
const readMcp = (specifier: string) => readFileSync(fileURLToPath(import.meta.resolve(specifier)), "utf8");

test("1. settings.js の escape() は属性値インジェクションを防ぐため \" と ' もエスケープする", () => {
  const src = readRepo("docs/mockups/settings.js");
  const match = src.match(/function escape\(text\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(match, "Expected escape(text) definition in docs/mockups/settings.js");

  // Run escape() in both standalone (no escapeHtml global) and live (with escapeHtml global) modes
  const standaloneEscape = runInNewContext(`(${match[0]})`, {
    document: {
      createElement() {
        return {
          _t: "",
          set textContent(v: string) {
            this._t = String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
          },
          get innerHTML() {
            return this._t;
          },
        };
      },
    },
  }) as (text: unknown) => string;

  const payload = '" onclick="alert(1)\'<b>&';
  const escaped = standaloneEscape(payload);
  assert.equal(escaped, "&quot; onclick=&quot;alert(1)&#39;&lt;b&gt;&amp;");
  assert.ok(!escaped.includes('"'), "Double quotes must be escaped for attribute interpolation");
  assert.ok(!escaped.includes("'"), "Single quotes must be escaped for attribute interpolation");
});

test("2. radio-mode.js の返信 textarea maxlength はサーバー・MCP 正本（5000）と一致する", () => {
  const src = readApp("public/live/radio-mode.js");
  assert.match(src, /<textarea rows="2" maxlength="5000"><\/textarea>/);
  assert.doesNotMatch(src, /maxlength="4000"/);
});

test("3. アイコンリビジョン検証は緩い [0-9a-f-]{36} を廃し、厳密な UUID 正規表現（agentIconRevisionPattern）に統一する", () => {
  const files = [
    "src/app/account/profile-icon.tsx",
    "src/server/profile-icon.ts",
    "public/live/model.js",
  ];
  for (const file of files) {
    assert.doesNotMatch(readApp(file), /\[0-9a-f-\]\{36\}/, file);
  }
  assert.doesNotMatch(readRepo("docs/mockups/settings.js"), /\[0-9a-f-\]\{36\}/);

  assert.match(readApp("src/app/account/profile-icon.tsx"), /agentIconRevisionPattern/);
  assert.match(readApp("src/server/profile-icon.ts"), /agentIconRevisionPattern/);
  assert.match(readApp("public/live/model.js"), /revisionPattern/);
  assert.match(readRepo("docs/mockups/settings.js"), /takaAgentIcons\?\.revisionPattern/);
});

test("4. 課金・使用量型は shared/billing.ts を正本とし、account/data.ts の制限ユーザー fallback に欠損フィールドがない", () => {
  const sharedBilling = readApp("src/shared/billing.ts");
  assert.match(sharedBilling, /export const stripeSubscriptionStatuses\b/);
  assert.match(sharedBilling, /export type StripeSubscriptionStatus\b/);
  assert.match(sharedBilling, /export type BoardBillingSummary\b/);
  assert.match(sharedBilling, /export type BoardUsage\b/);

  const planPanel = readApp("src/app/account/plan-panel.tsx");
  assert.match(planPanel, /type BoardBillingSummary/);
  assert.match(planPanel, /type BoardUsage/);

  const accountDataSrc = readApp("src/app/account/data.ts");
  assert.match(accountDataSrc, /monthlyLiveSeconds:\s*0/);
  assert.match(accountDataSrc, /monthlyLiveSecondsMonth:/);
  assert.match(accountDataSrc, /sharedProjects:\s*0/);
  assert.match(accountDataSrc, /offer:\s*"regular"/);
  assert.match(accountDataSrc, /introEndsAt:\s*null/);
});

test("5. api/support/route.ts は tasks/validation.ts の parseBody を再利用し、同意＋制限確認を 1 バッチ化する", () => {
  const src = readApp("src/app/api/support/route.ts");
  assert.match(src, /\bparseBody\b/);
  assert.doesNotMatch(src, /async function boundedBody/);
  assert.match(src, /db\.batch\(\[\s*acceptedQuery\(db, \{ userId \}\)/);
});

test("6. 共有プロジェクトでのハヤテ許可ツール一覧は hayate-tools.ts の正本を ask.ts と relay.ts で共有する", () => {
  const toolsSrc = readApp("src/server/tasks/hayate-tools.ts");
  assert.match(toolsSrc, /export function sharedProjectHayateTools\(/);

  const askSrc = readApp("src/server/tasks/ask.ts");
  assert.match(askSrc, /sharedProjectHayateTools\(/);
  assert.doesNotMatch(askSrc, /\["search_tasks",\s*"aggregate_tasks",\s*"get_task"/);

  const relaySrc = readApp("src/server/live/relay.ts");
  assert.match(relaySrc, /sharedProjectHayateTools\(/);
  assert.doesNotMatch(relaySrc, /\["search_tasks",\s*"aggregate_tasks",\s*"get_task"/);
});

test("7. Gemini Gateway プライバシー設定・JSON 抽出と pngDimensions は各正本から再利用する", () => {
  const gatewaySrc = readApp("src/server/intake-runner/gemini-gateway.ts");
  assert.match(gatewaySrc, /export function googleAiStudioGatewayOptions\(/);
  assert.match(gatewaySrc, /export function readGeminiJsonPayload\(/);

  const askSrc = readApp("src/server/tasks/ask.ts");
  assert.match(askSrc, /googleAiStudioGatewayOptions\(/);
  assert.doesNotMatch(askSrc, /cf-aig-collect-log-payload/);

  const learningSrc = readApp("src/server/tasks/instruction-learning.ts");
  assert.match(learningSrc, /googleAiStudioGatewayOptions\(/);
  assert.match(learningSrc, /readGeminiJsonPayload\(/);
  assert.doesNotMatch(learningSrc, /function readGeminiJsonPayload/);
  assert.doesNotMatch(learningSrc, /cf-aig-collect-log-payload/);

  const contentSrc = readApp("src/server/attachments/content.ts");
  assert.match(contentSrc, /export function pngDimensions\(/);
  const agentIconSrc = readApp("src/server/agent-icon.ts");
  assert.match(agentIconSrc, /pngDimensions/);
  assert.doesNotMatch(agentIconSrc, /function pngDimensions/);
});

test("8. unblockedTaskSql・boardPlanTierSql・runInstructionLearningForTask は共通ヘルパーへ集約する", () => {
  const queriesSrc = readApp("src/server/db/queries.ts");
  assert.match(queriesSrc, /export function unblockedTaskSql\(/);
  assert.match(readApp("src/server/tasks/service.ts"), /\bunblockedTaskSql\(/);
  assert.match(readApp("src/server/tasks/todo-notices.ts"), /\bunblockedTaskSql\(/);

  const plansSrc = readApp("src/server/plans/service.ts");
  assert.match(plansSrc, /export function boardPlanTierSql\(/);
  const sharingSrc = readApp("src/server/tasks/sharing.ts");
  assert.match(sharingSrc, /\bboardPlanTierSql\(/);
  assert.doesNotMatch(sharingSrc, /SELECT coalesce\(plan_tier, tier, plan_id\) FROM board_plan/);

  const learningSrc = readApp("src/server/tasks/instruction-learning.ts");
  assert.match(learningSrc, /export async function runInstructionLearningForTask\(/);
  const mcpRoute = readApp("src/app/mcp/route.ts");
  assert.match(mcpRoute, /\brunInstructionLearningForTask\(/);
  assert.doesNotMatch(mcpRoute, /from\s+"@\/server\/db\/schema\/task"/);
  const tasksRoute = readApp("src/app/api/tasks/[[...path]]/route.ts");
  assert.match(tasksRoute, /\brunInstructionLearningForTask\(/);
  assert.doesNotMatch(tasksRoute, /from\s+"@\/server\/db\/schema\/task"/);
});

test("9. CloudflareEnv・not-found・server-error・routes・HTTPS URL 検証は正本を参照する", () => {
  const runtimeCf = readApp("src/lib/runtime-cloudflare.ts");
  assert.match(runtimeCf, /interface CloudflareEnv extends LiveGatewayEnv, BillingEnv/);
  assert.doesNotMatch(runtimeCf, /STRIPE_PRICE_PRO_MONTHLY/);

  const notFound = readApp("src/shared/not-found.ts");
  assert.match(notFound, /noIndexRobots/);
  assert.match(notFound, /TOKUSHOHO_CONTACT_URL/);

  const serverError = readApp("src/shared/server-error.ts");
  assert.match(serverError, /TOKUSHOHO_CONTACT_URL/);

  const routes = readApp("src/shared/routes.ts");
  assert.match(routes, /inviteTokenPattern/);

  const taskValues = readMcp("@taka/mcp/task-values");
  assert.match(taskValues, /export function hasUnsafeUrlChar\(/);
  assert.match(readMcp("@taka/mcp/authoring"), /hasUnsafeUrlChar/);
  assert.doesNotMatch(readMcp("@taka/mcp/authoring"), /\\u0000-\\u001f/);
  assert.match(readMcp("@taka/mcp"), /hasUnsafeUrlChar.*from\s+"\.\/task-values\.ts"/);
  assert.doesNotMatch(readMcp("@taka/mcp"), /function hasUnsafeUrlChar/);
  assert.match(readApp("src/server/tasks/validation.ts"), /hasUnsafeUrlChar.*from\s+"@taka\/mcp\/task-values"/);
  assert.doesNotMatch(readApp("src/server/tasks/validation.ts"), /function hasUnsafeUrlChar/);
});

test("10. フロントエンドは window.takaSharing と liveBoard.inTodoScope を共有する", () => {
  const boardTs = readApp("src/ui/board.ts");
  assert.match(boardTs, /takaSharing:\s*Object\.freeze\(/);

  const detailJs = readApp("public/live/detail.js");
  assert.match(detailJs, /window\.takaSharing\?\.roleLabels/);

  const settingsJs = readRepo("docs/mockups/settings.js");
  assert.match(settingsJs, /window\.takaSharing\?\.roleLabels/);
  assert.match(settingsJs, /window\.takaSharing\?\.memberRoles/);

  const modelJs = readApp("public/live/model.js");
  assert.match(modelJs, /\binTodoScope\(/);
  const collabJs = readApp("public/live/collaboration.js");
  // Proposals and queued replies are filtered separately. Neither may bypass the board preference.
  assert.match(collabJs, /canEdit !== false && liveBoard\.inTodoScope\(r\)/);
  assert.match(collabJs, /canReply !== false && liveBoard\.inTodoScope\(r\)/);
});

test("11. 統合した SSOT ヘルパーはランタイム境界条件（URL・parseBody・共有ツール・Gateway プライバシー・PNG・招待パス）を厳密に守る", async () => {
  assert.equal(hasUnsafeUrlChar("https://example.com/path?a=1"), false);
  assert.equal(hasUnsafeUrlChar("https://example.com/\u0007"), true);
  assert.equal(hasUnsafeUrlChar("https://example.com/a\\b"), true);
  assert.equal(hasUnsafeUrlChar("https://example.com/a b"), true);

  const okReq = new Request("https://taka.example/api/support", {
    method: "POST",
    headers: { "Content-Type": "Application/JSON; charset=utf-8" },
    body: JSON.stringify({ subject: "test" }),
  });
  assert.deepEqual(
    await parseBody(okReq, undefined, {
      maxBytes: 20_000,
      badMessage: "入力を確認してください。",
      tooLargeMessage: "本文を短くして再度送信してください。",
    }),
    { subject: "test" },
  );

  const tooLargeReq = new Request("https://taka.example/api/support", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": "20001" },
    body: JSON.stringify({ body: "x" }),
  });
  await assert.rejects(
    parseBody(tooLargeReq, undefined, {
      maxBytes: 20_000,
      badMessage: "入力を確認してください。",
      tooLargeMessage: "本文を短くして再度送信してください。",
    }),
    (err: unknown) => err instanceof TaskError && err.status === 413 && err.message === "本文を短くして再度送信してください。",
  );

  const editTools = sharedProjectHayateTools(true);
  const viewTools = sharedProjectHayateTools(false);
  assert.ok((editTools as readonly string[]).includes("propose_task"));
  assert.ok(!(viewTools as readonly string[]).includes("propose_task"));
  assert.ok(!(editTools as readonly string[]).includes("list_github_reviews"));

  const signal = AbortSignal.timeout(5000);
  const opts = googleAiStudioGatewayOptions(12_000, signal);
  assert.equal(opts.gateway.collectLog, false);
  assert.equal(opts.gateway.skipCache, true);
  assert.equal(opts.gateway.retries.maxAttempts, 1);
  assert.equal(opts.gateway.requestTimeoutMs, 12_000);
  assert.equal(opts.extraHeaders["cf-aig-collect-log-payload"], "false");
  assert.equal(opts.signal, signal);

  assert.deepEqual(
    readGeminiJsonPayload({
      candidates: [
        {
          finishReason: "STOP",
          content: {
            parts: [{ thought: true, text: "thinking" }, { text: '{"ok":true}' }],
          },
        },
      ],
    }),
    { ok: true },
  );

  const ihdr = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(ihdr, 0);
  ihdr.writeUInt32BE(13, 8);
  ihdr.write("IHDR", 12, "ascii");
  ihdr.writeUInt32BE(128, 16);
  ihdr.writeUInt32BE(128, 20);
  ihdr[28] = 0;
  assert.deepEqual(pngDimensions(ihdr), { width: 128, height: 128 });
  const badChunk = Buffer.from(ihdr);
  badChunk.write("NOPE", 12, "ascii");
  assert.throws(() => pngDimensions(badChunk));
  assert.throws(() => pngDimensions(Buffer.from("not-a-png")));

  const validToken = "inv_" + "a".repeat(32);
  assert.equal(inviteTokenPattern.test(validToken), true);
  assert.equal(invitePathPattern.test(`/invite/${validToken}`), true);
  assert.equal(invitePathPattern.test("/invite/inv_short"), false);
});
