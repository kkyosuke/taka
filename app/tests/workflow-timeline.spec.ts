import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
test("定期タスクを予定をまたいで実行時刻順に確認", async ({page}) => {
  const {api} = await setup(page,"timeline");
  await api("",{title:"朝の集計"},201);
  await api("",{title:"午後のチェック"},201);
  await page.route("**/api/tasks/board",async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.schedules = data.tasks.map((t: {id:string; title:string; scheduleId:string; scheduledAt:string}) => {
      t.scheduleId = t.id;
      const hour = t.title.startsWith("朝") ? 10 : 14;
      t.scheduledAt = data.today + "T" + hour + ":00:00+09:00";
      return {id:t.id,title:t.title,enabled:true,timeZone:"Asia/Tokyo",rule:{frequency:"daily",minute:0,hour}};
    });
    await route.fulfill({response,json:data});
  });
  await page.goto("/#schedules");
  await page.reload();
  await page.locator("#day-timeline summary").click();
  await expect(page.locator("#day-timeline strong")).toHaveText(["朝の集計","午後のチェック"]);
  await capture(page,"timeline");
});
