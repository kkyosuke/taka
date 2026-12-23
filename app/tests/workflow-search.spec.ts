import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
test("古い報告の語句で検索し、解除すると一覧に戻る", async ({page}) => {
  const {api} = await setup(page,"search-archive");
  const {id} = await api("",{title:"特集ページの確認"},201);
  await api("/"+id+"/claim",{});
  await api("/"+id+"/progress",{version:1,message:"見出しを調整"});
  await api("/"+id+"/progress",{version:2,message:"写真を変更"});
  await api("",{title:"別の仕事"},201);
  await page.goto("/app#tasks");
  await page.reload();
  const field = page.locator("input[type=search]:visible");
  await field.fill("見出し");
  await expect(page.locator(".task-list-card:visible")).toContainText("会話に一致");
  await capture(page,"search");
  await field.clear();
  await expect(page.locator(".task-list-card:visible")).toHaveCount(2);
});
