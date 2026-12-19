import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
test("親の一覧から詳細に進んでも子の進捗がわかる", async ({page}) => {
  const {api} = await setup(page,"parent");
  const {id} = await api("",{title:"新メニューの公開"},201);
  await api("",{title:"紹介文を書く",parentId:id},201);
  await page.goto("/#tasks");
  await page.reload();
  await expect(page.locator(".task-list-card:visible").filter({hasText:"新メニューの公開"})).toContainText("0/1 完了");
  await capture(page,"progress");
  await page.getByRole("link",{name:"新メニューの公開"}).click();
  await expect(page.locator(".detail-labels")).toContainText("0/1 完了");
});
