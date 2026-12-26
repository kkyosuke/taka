import { test, expect } from "@playwright/test";
import { readable, seedDisplay } from "./contrast";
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
  await seedDisplay(page, { theme: "light" });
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
  const listen = panel.getByRole("button", { name: "耳で聴く", exact: true });
  const dismiss = panel.getByRole("button", { name: "確認済みにする", exact: true });
  for (const [width, theme] of [[390, "light"], [320, "dark"], [1280, "light"], [1280, "dark"]] as const) {
    if (width !== 390) {
      await page.setViewportSize({ width, height: 844 });
      await seedDisplay(page, { theme, textSize: width === 320 ? "largest" : "normal" });
      await page.reload();
    }
    if (width < 800) {
      await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", theme === "dark" ? "night" : /^(?!night).+/);
    }
    for (const button of [listen, dismiss]) {
      await readable(button);
      const icon = button.locator('svg[aria-hidden="true"]');
      await expect(icon).toBeVisible({ timeout: 3000 });
      expect(await icon.evaluate(el => getComputedStyle(el).stroke)).toBe(await button.evaluate(el => getComputedStyle(el).color));
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await expect(listen.locator("path")).toHaveAttribute("d", /^M4 13a8/);
    await expect(dismiss.locator("path")).toHaveAttribute("d", "M5 12l4 4L19 6");
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, `morning-${width}-${theme}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await listen.press("Enter");
  const dialog = page.locator(".radio-briefing-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  const badge = page.locator("#mobile-notice-count");
  const unread = Number(await badge.textContent());
  await dismiss.click();
  await expect(page.locator("#notice-heading")).toBeFocused();
  await expect(badge).toHaveText(String(unread - 1));
  await page.reload();
  await expect(page.locator("#notice-heading")).toBeVisible();
  await expect(page.locator("#notice-page-status")).toHaveText("新しいお知らせはありません");
  await page.unrouteAll({behavior:"wait"});
  await expect(panel).toBeHidden();
});
