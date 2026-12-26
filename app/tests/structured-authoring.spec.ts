import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.136" } });

test("短い報告を構造化して保存し、スマホの詳細と既存の人の承認を保つ", async ({ page }) => {
  await login(page, "structured-authoring@example.test");
  const origin = new URL(page.url()).origin;
  const author = await registerAgent(page, "報告AI");
  const outsider = await registerAgent(page, "担当外AI");
  const http = new Client({ name: "authoring-http", version: "1" });
  const stdio = new Client({ name: "authoring-stdio", version: "1" });
  const other = new Client({ name: "authoring-outsider", version: "1" });
  const transport = (token: string) => new StreamableHTTPClientTransport(new URL("/mcp", origin), {
    requestInit: { headers: { authorization: "Bearer " + token } },
  });
  try {
    await http.connect(transport(author.token));
    await other.connect(transport(outsider.token));
    await stdio.connect(new StdioClientTransport({
      command: process.execPath,
      args: [resolve("../mcp/src/stdio.ts")],
      env: { TAKA_MCP_URL: origin + "/mcp", TAKA_API_KEY: author.token },
    }));
    const call = async (client: Client, name: string, args: Record<string, unknown>, shouldFail = false) => {
      const result = await client.callTool({ name, arguments: args });
      if (shouldFail) {
        expect(result.isError).toBe(true);
        return result.content;
      }
      expect(result.isError).not.toBe(true);
      expect(JSON.parse((result.content as { text: string }[])[0].text)).toEqual(result.structuredContent);
      return result.structuredContent as { id: string; version: number; latestEventId: string; message: string };
    };
    const brief = { goal: "Android の検索を使いやすくする", work: "検索欄を調整する", done: "ボタンが見切れない" };
    const item = await call(http, "create_task", { title: "Android検索画面", brief }) as { id: string };
    const task_id = item.id;
    const claim = await call(http, "claim_task", { task_id, assigned_only: false }) as { version: number };
    const base = { task_id, version: claim.version, status: "in_progress" };
    const longLegacy = "既存のレポートの本文".repeat(100);
    const legacy = await call(stdio, "report_progress", { ...base, message: longLegacy }) as { version: number; message: string };
    expect(legacy.message).toBe(longLegacy);
    const linked = "https://example.org/pr?x=%2F%2f#Diff";
    const report = { summary: "Android 検索を修正しました", checks: ["ボタンが見切れない"], links: [{ label: "差分", url: linked }], details: "追加で検証した内容" };
    const ready = { task_id, version: legacy.version, status: "waiting_for_input" };
    for (const invalid of [
      { ...report, summary: "👨‍👩‍👧‍👦".repeat(121) },
      { ...report, checks: ["1", "2", "3", "4"] },
      { ...report, links: [{ label: "不許可", url: "http://example.org/" }] },
    ]) await call(http, "report_progress", { ...ready, report: invalid }, true);
    await call(other, "report_progress", { ...ready, report }, true);
    await call(http, "report_progress", { ...ready, report, message: "同時指定" }, true);
    const review = await call(stdio, "report_progress", { ...ready, report }) as { version: number; latestEventId: string };
    expect(review).toMatchObject({ structuredReport: report, structuredBrief: brief, status: "waiting_for_input" });
    await page.goto("/app#tasks/" + task_id);
    const detail = page.locator("#w02");
    await expect(detail.getByText("Android の検索を使いやすくする")).toBeVisible();
    await expect(detail.getByText(report.summary, { exact: true })).toBeVisible();
    await expect(detail.getByText("確認すること", { exact: true })).toBeVisible();
    await expect(detail.getByRole("link", { name: "差分 ↗" })).toHaveAttribute("href", linked);
    await expect(detail.getByRole("link", { name: "差分 ↗" })).toHaveAttribute("target", "_blank");
    const extra = detail.getByText(report.details, { exact: true });
    await expect(extra).toBeHidden();
    await detail.getByText("詳しく見る", { exact: true }).click();
    await expect(extra).toBeVisible();
    const response = await page.request.post("/api/tasks/" + task_id + "/replies", {
      headers: { origin },
      data: { version: review.version, questionId: review.latestEventId, reviewDecision: "approve" },
    });
    expect(response.status()).toBe(200);
    const replied = await call(http, "get_task", { task_id }) as { version: number };
    expect(replied).toMatchObject({ reviewDecision: "approve", structuredReport: null });
    const resume = await call(http, "report_progress", { task_id, version: replied.version, status: "in_progress", message: "承認を確認" }) as { version: number };
    const done = await call(stdio, "complete_task", { task_id, version: resume.version, report });
    expect(done).toMatchObject({ status: "completed", structuredReport: report, structuredBrief: brief });
  } finally {
    await Promise.all([http.close(), stdio.close(), other.close()]);
  }
});

