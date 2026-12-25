import { test,expect } from "@playwright/test";
import { setup,capture } from "./workflow";
test("Todoのハヤテが今日の完了を祝う",async ({page})=>{
  const {api}=await setup(page,"hayate-celebrate");
  const {id}=await api("",{title:"イベントの集計"},201);
  await api("/"+id+"/claim",{ assignedOnly: false });
  await api("/"+id+"/complete",{version:1,message:"完了"});
  await page.goto("/app");
  await expect(page.locator("#todo-compact-help")).toContainText("今日はもう1件");
  await expect(page.locator("#todo-greeting-replay:visible")).toHaveCount(1);
  await capture(page,"reaction");
});
