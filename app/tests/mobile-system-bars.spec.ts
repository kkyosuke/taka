import { chooseOption } from "./board-choice";
import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo",
  hasTouch: true, reducedMotion: "reduce" });

for (const width of [320, 390]) {
  test(`下部ナビに余白を取り、空とバーの配色を揃える (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.clock.setFixedTime(new Date("2026-12-19T10:30:00Z"));
    await setup(page, "mobile-system-bars-" + width);
    await page.goto("/app#todo");
    const nav = page.getByRole("navigation");
    await expect(nav.getByRole("link", { name: "Todo" })).toHaveAttribute("aria-current", "page");
    const metrics = await nav.evaluate(node => {
      const box = node.getBoundingClientRect();
      const labels = Array.from(node.querySelectorAll(".home-label,.nav-short-label"))
        .filter(label => label.getClientRects().length);
      return {
        bottom: box.bottom,
        minimumGap: Math.min(...labels.map(label => box.bottom - label.getBoundingClientRect().bottom)),
        orbTop: node.querySelector(".home-icon")!.getBoundingClientRect().top - box.top,
        navHeight: box.height,
        pageClearance: parseFloat(getComputedStyle(document.querySelector("main")!).paddingBottom),
      };
    });
    expect(metrics.bottom).toBe(844);
    expect(metrics.minimumGap).toBeGreaterThanOrEqual(16);
    // The adjusted -34px offset starts inside the 1px navigation border.
    expect(metrics.orbTop).toBeCloseTo(-33, 0);
    expect(metrics.pageClearance).toBeGreaterThan(metrics.navHeight);

    const bar = page.locator('meta[name="theme-color"]');
    const sky = page.locator("#mobile-sky");
    await expect(sky).toHaveAttribute("data-light", "night");
    await expect(bar).toHaveAttribute("content", "#182a4a");
    await expect(page.getByRole("banner")).toHaveCSS("background-color", "rgb(24, 42, 74)");
    await expect(nav).toHaveCSS("background-color", "rgb(24, 42, 74)");
    await expect(page.getByText("お疲れさま！", { exact: true })).toBeVisible();
    await capture(page, `mobile-system-bars-${width}-night`);

    await page.setViewportSize({ width: 1366, height: 844 });
    await expect(bar).toHaveAttribute("content", "#ffffff");
    await page.setViewportSize({ width, height: 844 });
    await expect(bar).toHaveAttribute("content", "#182a4a");

    await page.goto("/app#display");
    const settings = page.getByRole("main");
    await chooseOption(settings.getByLabel("スマホの配色"), "light");
    await settings.getByRole("button", { name: "この端末に保存" }).tap();
    await expect(sky).toHaveAttribute("data-light", "day");
    await expect(bar).toHaveAttribute("content", "#ffffff");
    await page.reload();
    await expect(sky).toHaveAttribute("data-light", "day");
    await expect(bar).toHaveAttribute("content", "#ffffff");
    await page.goto("/app#display");
    await expect(settings.getByLabel("スマホの配色")).toHaveAttribute("data-value", "light");
    await page.goto("/app#todo");
    await expect(page.getByText("お疲れさま！", { exact: true })).toBeVisible();
    await capture(page, `mobile-system-bars-${width}-day`);

    await page.goto("/app#display");
    await chooseOption(settings.getByLabel("スマホの配色"), "dark");
    await settings.getByRole("button", { name: "この端末に保存" }).tap();
    await page.clock.setFixedTime(new Date("2026-12-19T03:30:00Z"));
    await page.reload();
    await expect(bar).toHaveAttribute("content", "#182a4a");
    await page.goto("/app#display");
    await expect(settings.getByLabel("スマホの配色")).toHaveAttribute("data-value", "dark");
    await chooseOption(settings.getByLabel("スマホの配色"), "auto");
    await settings.getByRole("button", { name: "この端末に保存" }).tap();
    await expect(bar).toHaveAttribute("content", "#ffffff");
    await page.clock.setFixedTime(new Date("2026-12-19T10:30:00Z"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(bar).toHaveAttribute("content", "#182a4a");
  });
}
