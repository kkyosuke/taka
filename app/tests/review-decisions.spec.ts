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
  const choice = todo.getByRole("group", { name: "確認結果", exact: true });
  const ordinaryChoice = choice.getByRole("radio", { name: "通常返信" });
  const approve = choice.getByRole("radio", { name: "承認" });
  const send = todo.getByRole("button", { name: "送信", exact: true });
  await expect(send).toBeDisabled();
  await todo.getByRole("button", { name: "承認", exact: true }).click();
  await expect(field).toHaveValue("承認");
  await expect(ordinaryChoice).toBeChecked();
  expect((await api(path)).version).toBe(2);
  await send.click();
  await expect(todo.locator("form")).toHaveCount(0);
  const ordinary = await api(path);
  expect(ordinary.events.at(-1)).toMatchObject({ kind: "reply", body: "承認", reviewDecision: null });

  await api(path + "/resume", { version: 3, message: "通常返信を確認" });
  const q = await api(path + "/questions", { version: 4, message: "改めて確認してください" });
  await page.reload();
  await expect(ordinaryChoice).toBeChecked();
  await expect(choice.getByRole("radio")).toHaveCount(3);
  for (const label of await choice.locator("label").all()) {
    const bounds = (await label.boundingBox())!;
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
  }
  await ordinaryChoice.focus();
  await page.keyboard.press("ArrowRight");
  await expect(approve).toBeFocused();
  await expect(approve).toBeChecked();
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
  await page.setViewportSize({ width: 1280, height: 900 });
  const decision = detail.getByRole("group", { name: "確認結果", exact: true });
  const revise = decision.getByRole("radio", { name: "修正依頼" });
  const bad = await page.request.post("/api/tasks" + path + "/replies", {
    headers: { origin },
    data: { version: 8, questionId: next.latestEventId, reviewDecision: "looks-approved", message: "やり直し" },
  });
  expect(bad.status()).toBe(400);
  await expect(decision.getByRole("radio", { name: "通常返信" })).toBeChecked();
  await revise.check();
  await expect(revise).toBeChecked();
  expect((await api(path)).version).toBe(8);
  const memo = detail.getByRole("textbox");
  await memo.fill("見出しを短くしてください。");
  await page.goto("/#todo");
  await expect(choice.getByRole("radio", { name: "修正依頼" })).toBeChecked();
  await expect(field).toHaveValue("見出しを短くしてください。");
  await page.goto("/#tasks/" + task.id);
  await expect(revise).toBeChecked();
  await expect(memo).toHaveValue("見出しを短くしてください。");
  const submit = detail.getByRole("button", { name: "返信", exact: true });
  await page.route("**/api/tasks/" + task.id + "/replies", async (route) => {
    await expect(revise).toBeDisabled();
    await route.abort("failed");
  }, { times: 1 });
  await submit.click();
  await expect(detail.locator(".reply-error")).toBeVisible();
  await expect(revise).toBeEnabled();
  await expect(revise).toBeChecked();
  await expect(memo).toHaveValue("見出しを短くしてください。");
  expect((await api(path)).version).toBe(8);
  await submit.click();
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
    })).toMatchObject({ status: "in_progress", agent_inbox: { has_pending_replies: false, has_pending_actions: false } });
    expect(await call(client, "list_tasks", { awaiting_agent_only: true })).toEqual({
      tasks: [], agent_inbox: { has_pending_replies: false, has_pending_actions: false, in_progress: 1 },
    });
  } finally {
    await Promise.all([client.close(), stdio.close()]);
  }
});
