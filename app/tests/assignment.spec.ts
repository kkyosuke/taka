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
  await page.goto("/app#tasks");
  await page.reload();
  const list = page.getByRole("button", { name: /担当をつける.*担当変更の検証/ }).filter({ visible: true });
  await list.focus();
  await page.keyboard.press("Enter");
  const picker = page.getByRole("dialog", { name: "担当 AI を選ぶ" });
  const options = picker.getByRole("group", { name: "担当予定" });
  const unassigned = options.getByRole("radio", { name: "担当未定" });
  const first = options.getByRole("radio", { name: "先行AI" });
  const second = options.getByRole("radio", { name: "確認AI" });
  await expect(unassigned).toBeFocused();
  await expect(unassigned).toBeChecked();
  await expect(picker.locator("select")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(first).toBeChecked();
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(picker).toHaveCount(0);
  expect(await api("/" + task.id)).toMatchObject({ status: "pending", assignedAgentId: a.id, version: 0 });
  const reserved = page.getByRole("button", { name: /担当予定: 先行AI.*担当変更の検証/ }).filter({ visible: true });
  await expect(reserved).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: taskRegex }).filter({ visible: true }).click();
  const detail = page.locator("#w02");
  await detail.getByRole("button", { name: /担当予定: 先行AI/ }).click();
  await expect(first).toBeChecked();
  await expect(first).toBeFocused();
  await unassigned.check();
  await picker.getByRole("button", { name: "キャンセル" }).click();
  expect(await api("/" + task.id)).toMatchObject({ assignedAgentId: a.id });
  await detail.getByRole("button", { name: /担当予定: 先行AI/ }).click();
  await unassigned.check();
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(detail.getByRole("button", { name: /担当をつける/ })).toBeVisible();
  expect(await api("/" + task.id)).toMatchObject({ assignedAgentId: null });
  await detail.getByRole("button", { name: /担当をつける/ }).click();
  await second.check();
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(detail.getByRole("button", { name: /担当予定: 確認AI/ })).toBeVisible();
  await api("/" + task.id + "/claim", {}, 409);
  await agentClient(page, b.token)("/" + task.id + "/claim", {});
  await page.reload();
  await expect(detail.locator("dd").filter({ hasText: "確認AI" })).toBeVisible();
  await expect(detail.getByRole("button", { name: /担当予定|担当をつける/ })).toHaveCount(0);
});

test("画面が狭く候補が多くても一覧をスクロールして保存できる", async ({ page }) => {
  await login(page, "assignment-overflow@example.test");
  const { token } = await registerAgent(page, "最初のAI");
  const api = agentClient(page, token);
  const task = await api("", { title: "候補数の多い担当変更" }, 201);
  const headers = { origin: new URL(page.url()).origin };
  expect(
    (
      await page.request.patch("/api/account/plan", {
        headers,
        data: { planId: "premium" },
      })
    ).ok(),
  ).toBe(true);
  const agentName = "長い名前でも折り返して選択できることを確認する担当エージェント";
  let lastAgentId = "";
  for (let index = 0; index < 9; index += 1) {
    const response = await page.request.post("/api/tasks/agents", {
      headers,
      data: { name: index === 8 ? agentName : "候補 " + index },
    });
    expect(response.ok()).toBe(true);
    lastAgentId = (await response.json()).id;
  }

  await page.setViewportSize({ width: 320, height: 390 });
  await page.goto("/app#tasks");
  await page.reload();
  await page.getByRole("button", { name: /担当をつける.*候補数の多い担当変更/ }).filter({ visible: true }).click();
  const picker = page.getByRole("dialog", { name: "担当 AI を選ぶ" });
  const options = picker.locator(".assignment-options");
  expect(await options.evaluate((node) => node.scrollHeight)).toBeGreaterThan(
    await options.evaluate((node) => node.clientHeight),
  );
  expect(await options.evaluate((node) => node.scrollWidth)).toBe(
    await options.evaluate((node) => node.clientWidth),
  );
  const last = picker.getByRole("radio", { name: agentName });
  await last.check();
  expect(await options.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(picker).toBeHidden();
  expect(await api("/" + task.id)).toMatchObject({ assignedAgentId: lastAgentId });
});
