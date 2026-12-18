import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.180" } });

test("一覧と詳細から担当を予約・変更でき、本人が引き受けた時点で着手になる", async ({ page }) => {
  await login(page, "assignment@example.test");
  const a = await registerAgent(page, "先行AI");
  const b = await registerAgent(page, "確認AI");
  const api = agentClient(page, a.token);
  const task = await api("", { title: "担当変更の検証" }, 201);
  const taskRegex = /担当変更の検証/;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#tasks");
  await page.reload();
  const list = page.getByRole("button", { name: /担当をつける.*担当変更の検証/ }).filter({ visible: true });
  await list.focus();
  await page.keyboard.press("Enter");
  const picker = page.getByRole("dialog", { name: "担当 AI を選ぶ" });
  await expect(picker.getByLabel("担当予定")).toBeFocused();
  await picker.getByLabel("担当予定").selectOption(a.id);
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(picker).toHaveCount(0);
  expect(await api("/" + task.id)).toMatchObject({ status: "pending", assignedAgentId: a.id, version: 0 });
  const reserved = page.getByRole("button", { name: /担当予定: 先行AI.*担当変更の検証/ }).filter({ visible: true });
  await expect(reserved).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: taskRegex }).filter({ visible: true }).click();
  const detail = page.locator("#w02");
  await detail.getByRole("button", { name: /担当予定: 先行AI/ }).click();
  await picker.getByLabel("担当予定").selectOption(b.id);
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(detail.getByRole("button", { name: /担当予定: 確認AI/ })).toBeVisible();
  await api("/" + task.id + "/claim", {}, 409);
  await agentClient(page, b.token)("/" + task.id + "/claim", {});
  await page.reload();
  await expect(detail.locator("dd").filter({ hasText: "確認AI" })).toBeVisible();
  await expect(detail.getByRole("button", { name: /担当予定|担当をつける/ })).toHaveCount(0);
});
