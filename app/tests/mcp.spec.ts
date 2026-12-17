import { test, expect } from "@playwright/test";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.43" } });

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
) {
  const { isError, content, structuredContent } = await client.callTool({
    name,
    arguments: args,
  });
  expect(isError, JSON.stringify(content)).toBeFalsy();
  expect(content).toEqual([
    { type: "text", text: JSON.stringify(structuredContent) },
  ]);
  return structuredContent as Record<string, unknown>;
}

test("HTTP と stdio の別担当でタスクを共有し、Todo の回答を受けて再開する", async ({
  page,
  browser,
}) => {
  await login(page, "mcp@example.test");
  const url = new URL("/mcp", page.url());
  const creator = await registerAgent(page, "AI");
  const worker = await registerAgent(page, "AI");
  const authorization = "Bearer " + creator.token;
  // The signed-in browser alone cannot act as an AI, even for discovery.
  expect((await page.request.post("/mcp", { data: {} })).status()).toBe(401);
  expect(
    (
      await page.request.post("/mcp", {
        headers: { authorization, origin: "https://other.example" },
        data: {},
      })
    ).status(),
  ).toBe(403);
  expect(
    (await page.request.get("/mcp", { headers: { authorization } })).status(),
  ).toBe(405);
  const http = new Client({ name: "http-client", version: "1" });
  const stdio = new Client({ name: "stdio-client", version: "1" });
  try {
    await http.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization } },
      }),
    );
    await stdio.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("../mcp/src/stdio.ts")],
        env: { TAKA_MCP_URL: url.href, TAKA_API_KEY: worker.token },
      }),
    );
    const tools = (await http.listTools()).tools;
    expect((await stdio.listTools()).tools).toEqual(tools);
    expect(tools).toHaveLength(8);
    const { id: task_id } = await call(http, "create_task", {
      title: "レビュー",
    });
    const { tasks } = await call(stdio, "list_tasks", {
      claimable_only: true,
      q: "レビュー",
    });
    expect(tasks).toMatchObject([{ id: task_id, version: 0 }]);
    expect(await call(stdio, "claim_task", { task_id })).toMatchObject({
      agentId: worker.id,
      version: 1,
    });
    expect(
      (await http.callTool({ name: "claim_task", arguments: { task_id } }))
        .isError,
    ).toBe(true);
    const report = {
      task_id,
      version: 1,
      message: "レビュー対象は全件ですか？",
      status: "waiting_for_input",
    };
    expect(
      (await http.callTool({ name: "report_progress", arguments: report }))
        .isError,
    ).toBe(true);
    expect(await call(stdio, "report_progress", report)).toMatchObject({
      version: 2,
      latestKind: "question",
    });
    await page.reload();
    await expect(page.locator("#cards .deck")).toContainText(report.message);
    await page.locator("#cards textarea").fill("全件お願いします");
    await page.getByRole("button", { name: "送信", exact: true }).click();
    await expect(page.getByText("返信履歴")).toBeVisible();
    const after = await call(stdio, "get_task", { task_id });
    expect(after).toMatchObject({
      version: 3,
      latestKind: "reply",
      message: "全件お願いします",
    });
    const resume = {
      ...report,
      status: "in_progress",
      message: "全件確認を再開します",
    };
    expect(
      (await stdio.callTool({ name: "report_progress", arguments: resume }))
        .isError,
    ).toBe(true);
    expect(
      await call(stdio, "report_progress", {
        ...resume,
        version: after.version,
      }),
    ).toMatchObject({ latestKind: "resume", version: 4 });
    const result = await call(stdio, "complete_task", {
      task_id,
      version: 4,
      summary: "全件確認完了",
      artifact_url: "https://example.org/review",
    });
    expect(await call(http, "get_task", { task_id })).toEqual(result);
    await page.goto("/#tasks/" + task_id);
    await page.reload();
    await expect(page.locator("#w02")).toContainText("全件確認完了");
    await expect(page.locator("#w02")).toContainText("全件お願いします");
    await expect(page.locator("#w02")).toContainText(String(task_id));
    const race = await call(http, "create_task", { title: "同時引き受け" });
    const claims = await Promise.all(
      [http, stdio].map((client) =>
        client.callTool({
          name: "claim_task",
          arguments: { task_id: race.id },
        }),
      ),
    );
    expect(claims.filter((c) => c.isError)).toHaveLength(1);
    expect(
      (await call(http, "get_task", { task_id: race.id })).events,
    ).toHaveLength(1);

    const otherPage = await browser.newPage({
      baseURL: url.origin,
      extraHTTPHeaders: { "x-forwarded-for": "192.0.2.44" },
    });
    const other = new Client({ name: "http-client", version: "1" });
    try {
      await login(otherPage, "mcp-other@example.test");
      const outsider = await registerAgent(otherPage, "AI");
      await other.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: {
            headers: { authorization: "Bearer " + outsider.token },
          },
        }),
      );
      expect(await call(other, "list_tasks")).toEqual({ tasks: [] });
      expect(
        (await other.callTool({ name: "get_task", arguments: { task_id } }))
          .isError,
      ).toBe(true);
      expect(
        (
          await other.callTool({
            name: "update_task",
            arguments: { task_id: race.id, title: "変更" },
          })
        ).isError,
      ).toBe(true);
      expect((await call(stdio, "get_task", { task_id: race.id })).title).toBe(
        "同時引き受け",
      );
    } finally {
      await other.close();
      await otherPage.close();
    }
    const revoked = await page.request.delete(
      "/api/tasks/agents/" + creator.id + "/key",
      { headers: { origin: url.origin } },
    );
    expect(revoked.status()).toBe(200);
    await expect(http.listTools()).rejects.toMatchObject({ code: 401 });
    expect((await call(stdio, "get_task", { task_id })).status).toBe(
      "completed",
    );
  } finally {
    await Promise.all([http.close(), stdio.close()]);
  }
});
