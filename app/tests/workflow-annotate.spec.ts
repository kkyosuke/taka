import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { PNG } from "pngjs";

test("詳細で選んだ画像をざっくり依頼へ送らない", async ({page}) => {
  await setup(page, "drawing-quick");
  await page.locator("#mobile-new-request").click();
  const form = page.locator("#create-editor");
  await form.locator('[data-request-mode="detailed"]').click();
  const panel = form.locator(".drawing");
  await panel.locator("summary").click();
  const png = new PNG({width:16,height:16});
  png.data.fill(255);
  await panel.locator("input[type=file]").setInputFiles({name:"example.png",mimeType:"image/png",buffer:PNG.sync.write(png)});
  await expect(panel.locator("canvas")).toBeVisible();
  await panel.locator("[type=checkbox]").check();
  const uploads: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/attachments")) uploads.push(req.url());
  });
  await form.locator('[data-request-mode="quick"]').click();
  await expect(panel).toBeHidden();
  await form.getByLabel("やりたいこと").fill("テストを追加");
  await form.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#tasks\//);
  expect(uploads).toEqual([]);
});

test("縮小した画像に丸を描いて元座標と共有設定を保持する", async ({page}) => {
  await setup(page,"drawing");
  await page.locator("#mobile-new-request").click();
  const form = page.locator("#create-editor");
  const panel = form.locator(".drawing");
  await expect(panel).toBeHidden();
  await form.locator('[data-request-mode="detailed"]').click();
  await form.getByLabel("タイトル").fill("丸印のボタンをもう少し大きく");
  await panel.locator("summary").click();
  const png = new PNG({width:640,height:320});
  for (let y=0;y<320;y++) for(let x=0;x<640;x++) {
    const i = 4*(640*y+x);
    png.data.set((Math.abs(x-320)<84 && Math.abs(y-160)<32) ? [37,78,193,255] : [237,244,255,255],i);
  }
  await panel.locator("input[type=file]").setInputFiles({name:"example.png",mimeType:"image/png",buffer:PNG.sync.write(png)});
  await panel.locator("canvas").click();
  await panel.locator("button").first().click();
  await panel.locator("canvas").click();
  await panel.locator("[type=checkbox]").check();
  await form.locator('[data-request-mode="quick"]').click();
  await expect(panel).toBeHidden();
  await form.locator('[data-request-mode="detailed"]').click();
  await expect(panel.locator("[type=checkbox]")).toBeChecked();
  await panel.locator("canvas").scrollIntoViewIfNeeded();
  await capture(page,"annotate");
  await form.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#tasks\//);
  const result = await page.request.get("/api/tasks/"+page.url().split("/").pop()+"/attachments");
  const {attachments} = await result.json();
  expect(attachments[0].shared).toBe(true);
  expect(attachments[0].annotations.circles).toHaveLength(1);
  expect(Math.abs(attachments[0].annotations.circles[0].x-320)).toBeLessThan(4);
});
