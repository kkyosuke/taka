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
