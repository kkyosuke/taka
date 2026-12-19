import { test,expect } from "@playwright/test";
import { setup,capture } from "./workflow";
test("Webから直列の予定を作成して停止、再開する", async ({page})=>{
  await setup(page,"web-plan");
  await page.goto("/#schedules");
  await page.reload();
  await page.locator("#new-plan").click();
  const form = page.locator(".plan-form");
  for (const [key,value] of Object.entries({title:"朝の分析",goal:"週末の売上を確認",work:"日別に集計",done:"結果を共有"}))
    await form.locator("[name="+key+"]").fill(value);
  await form.locator("[name=overlap]").selectOption("serial");
  const add = form.getByRole("button",{name:"＋ 子タスクを追加"});
  const steps = form.locator("[name=step]");
  for (const text of ["集計","報告","検算","不要"]) {
    await add.click();
    await steps.last().fill(text);
  }
  await form.getByRole("button",{name:"子タスク 4を削除"}).click();
  await form.getByRole("button",{name:"子タスク 3を上へ"}).click();
  await expect(form.getByRole("button",{name:"子タスク 1を上へ"})).toBeDisabled();
  await expect(form.getByRole("button",{name:"子タスク 3を下へ"})).toBeDisabled();
  await form.locator("[type=submit]").scrollIntoViewIfNeeded();
  await capture(page,"schedule");
  expect(await form.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
  await form.locator("[type=submit]").click();
  const plan = page.locator(".plan");
  await plan.locator("summary").click();
  for (const state of ["no","yes"]) {
    await plan.locator(".plan-edit").click();
    await expect(steps).toHaveCount(3);
    for (const [i,label] of ["集計","検算","報告"].entries())
      await expect(steps.nth(i)).toHaveValue(label);
    await form.locator("[name=enabled]").selectOption(state);
    await form.locator("[type=submit]").click();
    await expect(plan.locator("summary")).toContainText(state==="no"?"停止中":"次回");
  }
});
