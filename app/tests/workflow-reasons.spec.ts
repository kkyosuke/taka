import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
test("先行タスクで待つ理由から詳細へ", async ({page}) => {
  const {api} = await setup(page,"reasons");
  const {id} = await api("",{title:"原稿の確認"},201);
  await api("",{title:"記事を公開",dependencyIds:[id]},201);
  await page.goto("/app#tasks");
  await page.reload();
  await expect(page.locator(".task-list-card:visible").filter({hasText:"記事を公開"})).toContainText("先行タスク待ち");
  await capture(page,"reasons");
  await page.getByRole("link",{name:"記事を公開"}).click();
  await expect(page.locator(".detail-labels")).toContainText("先行1件の完了が必要");
});
