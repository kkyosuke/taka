import { stubHayate } from "./hayate-provider";
import { readable, setDarkMode } from "./contrast";
import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { PNG } from "pngjs";
import { openHayate, proposeQuick } from "./hayate-quick";

test.beforeEach(async ({page}) => { await stubHayate(page); });

test("詳細で選んだ画像をざっくり依頼へ送らない", async ({page}) => {
  await setup(page, "drawing-quick");
  await page.locator("#mobile-new-request").click();
  const form = page.locator("#create-editor");
  const panel = form.locator(".drawing");
  await panel.locator(":scope > summary").click();
  const png = new PNG({width:16,height:16});
  png.data.fill(255);
  await panel.locator("input[type=file]").setInputFiles({name:"example.png",mimeType:"image/png",buffer:PNG.sync.write(png)});
  await expect(panel.locator("canvas")).toBeVisible();
  await expect(panel.getByText(/画像と座標を担当 AI/)).toBeVisible();
  const uploads: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/attachments")) uploads.push(req.url());
  });
  const hayate = await openHayate(page, false);
  await proposeQuick(hayate, "テストを追加してください");
  await hayate.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await hayate.getByRole("link", { name: "作成したタスクを見る" }).click();
  await expect(page).toHaveURL(/#tasks\//);
  expect(uploads).toEqual([]);
});

test("縮小した画像に丸を描いて元座標と共有設定を保持する", async ({page}) => {
  await setup(page,"drawing");
  await setDarkMode(page);
  await page.reload();
  await page.locator("#mobile-new-request").click();
  const form = page.locator("#create-editor");
  const panel = form.locator(".drawing");
  await expect(panel.locator(":scope > summary")).toBeVisible();
  await form.getByLabel("タイトル").fill("丸印のボタンをもう少し大きく");
  await panel.locator(":scope > summary").click();
  const png = new PNG({width:640,height:320});
  for (let y=0;y<320;y++) for(let x=0;x<640;x++) {
    const i = 4*(640*y+x);
    png.data.set((Math.abs(x-320)<84 && Math.abs(y-160)<32) ? [37,78,193,255] : [237,244,255,255],i);
  }
  await panel.locator("input[type=file]").setInputFiles({name:"example.png",mimeType:"image/png",buffer:PNG.sync.write(png)});
  await panel.locator("canvas").click();
  await panel.locator("button").first().click();
  await panel.locator("canvas").click();
  await expect(panel.locator("[type=checkbox]")).toHaveCount(0);
  await expect(panel.getByText("丸印 1か所")).toBeVisible();
  await expect(panel.locator("output")).toBeHidden();
  await panel.getByText("座標の詳細").click();
  await expect(panel.locator("output")).toContainText("1番");
  await panel.getByText("座標の詳細").click();
  const hayate = await openHayate(page, false);
  await hayate.getByRole("button", { name: "閉じる" }).click();
  await expect(panel.getByText(/画像と座標を担当 AI/)).toBeVisible();
  await expect(panel.locator(".drawing-pick span")).toHaveText("example.png");
  for (const button of [panel.getByText("1つ戻す"), panel.getByRole("button",{name:"画像を外す"}), form.locator("footer button[type=button]")]) {
    expect.soft(await button.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe("rgb(34, 57, 91)");
    await readable(button);
  }
  await panel.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await capture(page,"annotate");
  await form.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#tasks\//);
  const result = await page.request.get("/api/tasks/"+page.url().split("/").pop()+"/attachments");
  const {attachments} = await result.json();
  expect(attachments[0].shared).toBe(true);
  expect(attachments[0].annotations.circles).toHaveLength(1);
  expect(Math.abs(attachments[0].annotations.circles[0].x-320)).toBeLessThan(4);
});
