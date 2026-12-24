import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { readable, setDarkMode } from "./contrast";
test("2件の成果物を同時に安全にプレビューする", async ({page}) => {
  const {agent,api} = await setup(page,"compare-files");
  const {id} = await api("",{title:"新しいお知らせ"},201);
  await api("/"+id+"/claim",{ assignedOnly: false });
  for (const title of ["お知らせ","春のイベントのお知らせ"]) {
    const response = await page.request.post("/mcp", {
      headers:{Authorization:"Bearer "+agent.token,Accept:"application/json, text/event-stream"},
      data:{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"submit_artifact",
        arguments:{task_id:id,version:1,name:title+".html",html:"<h1>"+title+"</h1>"}}}
    });
    expect(response.ok()).toBe(true);
  }
  await api("/"+id+"/questions",{version:1,message:"見出しを確認してください"});
  await setDarkMode(page);
  await page.goto("/app");
  await readable(page.locator("#cards .artifact-open"));
  await page.locator("#cards .artifact-open").click();
  await page.getByText("変更前と比較").click();
  await expect(page.locator(".comparing iframe[sandbox]")).toHaveCount(2);
  await expect(page.frameLocator(".comparing iframe").first().locator("h1")).toHaveText("お知らせ");
  const slider = page.getByRole("slider",{name:"変更前を表示する割合"});
  await expect(slider).toHaveValue("50");
  await expect(page.locator(".comparing select").first()).toHaveCSS("color-scheme", "dark");
  await readable(page.locator(".comparing [data-position]").first());
  await expect(page.frameLocator(".comparing iframe").last().locator("h1")).toHaveText("春のイベントのお知らせ");
  const layers = page.locator(".comparing .attachment-preview > div");
  expect((await layers.first().boundingBox())!.x).toBe((await layers.last().boundingBox())!.x);
  await capture(page,"compare");
  await slider.press("End");
  await expect(layers.last()).toHaveCSS("clip-path",/100%/);
  await page.getByRole("button",{name:"変更後",exact:true}).click();
  await expect(slider).toHaveValue("0");
  await page.setViewportSize({width:1280,height:820});
  await expect(slider).toBeHidden();
  expect((await layers.first().boundingBox())!.x).toBeLessThan((await layers.last().boundingBox())!.x);
  await capture(page,"compare-pc");
  await page.getByText("比較を閉じる").click();
  await expect(page.locator(".work-dialog iframe")).toHaveCount(1);
});
