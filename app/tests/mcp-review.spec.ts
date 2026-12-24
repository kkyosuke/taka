import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.77" } });

test("両方の MCP 接続に確認待ちの運用を案内し、人の承認後に完了する", async ({
  page,
}) => {
  await login(page, "mcp-review@example.test");
  const mcpUrl = new URL("/mcp", page.url());
  const { token } = await registerAgent(page, "レビュー担当");
  const http = new Client({ name: "review-http", version: "1" });
  const stdio = new Client({ name: "review-stdio", version: "1" });
  try {
    await http.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { Authorization: "Bearer " + token } },
      }),
    );
    await stdio.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("../mcp/src/stdio.ts")],
        env: { TAKA_MCP_URL: mcpUrl.href, TAKA_API_KEY: token },
      }),
    );
    expect(http.getInstructions()).toContain("人と AI の共有タスクボード");
    expect(http.getInstructions()).toContain("status=waiting_for_input");
    expect(http.getInstructions()).toMatch(/明示的な承認があった場合だけ.*complete_task/);
    expect(stdio.getInstructions()).toBe(http.getInstructions());

    async function call(
      client: Client,
      name: string,
      args: Record<string, unknown>,
    ) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      return result.structuredContent as { id: string; version: number };
    }

    const { id: task_id } = await call(http, "create_task", {
      title: "成果の確認",
    });
    const assigned = await call(stdio, "claim_task", { task_id, assigned_only: false });
    const review = "修正しました。E2E 成功。差分をご確認ください。";
    const requested = await call(stdio, "report_progress", {
      task_id,
      version: assigned.version,
      message: review,
      status: "waiting_for_input",
    });
    expect(requested).toMatchObject({ status: "waiting_for_input" });
    const premature = await stdio.callTool({
      name: "complete_task",
      arguments: { task_id, version: requested.version, summary: "未確認" },
    });
    expect(premature.isError).toBe(true);

    await page.reload();
    await expect(page.locator("#cards .deck")).toContainText(review);
    await page.locator("#cards textarea").fill("成果を確認しました。完了で大丈夫です。");
    await page.getByRole("button", { name: "送信", exact: true }).click();
    await expect(page.getByRole("heading", { name: /お疲れさま.*0件/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /返信履歴|返信済み/ })).toHaveCount(0);
    const replied = await call(stdio, "get_task", { task_id });
    expect(replied).toMatchObject({
      latestKind: "reply",
      status: "waiting_for_input",
      message: "成果を確認しました。完了で大丈夫です。",
    });
    const resumed = await call(stdio, "report_progress", {
      task_id,
      version: replied.version,
      status: "in_progress",
      message: "確認を受け、承認内容を記録します。",
    });
    expect(resumed).toMatchObject({ latestKind: "resume", status: "in_progress" });
    expect(
      await call(stdio, "complete_task", {
        task_id,
        version: resumed.version,
        summary: "成果を確認済み。E2E 成功。",
        artifact_url: "https://example.org/review",
      }),
    ).toMatchObject({ status: "completed" });
  } finally {
    await Promise.all([http.close(), stdio.close()]);
  }
});