test("修正依頼後の2回目確認で report.links を省略しても PR リンクがスマホ詳細・Todo・完了要約に引き継がれ、空配列で明示解除できる", async ({ page }) => {
  const capture = process.env.CAPTURE_EVIDENCE === "1";
  const evidenceDir = resolve("../docs/pr-evidence/inherit-review-report-links");
  if (capture) {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(evidenceDir, { recursive: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "re-review-links@example.test");
  const origin = new URL(page.url()).origin;
  const author = await registerAgent(page, "レビューAI");
  const http = new Client({ name: "re-review-http", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", origin), {
    requestInit: { headers: { authorization: "Bearer " + author.token } },
  });
  try {
    await http.connect(transport);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await http.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      return result.structuredContent as {
        id: string;
        version: number;
        latestEventId: string;
        message: string;
        structuredReport?: { summary: string; links?: { label: string; url: string }[] } | null;
      };
    };

    const prUrl = "https://github.com/example/taka/pull/407";
    const created = await call("create_task", {
      title: "添付欄1行表示の改善",
      brief: {
        goal: "展開なしでファイルを添付できるようにする",
        work: "ファイルを添付＋右端＋の1行表示に刷新する",
        done: "スマホとPCで確認できる",
      },
    });
    const taskId = created.id;
    const claimed = await call("claim_task", { task_id: taskId, assigned_only: false });

    // Round 1 review with PR link
    const firstReview = await call("report_progress", {
      task_id: taskId,
      version: claimed.version,
      status: "waiting_for_input",
      question_type: "review",
      report: {
        summary: "PR #407 を作成し、「ファイルを添付」＋右端「＋」の1行表示へ刷新しました。",
        checks: ["展開なしで画像選択・送信できること"],
        links: [{ label: "PR #407", url: prUrl }],
        details: "単体テスト・E2E テストを通過しました。",
      },
    });
    expect(firstReview.structuredReport?.links).toEqual([{ label: "PR #407", url: prUrl }]);

    // Human requests changes ("コンフリクト")
    const reqChanges = await page.request.post("/api/tasks/" + taskId + "/replies", {
      headers: { origin },
      data: {
        version: firstReview.version,
        questionId: firstReview.latestEventId,
        reviewDecision: "request_changes",
        message: "コンフリクト",
      },
    });
    expect(reqChanges.status()).toBe(200);
    const afterReqChanges = await call("get_task", { task_id: taskId });

    // AI resumes and submits 2nd review WITHOUT links
    const resumed = await call("report_progress", {
      task_id: taskId,
      version: afterReqChanges.version,
      status: "in_progress",
      message: "PR #407 を最新 main へリベースしコンフリクトを解消しました",
    });
    const secondReview = await call("report_progress", {
      task_id: taskId,
      version: resumed.version,
      status: "waiting_for_input",
      question_type: "review",
      report: {
        summary: "PR #407 を最新 main へリベースしコンフリクトを解消しました。",
        checks: ["lint / typecheck 成功を確認", "GitHub 上でマージ可能を確認済み"],
      },
    });
    expect(secondReview.structuredReport?.links).toEqual([{ label: "PR #407", url: prUrl }]);

    // Mobile 390x844 Todo card shows PR #407 directly on the card without expanding collapsed history
    await page.goto("/app#todo");
    await page.reload();
    const todoCard = page.locator("#cards .card").first();
    await expect(todoCard.getByText("添付欄1行表示の改善")).toBeVisible();
    const todoPrLink = todoCard.locator(`a[href="${prUrl}"]`).first();
    await expect(todoPrLink).toBeVisible();
    if (capture) {
      await page.screenshot({ path: resolve(evidenceDir, "mobile-390-todo-second-review.png") });
    }

    // Mobile 390x844 Task Detail shows PR #407 inside the 2nd confirmation request bubble
    await page.goto("/app#tasks/" + taskId);
    const detail = page.locator("#w02");
    const askBubbles = detail.locator(".w-message.w-ask");
    await expect(askBubbles).toHaveCount(2);
    const secondBubble = askBubbles.nth(1);
    await expect(secondBubble.getByText("コンフリクトを解消しました", { exact: false })).toBeVisible();
    const secondPrLink = secondBubble.getByRole("link", { name: "PR #407 ↗" });
    await expect(secondPrLink).toBeVisible();
    await expect(secondPrLink).toHaveAttribute("href", prUrl);
    if (capture) {
      await secondBubble.scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(evidenceDir, "mobile-390-detail-second-review.png") });
    }

    // Human approves 2nd review -> AI completes directly -> Completed summary preserves PR #407
    const approved = await page.request.post("/api/tasks/" + taskId + "/replies", {
      headers: { origin },
      data: {
        version: secondReview.version,
        questionId: secondReview.latestEventId,
        reviewDecision: "approve",
        message: "承認",
      },
    });
    expect(approved.status()).toBe(200);
    const afterApprove = await call("get_task", { task_id: taskId });
    const completed = await call("complete_task", {
      task_id: taskId,
      version: afterApprove.version,
      summary: "承認を確認して完了しました",
    });
    expect(completed.structuredReport?.links).toEqual([{ label: "PR #407", url: prUrl }]);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/app#tasks/" + taskId);
    await page.reload();
    const summarySection = detail.locator(".w-summary");
    const completedPrLink = summarySection.getByRole("link", { name: "PR #407 ↗" });
    await expect(completedPrLink).toBeVisible();
    await expect(completedPrLink).toHaveAttribute("href", prUrl);
    if (capture) {
      await page.screenshot({ path: resolve(evidenceDir, "desktop-1280-detail-completed.png") });
    }

    // Verify explicit links: [] clears links on a subsequent review round
    const clearedTask = await call("create_task", { title: "リンク明示解除の確認" });
    const cClaimed = await call("claim_task", { task_id: clearedTask.id, assigned_only: false });
    const c1 = await call("report_progress", {
      task_id: clearedTask.id,
      version: cClaimed.version,
      status: "waiting_for_input",
      question_type: "review",
      report: { summary: "初回確認", links: [{ label: "PR #407", url: prUrl }] },
    });
    const cReply = await page.request.post("/api/tasks/" + clearedTask.id + "/replies", {
      headers: { origin },
      data: {
        version: c1.version,
        questionId: c1.latestEventId,
        reviewDecision: "request_changes",
        message: "リンクなしで再提出してください",
      },
    });
    expect(cReply.status()).toBe(200);
    const cAfterReply = await call("get_task", { task_id: clearedTask.id });
    const cResumed = await call("report_progress", {
      task_id: clearedTask.id,
      version: cAfterReply.version,
      status: "in_progress",
      message: "再開",
    });
    const c2 = await call("report_progress", {
      task_id: clearedTask.id,
      version: cResumed.version,
      status: "waiting_for_input",
      question_type: "review",
      report: { summary: "リンクを外して再確認", links: [] },
    });
    expect(c2.structuredReport?.links).toEqual([]);
    await page.goto("/app#tasks/" + clearedTask.id);
    await page.reload();
    const clearedSecondBubble = page.locator("#w02 .w-message.w-ask").nth(1);
    await expect(clearedSecondBubble.getByText("リンクを外して再確認")).toBeVisible();
    await expect(clearedSecondBubble.locator("a")).toHaveCount(0);
  } finally {
    await http.close();
  }
});
