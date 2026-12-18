import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.125" } });

test("スマホのタスク本文は約3行に収まり、展開すると本来のリンクが使える", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 750 });
  await login(page, "mobile-list-preview@example.test");
  const agent = await registerAgent(page, "モバイル本文の確認 AI");
  const api = agentClient(page, agent.token);
  const paragraph = "スマホの一覧で長い段落の高さを確認します。".repeat(14);
  const task = await api("", {
    title: "長い本文のタスク",
    description: paragraph + "\n\n[関連資料](https://example.test/reference)",
  }, 201);
  await api("", {
    title: "短いタスク",
    description: "[資料](https://example.test/short)",
  }, 201);
  await page.goto("/#tasks");
  await page.reload();
  const card = page.locator("#list .row").filter({ has: page.getByRole("link", { name: "長い本文のタスク" }) });
  const toggle = card.getByText("本文を表示", { exact: true });
  const full = card.getByRole("link", { name: "関連資料" });
  const short = page.locator("#list .row").filter({ has: page.getByRole("link", { name: "短いタスク" }) });
  await expect(short.getByRole("link", { name: "資料", exact: true })).toBeVisible();
  await expect(short.locator("details")).toHaveCount(0);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 750 });
    await expect(toggle).toBeVisible();
    await expect(full).toBeHidden();
    const excerpt = card.locator(".mobile-task-excerpt");
    expect(await excerpt.evaluate((node) =>
      node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)
    )).toBeLessThanOrEqual(3.1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await card.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(full).toBeVisible();
    await expect(full).toHaveAttribute("href", "https://example.test/reference");
    await expect(full).toHaveAttribute("target", "_blank");
    await page.keyboard.press("Tab");
    await expect(full).toBeFocused();
    await page.evaluate(() => (window as unknown as {
      takaBoard: { sync: (force: boolean) => Promise<boolean> };
    }).takaBoard.sync(true));
    await expect(full).toBeFocused();
    await card.getByText("本文を閉じる").click();
    await expect(full).toBeHidden();
  }
  await card.getByRole("link", { name: "長い本文のタスク" }).click();
  await expect(page).toHaveURL(new RegExp("#tasks/" + task.id + "$"));
  await expect(page.locator("#w02").getByRole("link", { name: "関連資料" })).toBeVisible();

  await page.setViewportSize({ width: 1256, height: 820 });
  await page.goto("/#tasks");
  const desktop = page.locator("#board .card").filter({ has: page.getByRole("link", { name: "長い本文のタスク" }) });
  await expect(desktop.getByRole("link", { name: "関連資料" })).toBeVisible();
  await expect(desktop.locator("details")).toHaveCount(0);
});
