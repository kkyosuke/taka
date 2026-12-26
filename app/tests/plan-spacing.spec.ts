import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { loginByAPI, registerAgent } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for":"192.0.2.215" }, reducedMotion:"reduce" });

test("現在のプランと上限通知の余白を保ち、制約と上限の内訳を省略しない", async ({page}) => {
  await loginByAPI(page.request, "spacing@example.test");
  for (const name of ["朝", "昼"]) await registerAgent(page, name);
  for (const width of [390,320,1280]) {
    await page.setViewportSize({width, height:844});
    await seedDisplay(page, {
      textSize:width === 320 ? "largest" : "standard", theme:width === 320 ? "dark" : "light",
    });
    await page.goto("/app?spacing=" + width + "#tasks");
    await page.locator("#profile").click();
    await page.locator('#settings-menu a[href="#usage"]').click();
    const panel = page.locator("#account-controls .board-plan");
    const alert = panel.getByRole("region", {name:"無料プランの上限に達した項目があります"});
    await expect(alert).toBeVisible();
    await expect(alert).toHaveCSS("border-left-width", "0px");
    await expect(alert).toContainText("相棒 AI");
    await expect(alert.getByRole("listitem")).toHaveCount(1);
    await expect(alert.getByRole("listitem")).toContainText(/2.*→.*5/);
    await expect(panel.getByText("上限到達（残り 0 体）")).toBeVisible();
    const top = await panel.locator(".plan-summary-block").evaluate(el=>parseFloat(getComputedStyle(el).paddingTop));
    expect(top).toBeGreaterThanOrEqual(16);
    const gap = await alert.evaluate(el=>parseFloat(getComputedStyle(el).rowGap));
    expect(gap).toBeLessThanOrEqual(6);
    expect((await alert.getByRole("button").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await panel.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page,"limit-" + width);
  }
});
