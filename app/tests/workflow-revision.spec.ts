import { test, expect } from "@playwright/test";
import { readable, setDarkMode } from "./contrast";
import { setup, capture } from "./workflow";
test("修正依頼とその後の報告を同じ回で読める", async ({page}) => {
  const {api,ask} = await setup(page,"revision");
  const id = await ask("春のイベント告知");
  const row = await api("/"+id);
  const response = await page.request.post("/api/tasks/"+id+"/replies", {
    headers:{origin:new URL(page.url()).origin},
    data:{version:2, questionId:row.latestEventId,reviewDecision:"request_changes",message:"日付を目立たせてください"}
  });
  expect(response.ok()).toBe(true);
  await api("/"+id+"/resume",{version:3,message:"日付を太字にしました"});
  await setDarkMode(page);
  await page.goto("/app#tasks/"+id);
  await page.reload();
  const history = page.locator(".revision-history");
  await expect(history).toHaveCSS("background-color", "rgb(24, 42, 74)");
  await readable(history.locator("summary"));
  await capture(page,"revision-closed");
  await history.locator("summary").click();
  for (const side of await history.locator("div p").all()) await readable(side);
  await expect(page.locator(".revision-history")).toContainText("日付を太字にしました");
  await capture(page,"revision");
});
