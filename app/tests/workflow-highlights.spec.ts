import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
test("今日のハイライトを開きタスク詳細へ移動", async ({page}) => {
  const {ask} = await setup(page,"highlights");
  const id = await ask("イベントの告知を確認");
  await page.reload();
  await expect(page.locator("#cards h1")).toBeVisible();
  await page.locator("#ask-hayate").click();
  await page.getByLabel("ハヤテへの質問").fill("今日のハイライト");
  await page.getByLabel("ハヤテへの質問").press("Enter");
  await expect(page.locator(".hayate-answer")).toContainText("更新1件");
  await capture(page,"highlights");
  await page.locator(".hayate-answer a").click();
  await expect(page).toHaveURL(new RegExp(id+"$"));
});
