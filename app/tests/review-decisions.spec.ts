import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.186" } });

test("Todo と詳細では、人が明示的に送信した確認結果だけを記録する", async ({ page, browser, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await login(page, "review-decisions@example.test");
  const agent = await registerAgent(page, "確認結果のテスト");
  const api = agentClient(page, agent.token);
  const task = await api("", { title: "確認結果の記録" }, 201);
  const path = "/" + task.id;
  await api(path + "/claim", {});
  await api(path + "/questions", { version: 1, message: "確認してください", replyOptions: ["承認", "修正依頼"] });
  await page.reload();

  const todo = page.locator("#cards");
  const field = todo.getByRole("textbox");
  const choice = todo.getByRole("combobox", { name: "確認結果", exact: true });
  const send = todo.getByRole("button", { name: "送信", exact: true });
  await expect(send).toBeDisabled();
  await todo.getByRole("button", { name: "承認", exact: true }).click();
  await expect(field).toHaveValue("承認");
  await expect(choice).toHaveValue("");
  expect((await api(path)).version).toBe(2);
  await send.click();
  await expect(todo.locator("form")).toHaveCount(0);
  const ordinary = await api(path);
  expect(ordinary.events.at(-1)).toMatchObject({ kind: "reply", body: "承認", reviewDecision: null });

  await api(path + "/resume", { version: 3, message: "通常返信を確認" });
  const q = await api(path + "/questions", { version: 4, message: "改めて確認してください" });
  await page.reload();
  await expect(choice).toHaveValue("");
  await choice.focus();
  await page.keyboard.press("ArrowDown");
  await expect(choice).toHaveValue("approve");
  await expect(field).toHaveValue("");
  await expect(send).toBeEnabled();
  expect((await api(path)).version).toBe(5);
  await api(path + "/replies", { version: 5, questionId: q.latestEventId, reviewDecision: "approve" }, 403);
  const foreign = await browser.newContext({ baseURL, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.187" } });
  try {
    const other = await foreign.newPage();
    await login(other, "review-decisions-other@example.test");
    const denied = await other.request.post("/api/tasks" + path + "/replies", {
      headers: { origin: new URL(other.url()).origin },
      data: { version: 5, questionId: q.latestEventId, reviewDecision: "approve" },
    });
    expect(denied.status()).toBe(404);
  } finally {
    await foreign.close();
  }
  await send.click();
  await expect(todo.locator("form")).toHaveCount(0);
  expect(await api(path)).toMatchObject({ status: "waiting_for_input", latestKind: "reply", reviewDecision: "approve" });
  const approved = await api(path);
  expect(approved.events.at(-1)).toMatchObject({ body: "承認", reviewDecision: "approve" });

  await api(path + "/resume", { version: 6, message: "承認を確認" });
  const next = await api(path + "/questions", { version: 7, message: "追加した部分も確認してください" });
  const origin = new URL(page.url()).origin;
  await page.goto("/#tasks/" + task.id);
  const detail = page.locator("#w02");
  const decision = detail.getByRole("combobox", { name: "確認結果", exact: true });
  const bad = await page.request.post("/api/tasks" + path + "/replies", {
    headers: { origin },
    data: { version: 8, questionId: next.latestEventId, reviewDecision: "looks-approved", message: "やり直し" },
  });
  expect(bad.status()).toBe(400);
  await decision.selectOption("request_changes");
  await detail.getByRole("textbox").fill("見出しを短くしてください。");
  await detail.getByRole("button", { name: "返信", exact: true }).click();
  await expect(detail.locator(".review-badge").last()).toHaveText("修正依頼");
  await expect(detail).toContainText("見出しを短くしてください。");
  expect((await api(path)).events.at(-1)).toMatchObject({
    kind: "reply",
    body: "見出しを短くしてください。",
    reviewDecision: "request_changes",
  });
  const client = new Client({ name: "review-reader", version: "1" });
  const stdio = new Client({ name: "review-stdio", version: "1" });
  const url = new URL("/mcp", page.url());
  async function call(connection: Client, name: string, args: Record<string, unknown>) {
    const result = await connection.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
    return result.structuredContent;
  }
  try {
    await client.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization: "Bearer " + agent.token } },
    }));
    await stdio.connect(new StdioClientTransport({
      command: process.execPath,
      args: [resolve("../mcp/src/stdio.ts")],
      env: { TAKA_MCP_URL: url.href, TAKA_API_KEY: agent.token },
    }));
    for (const connection of [client, stdio]) {
      expect(await call(connection, "list_tasks", { awaiting_agent_only: true })).toMatchObject({
        tasks: [{ id: task.id, latestKind: "reply" }],
        agent_inbox: { has_pending_replies: true },
      });
      const history = await call(connection, "get_task", { task_id: task.id }) as {
        status: string;
        events: Array<{ kind: string; reviewDecision: string | null }>;
      };
      expect(history).toMatchObject({
        status: "waiting_for_input",
        agent_inbox: { has_pending_replies: true },
      });
      expect(history.events.filter((event) => event.kind === "reply").map((event) => event.reviewDecision))
        .toEqual([null, "approve", "request_changes"]);
    }
    expect(await call(stdio, "report_progress", {
      task_id: task.id, version: 9, status: "in_progress", message: "修正依頼を確認し再開",
    })).toMatchObject({ status: "in_progress", agent_inbox: { has_pending_replies: false } });
    expect(await call(client, "list_tasks", { awaiting_agent_only: true })).toEqual({
      tasks: [], agent_inbox: { has_pending_replies: false },
    });
  } finally {
    await Promise.all([client.close(), stdio.close()]);
  }
});
