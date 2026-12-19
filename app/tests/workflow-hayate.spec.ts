import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";

test("ハヤテの回答から該当するタスクだけを開く", async ({ page }) => {
  const { ask } = await setup(page, "ask-hayate");
  const id = await ask("週末のイベント告知を確認");
  await page.reload();
  await expect(page.locator("#cards h1")).toBeVisible();
  await page.locator("#ask-hayate").click();
  const dialog = page.locator(".hayate-panel");
  await expect(dialog).toContainText("判断待ち　1件");
  await capture(page, "ask");
  await dialog.locator("input").fill("止まっている仕事は？");
  await dialog.locator("input").press("Enter");
  await expect(dialog).toContainText("AIの停滞　0件");
  await page.setViewportSize({ width: 1280, height: 800 });
  await dialog.getByText("判断待ち", { exact: true }).click();
  await dialog.locator("a").click();
  await expect(page).toHaveURL(new RegExp(id + "$"));
});
