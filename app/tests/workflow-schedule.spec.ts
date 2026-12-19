import { test,expect } from "@playwright/test";
import { setup,capture } from "./workflow";
test("Webから直列の予定を作成して停止、再開する", async ({page})=>{
  await setup(page,"web-plan");
  await page.goto("/#schedules");
  await page.reload();
  await page.locator("#new-plan").click();
  const form = page.locator(".plan-form");
  for (const [key,value] of Object.entries({title:"朝の分析",goal:"週末の売上を確認",work:"日別に集計",done:"結果を共有",steps:"集計\n検算\n報告"}))
    await form.locator("[name="+key+"]").fill(value);
  await form.locator("[name=overlap]").selectOption("serial");
  await capture(page,"schedule");
  await form.locator("button").click();
  const plan = page.locator(".plan");
  await plan.locator("summary").click();
  for (const state of ["no","yes"]) {
    await plan.locator(".plan-edit").click();
    await expect(form.locator("[name=steps]")).toHaveValue("集計\n検算\n報告");
    await form.locator("[name=enabled]").selectOption(state);
    await form.locator("button").click();
    await expect(plan.locator("summary")).toContainText(state==="no"?"停止中":"次回");
  }
});
