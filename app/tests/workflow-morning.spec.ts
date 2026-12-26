import { test, expect } from "@playwright/test";
import { setup, capture, fetchUnconditional } from "./workflow";

test("朝の報告から判断待ちの内訳を確認し、その日は閉じたまま", async ({page}) => {
  const {ask} = await setup(page,"dawn");
  await ask("イベントの会場を確認");
  await page.clock.setFixedTime(new Date("2026-12-21T07:30:00+09:00"));
  await page.route("**/api/tasks/board", async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.today = "2026-12-21";
    data.tasks[0].createdAt = "2026-12-19T10:00Z";
    await route.fulfill({response,json:data});
  });
  await page.goto("/app");
  const panel = page.locator("#morning-report");
  await expect(page.locator("#cards h1")).toBeVisible();
  await expect(panel).toBeHidden();
  await page.locator("#mobile-notices-link").click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("判断が必要");
  await panel.locator("summary").first().click();
  await expect(panel.locator("a")).toContainText("イベントの会場を確認");
  await expect(panel.locator(".hayate-pick")).toHaveCount(0);
  await capture(page,"morning");
  const badge = page.locator("#mobile-notice-count");
  const unread = Number(await badge.textContent());
  await expect(panel.getByRole("button", { name: "耳で聴く" })).toBeVisible();
  await panel.getByRole("button", { name: "確認済みにする" }).click();
  await expect(badge).toHaveText(String(unread - 1));
  await page.reload();
  await expect(page.locator("#notice-heading")).toBeVisible();
  await expect(page.locator("#notice-page-status")).toHaveText("新しいお知らせはありません");
  await page.unrouteAll({behavior:"wait"});
  await expect(panel).toBeHidden();
});
