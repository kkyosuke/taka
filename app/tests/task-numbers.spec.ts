import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.221" } });
test("タスク番号はスマホ・PCの一覧、詳細、Todoで同じで一覧の順序に左右されない", async ({ page }) => {
  await login(page, "task-number-ui@example.test");
  const origin = new URL(page.url()).origin;
  const quiet = await page.request.patch("/api/tasks/notifications", {
    headers: { origin }, data: { topic: "question", enabled: false },
  });
  expect(quiet.ok()).toBe(true);
  const agent = await registerAgent(page, "番号担当");
  const api = agentClient(page, agent.token);
  await api("", { title: "番号1" }, 201);
  const task = await api("", { title: "番号2" }, 201);
  expect(task.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(task.number).toBeUndefined();
  await api("/" + task.id + "/claim", {});
  await api("/" + task.id + "/questions", { version: 1, message: "番号を確認" });
  await page.reload();
  for (const [width, listing] of [[320, "#list"], [1280, "#board"]] as const) {
    await page.setViewportSize({ width, height: 840 });
    await page.goto("/#tasks");
    const visibleList = page.locator(listing);
    const taskCard = visibleList.locator(".task-list-card").filter({ has: page.getByRole("link", { name: "番号2" }) });
    await expect(taskCard.locator(".task-number")).toHaveText("#2");
    await taskCard.getByRole("link", { name: "番号2" }).click();
    expect(page.url()).toContain("/#tasks/" + task.id);
    await expect(page.locator("#w02 .task-number")).toHaveText("#2");
    await page.goto("/#todo");
    await expect(page.locator("#cards .task-number")).toHaveText("#2");
  }
  await page.goto("/#tasks");
  await page.getByRole("searchbox").fill("#2");
  await expect(page.locator("#board").getByRole("link", { name: "番号2" })).toHaveCount(1);
  await expect(page.locator("#board").getByRole("link", { name: "番号1" })).toHaveCount(0);
});
