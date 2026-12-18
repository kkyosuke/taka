import { expect, test } from "@playwright/test";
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
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", page.url()), {
      requestInit: { headers: { authorization: "Bearer " + agent.token } },
    }));
    const result = await client.callTool({ name: "get_task", arguments: { task_id: task.id } });
    expect(result.isError).not.toBe(true);
    const history = result.structuredContent as { events: Array<{ kind: string; reviewDecision: string | null }> };
    expect(history.events.filter((event) => event.kind === "reply").map((event) => event.reviewDecision))
      .toEqual([null, "approve", "request_changes"]);
  } finally {
    await client.close();
  }
});
