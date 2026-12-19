import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";

test("長押しのあとでを再読み込みしても維持し、手動で戻せる", async ({ page }) => {
  const { ask } = await setup(page, "later");
  await ask("イベント日程を確認");
  await page.reload();
  await page.locator("#cards .skip").click({ delay: 700 });
  const dialog = page.getByRole("dialog", { name:"あとで確認" });
  await expect(dialog).toBeVisible();
  await capture(page, "later");
  await dialog.getByText("30分後").click();
  await expect(page.locator("#todo-later")).toBeVisible();
  await page.reload();
  await expect(page.locator("#todo-later")).toContainText("あとで確認　1件");
  await expect(page.locator("#cards h1")).toHaveCount(0);
  await page.locator("#todo-later button").click();
  await expect(page.locator("#cards h1")).toHaveText("イベント日程を確認");
});
