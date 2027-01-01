import { test, expect, type Page } from "@playwright/test";
import { setup, capture } from "./workflow";
import { seedDisplay } from "./contrast";

function syncBoard(page: Page) {
  return page.evaluate(() => (window as unknown as {
    takaBoard: { sync: (force: boolean) => Promise<boolean> }
  }).takaBoard.sync(false));
}

for (const width of [320, 390, 1280]) {
  test("スキップ長押し・あとで確認とボードの更新 " + width, async ({ page }) => {
    await page.setViewportSize({width, height: 844});
    const dark = width === 320;
    await page.emulateMedia({reducedMotion: dark ? "reduce" : "no-preference"});
    await seedDisplay(page, {theme: dark ? "dark" : "light", textSize: dark ? "largest" : "normal"});
    const {ask, api} = await setup(page, "later-sync-" + width);
    await ask("春のイベントの日程");
    await page.goto("/app#todo");
    const trigger = page.locator(width < 800 ? "#cards .skip" : "#cards .later-trigger");
    await expect(trigger).toBeVisible();
    await api("", {title: "別の作業"}, 201);
    const dialog = page.getByRole("dialog", {name:"あとで確認"});
    const writes: string[] = [];
    page.on("request", req => {
      if (req.method() === "POST" && req.url().includes("/api/tasks/")) writes.push(req.url());
    });
    const original = await trigger.elementHandle();
    if (width < 800) {
      const b = (await trigger.boundingBox())!;
      const pointer = {pointerId: 7, pointerType:"touch", isPrimary:true, button:0,
        clientX:b.x+b.width/2, clientY:b.y+b.height/2};
      await trigger.dispatchEvent("pointerdown", pointer);
      await syncBoard(page);
      await expect(dialog).toBeVisible();
      await trigger.dispatchEvent("pointerup", pointer);
    } else {
      await trigger.press("Enter");
    }
    await expect(dialog).toBeVisible();
    await syncBoard(page);
    expect(await original!.evaluate(el => el.isConnected)).toBe(true);
    const option = dialog.getByRole("button", {name:"30分後"});
    const rect = (await dialog.boundingBox())!;
    const height = (await option.boundingBox())!.height;
    console.log("later", width, rect, height);
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    expect(rect.y + rect.height).toBeLessThanOrEqual(844);
    expect(height).toBeGreaterThanOrEqual(44);
    const close = (await dialog.getByRole("button", {name:"閉じる"}).boundingBox())!;
    expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(44);
    await capture(page, "skip-hold-" + width);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(writes).toEqual([]);
    await syncBoard(page);
    expect(await original!.evaluate(el => el.isConnected)).toBe(false);
    await page.locator("#cards .later-trigger").click();
    await option.click();
    await expect(page.locator("#todo-later")).toContainText("あとで確認");
    expect(writes.map(url => new URL(url).pathname)).toEqual(["/api/tasks/snooze"]);
  });
}
