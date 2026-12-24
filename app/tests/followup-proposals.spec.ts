import { expect, test } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.197" } });

for (const [label, width] of [["スマホ", 320], ["PC", 1280]] as const) {
  test(label + "：元タスクの明示承認だけがフォローアップを作成する", async ({ page }) => {
    await page.setViewportSize({ width, height: 840 });
    await login(page, "followup-" + width + "@example.test");
    const actor = await registerAgent(page, "提案係");
    const api = agentClient(page, actor.token);
    const source = await api("", { title: "フォローアップの元タスク" }, 201);
    const path = "/" + source.id;
    await api(path + "/claim", { assignedOnly: false });
    const client = new Client({ name: "taka-test", version: "1" });
    const url = new URL("/mcp", page.url());
    const transport = width === 320
      ? new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: "Bearer " + actor.token } } })
      : new StdioClientTransport({ command: process.execPath, args: [resolve("../mcp/src/stdio.ts")], env: { TAKA_MCP_URL: url.href, TAKA_API_KEY: actor.token } });
    const title = "次の調査をまとめる";
    const description = "一行目：調査を分ける。\n二行目：<script>は文字のまま";
    let proposalId: string;
    try {
      await client.connect(transport);
      const list = await client.listTools();
      expect(list.tools.some((tool) => tool.name === "approve_followup_task")).toBe(false);
      const proposed = await client.callTool({ name: "propose_followup_task", arguments: {
        task_id: source.id, title, description, reason: "元の作業と別の調査になるため。",
      } });
      expect(proposed.isError, JSON.stringify(proposed.content)).not.toBe(true);
      expect(proposed.structuredContent).toMatchObject({ sourceId: source.id, status: "pending" });
      const content = proposed.structuredContent as { id: string };
      proposalId = content.id;
    } finally {
      await client.close();
    }
    const decisionPath = path + "/followups/" + proposalId + "/decision";
    const origin = url.origin;
    // These synthetic approval scenarios do not test email delivery; keep the
    // shared Playwright notification queue reserved for the notification suite.
    const quiet = await page.request.patch("/api/tasks/notifications", {
      headers: { origin }, data: { topic: "question", enabled: false },
    });
    expect(quiet.ok()).toBe(true);
    const question = await api(path + "/questions", { version: 1, message: "成果物の確認", replyOptions: ["承認"] });
    await api(decisionPath, { decision: "approve" }, 403);
    expect((await api("?q=" + encodeURIComponent(title))).tasks).toHaveLength(0);
    await page.goto("/app#tasks" + path);
    const detail = page.locator("#w02");
    const card = detail.locator(".followup-card");
    await expect(card).toContainText(title);
    await expect(card.locator("dd").first()).toHaveText(description);
    await expect(card.locator("dd").last()).toHaveText("元の作業と別の調査になるため。");
    await expect(card.locator("script")).toHaveCount(0);
    expect(await card.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(width);
    const typed = await page.request.post("/api/tasks" + path + "/replies", {
      headers: { origin }, data: { version: 2, questionId: question.latestEventId, reviewDecision: "approve" },
    });
    expect(typed.status()).toBe(200);
    expect((await api("?q=" + encodeURIComponent(title))).tasks).toHaveLength(0);
    await page.reload();
    const approve = card.getByRole("button", { name: "承認して作成" });
    await expect(approve).toBeVisible();
    await approve.click();
    const createdLink = card.getByRole("link", { name: "作成したタスクを開く" });
    await expect(createdLink).toBeVisible();
    const children = await api("?q=" + encodeURIComponent(title));
    expect(children.tasks).toHaveLength(1);
    expect(children.tasks[0]).toMatchObject({ status: "pending", title, description, parentId: null, assignedAgentId: null, dependencyIds: [] });
    const retry = await page.request.post("/api/tasks" + decisionPath, { headers: { origin }, data: { decision: "approve" } });
    expect(retry.status()).toBe(200);
    expect((await retry.json()).createdTaskId).toBe(children.tasks[0].id);
    await createdLink.click();
    await expect(detail.getByRole("heading", { name: title })).toBeVisible();
    await expect(detail.getByRole("link", { name: "フォローアップの元タスク" })).toHaveAttribute("href", "#tasks" + path);
    if (width === 320) {
      const rejectionClient = new Client({ name: "taka-test-rejection", version: "1" });
      await rejectionClient.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: "Bearer " + actor.token } } }));
      const rejectionTitle = "作成しない提案";
      try {
        const proposed = await rejectionClient.callTool({ name: "propose_followup_task", arguments: {
          task_id: source.id, title: rejectionTitle, description, reason: "却下テスト",
        } });
        expect(proposed.isError).not.toBe(true);
      } finally {
        await rejectionClient.close();
      }
      await detail.getByRole("link", { name: "フォローアップの元タスク" }).click();
      const rejection = card.filter({ has: page.getByRole("heading", { name: rejectionTitle }) });
      await rejection.getByRole("button", { name: "却下" }).click();
      await expect(rejection).toContainText("却下済み");
      expect((await api("?q=" + encodeURIComponent(rejectionTitle))).tasks).toHaveLength(0);
    }
  });
}
