import { stubHayate } from "./hayate-provider";
import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { PNG } from "pngjs";
import { readable, setDarkMode } from "./contrast";
import { openHayate, proposeQuick } from "./hayate-quick";

test.beforeEach(async ({page}) => { await stubHayate(page); });

const deleteOnly = process.env.TAKA_PREVIEW_ATTACHMENT_POLICY === "1";

test("詳細で選んだ画像をざっくり依頼へ送らない", async ({page}) => {
  await setup(page, "drawing-quick", { open: true });
  await page.locator("#mobile-new-request").click();
  const form = page.locator("#create-editor");
  const panel = form.locator(".drawing");
  await panel.locator(":scope > summary").click();
  const png = new PNG({width:16,height:16});
  png.data.fill(255);
  const picker = panel.locator("input[type=file]");
  await picker.setInputFiles({name:"invalid.png",mimeType:"image/png",buffer:Buffer.from("invalid")});
  await expect(panel.locator("[role=status]")).toBeVisible();
  await picker.setInputFiles({name:"example.png",mimeType:"image/png",buffer:PNG.sync.write(png)});
  await expect(panel.locator("canvas")).toBeVisible();
  await expect(panel.locator("p:visible")).toHaveCount(0);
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
  let uploads = 0;
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/attachments")) uploads++;
  });
  await setDarkMode(page);
  await page.goto("/app");
  await page.locator("#mobile-new-request").click();
  const form = page.locator("#create-editor");
  const panel = form.locator(".drawing");
  await expect(panel.locator(":scope > summary")).toBeVisible();
  const description = form.getByLabel("作業内容");
  await description.fill("一覧画面");
  await form.getByLabel("タイトル").fill("丸印のボタンをもう少し大きく");
  await panel.locator(":scope > summary").click();
  const png = new PNG({width:640,height:320});
  for (let y=0;y<320;y++) for(let x=0;x<640;x++) {
    const i = 4*(640*y+x);
    png.data.set((Math.abs(x-320)<84 && Math.abs(y-160)<32) ? [37,78,193,255] : [237,244,255,255],i);
  }
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), panel.getByText("画像を選ぶ").click()]);
  await picker.setFiles({name:"ボタンの配置.png",mimeType:"image/png",buffer:PNG.sync.write(png)});
  const edit = panel.getByRole("button", { name:"画像を編集" });
  await edit.click();
  const editor = page.getByRole("dialog", { name:"画像に書き込む" });
  await expect(editor.locator("textarea")).toHaveCount(0);
  await editor.locator("canvas").click();
  await editor.locator("[data-undo]").click();
  await expect(editor.locator("[data-apply]")).toBeDisabled();
  await editor.locator("[data-redo]").click();
  await editor.getByRole("button", { name:"ペン" }).click();
  await editor.locator("canvas").click({ position:{ x:50, y:40 } });
  await expect(editor.locator("output")).toHaveText("丸印 1件 · ペン 1本");
  await capture(page, "annotate-editor");
  const dot = await editor.locator("canvas").evaluate(node => {
    const canvas = node as HTMLCanvasElement;
    const x = Math.floor(50 * canvas.width / canvas.clientWidth);
    const y = Math.floor(40 * canvas.height / canvas.clientHeight);
    return [...canvas.getContext("2d")!.getImageData(x, y, 1, 1).data];
  });
  expect(dot[0]).toBeGreaterThan(200);
  expect(dot[1]).toBeLessThan(100);
  await editor.getByRole("button", { name:"①にメモ" }).click();
  await editor.getByRole("textbox").fill("余白を広げる");
  await editor.locator("[data-apply]").click();
  await expect(description).toHaveValue("一覧画面\n① 余白を広げる");
  await description.fill("一覧画面\n① 大きくする");
  await edit.click();
  await editor.getByRole("button", { name:"①のメモを編集" }).click();
  await expect(editor.getByRole("textbox")).toHaveValue("大きくする");
  await editor.getByRole("textbox").fill("少し大きく");
  await editor.locator("[data-apply]").click();
  await expect(description).toHaveValue("一覧画面\n① 少し大きく");
  await edit.click();
  await page.keyboard.press("Control+z");
  await expect(editor.locator("output")).toHaveText("丸印 1件");
  await editor.locator("[data-cancel]").click();
  await expect(panel.locator("output")).toContainText("丸印 1件 · ペン 1本");
  await expect(panel.locator("[type=checkbox]")).toHaveCount(0);
  const hayate = await openHayate(page, false);
  await hayate.getByRole("button", { name: "閉じる" }).click();
  await expect(panel.locator("p:visible")).toHaveCount(0);
  await panel.evaluate(node => node.scrollIntoView({ block:"center" }));
  await readable(panel.locator("output"));
  await readable(edit);
  const coordinates = panel.locator(".mark-details span");
  await expect(coordinates).toBeHidden();
  await panel.getByText("座標の詳細").click();
  await expect(coordinates).toContainText("1番");
  await expect(coordinates).toBeVisible();
  await panel.getByText("座標の詳細").click();
  await readable(panel.getByRole("button",{ name:"画像を外す" }));
  if (deleteOnly) {
    await expect(form.locator(".attachment-policy")).toBeVisible();
    await expect(form.locator(".attachment-policy")).toHaveText("担当AI・引き継ぎ先と共有");
    await form.locator(".attachment-policy").scrollIntoViewIfNeeded();
  }
  expect(uploads).toBe(0);
  await capture(page,"annotate");
  await form.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#tasks\//);
  const result = await page.request.get("/api/tasks/"+page.url().split("/").pop()+"/attachments");
  const {attachments} = await result.json();
  expect(uploads).toBe(1);
  expect(attachments[0].deleteOnly).toBe(deleteOnly);
  expect(attachments[0].shared).toBe(true);
  expect(attachments[0].annotations.circles[0]).not.toHaveProperty("memo");
  expect(attachments[0].annotations.circles).toHaveLength(1);
  expect(Math.abs(attachments[0].annotations.circles[0].x-320)).toBeLessThan(4);
});
