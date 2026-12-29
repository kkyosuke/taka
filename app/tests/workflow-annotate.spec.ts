import { stubHayate } from "./hayate-provider";
import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { PNG } from "pngjs";
import { readable, seedDisplay, setDarkMode } from "./contrast";
import { openHayate, proposeQuick } from "./hayate-quick";
import { mkdirSync } from "node:fs";
import path from "node:path";

test.beforeEach(async ({page}) => { await stubHayate(page); });

const deleteOnly = process.env.TAKA_PREVIEW_ATTACHMENT_POLICY === "1";

test("詳細で選んだ画像をざっくり依頼へ送らない", async ({page}) => {
  await setup(page, "drawing-quick", { open: true });
  await page.locator("#mobile-new-request").click();
  const form = page.locator("#create-editor");
  const panel = form.locator(".drawing");
  await expect(panel.locator("[data-choose]")).toBeVisible();
  const png = new PNG({width:16,height:16});
  png.data.fill(255);
  const picker = panel.locator("input[type=file]");
  await picker.setInputFiles({name:"invalid.png",mimeType:"image/png",buffer:Buffer.from("invalid")});
  await expect(page.locator(".taka-toast[role=alert]")).toBeVisible();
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
  await expect(panel.locator(".drawing-head")).toBeVisible();
  await expect(panel.locator("[data-choose]")).toBeVisible();
  const description = form.getByLabel("作業内容");
  await description.fill("一覧画面");
  await form.getByLabel("タイトル").fill("丸印のボタンをもう少し大きく");
  const png = new PNG({width:640,height:320});
  for (let y=0;y<320;y++) for(let x=0;x<640;x++) {
    const i = 4*(640*y+x);
    png.data.set((Math.abs(x-320)<84 && Math.abs(y-160)<32) ? [37,78,193,255] : [237,244,255,255],i);
  }
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), panel.locator("[data-choose]").click()]);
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

test("スクショを添付を展開せずに画像を選んで送信でき、PCモーダル・ダーク配色でも直接添付できる", async ({ page }) => {
  const evidenceDir = process.env.CAPTURE_EVIDENCE === "1"
    ? path.resolve("..", "docs", "pr-evidence", "create-screenshot-direct-attach")
    : null;
  if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });

  const makeSamplePng = (w = 480, h = 280) => {
    const png = new PNG({ width: w, height: h });
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = 4 * (w * y + x);
        const header = y < 56;
        const card = x > 32 && x < w - 32 && y > 84 && y < h - 36;
        png.data.set(header ? [34, 73, 189, 255] : card ? [255, 255, 255, 255] : [234, 242, 255, 255], i);
      }
    }
    return PNG.sync.write(png);
  };

  // 1. Mobile 390px light mode: single-row "ファイルを添付" + right-aligned "+" button
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page, "drawing-direct-mobile", { open: false });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/app#create");

  const mobileForm = page.locator("#create-editor");
  const mobilePanel = mobileForm.locator(".drawing");
  const mobileChoose = mobilePanel.locator("[data-choose]");
  await expect(mobileForm.locator("details.drawing")).toHaveCount(0);
  await expect(mobilePanel.locator(".drawing-head")).toContainText("ファイルを添付");
  await expect(mobileChoose).toBeVisible();
  await expect(mobileChoose).toHaveAttribute("aria-label", "ファイルを添付");
  await expect(mobileForm.locator(".attachment-policy")).toBeHidden();

  await mobilePanel.scrollIntoViewIfNeeded();
  await readable(mobilePanel.locator(".drawing-head"));
  await readable(mobileChoose);
  const mobileMetrics = await mobilePanel.evaluate((el) => {
    const card = el.getBoundingClientRect();
    const label = el.querySelector(".drawing-head > span")!.getBoundingClientRect();
    const btn = el.querySelector("[data-choose]")!.getBoundingClientRect();
    return {
      cardHeight: card.height,
      btnWidth: btn.width,
      btnHeight: btn.height,
      sameRow: Math.abs((label.top + label.height / 2) - (btn.top + btn.height / 2)) < 4,
      btnOnRight: btn.left >= label.right - 2,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  expect(mobileMetrics.cardHeight).toBeLessThanOrEqual(62);
  expect(mobileMetrics.btnWidth).toBeGreaterThanOrEqual(44);
  expect(mobileMetrics.btnHeight).toBeGreaterThanOrEqual(44);
  expect(mobileMetrics.sameRow).toBe(true);
  expect(mobileMetrics.btnOnRight).toBe(true);
  expect(mobileMetrics.overflow).toBeLessThanOrEqual(0);
  if (evidenceDir) {
    await page.screenshot({ path: path.join(evidenceDir, "mobile-390-light-direct.png") });
  }

  // Directly choose a file via the right-aligned "+" button
  const sampleBuf = makeSamplePng();
  const [mobilePicker] = await Promise.all([
    page.waitForEvent("filechooser"),
    mobileChoose.click(),
  ]);
  await mobilePicker.setFiles({ name: "sample-ui.png", mimeType: "image/png", buffer: sampleBuf });
  await expect(mobilePanel.locator("canvas")).toBeVisible();
  await expect(mobileChoose).toHaveAttribute("aria-label", "画像を変更");
  const removeBtn = mobilePanel.getByRole("button", { name: "画像を外す" });
  await expect(removeBtn).toBeVisible();
  await expect(mobilePanel.locator("output")).toContainText("480 × 280 px");
  if (evidenceDir) {
    await mobilePanel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(evidenceDir, "mobile-390-light-attached.png") });
  }

  // Remove -> invalid file error -> recover with valid image -> submit
  await removeBtn.click();
  await expect(mobilePanel.locator("canvas")).toBeHidden();
  await expect(mobileChoose).toHaveAttribute("aria-label", "ファイルを添付");
  await expect(mobileChoose).toBeFocused();

  const hiddenInput = mobilePanel.locator("input[type=file]");
  await hiddenInput.setInputFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("not-a-png"),
  });
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("12MB以下のPNG、JPEG、WebPを選んでください。");
  await hiddenInput.setInputFiles({ name: "recovered.png", mimeType: "image/png", buffer: sampleBuf });
  await expect(page.locator(".taka-toast[role=alert]")).toBeHidden();
  await expect(mobilePanel.locator("canvas")).toBeVisible();

  await mobileForm.getByLabel("タイトル").fill("展開なしでスクショ送信（スマホ）");
  await mobileForm.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#tasks\//);
  const mobileTaskId = page.url().split("/").pop()!;
  const mobileAttRes = await page.request.get(`/api/tasks/${mobileTaskId}/attachments`);
  const mobileAttJson = await mobileAttRes.json();
  expect(mobileAttJson.attachments).toHaveLength(1);
  expect(mobileAttJson.attachments[0].shared).toBe(true);

  // 2. Mobile 390px dark mode check
  await setDarkMode(page);
  await page.goto("/app?dark#create");
  const darkPanel = page.locator("#create-editor .drawing");
  await expect(darkPanel.locator(".drawing-head")).toContainText("ファイルを添付");
  await expect(darkPanel.locator("[data-choose]")).toBeVisible();
  await darkPanel.scrollIntoViewIfNeeded();
  await readable(darkPanel.locator(".drawing-head"));
  await readable(darkPanel.locator("[data-choose]"));
  if (evidenceDir) {
    await page.screenshot({ path: path.join(evidenceDir, "mobile-390-dark-direct.png") });
  }

  // 3. Desktop 1280px light mode (#request-editor modal): direct attach & submit
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app#tasks");
  await page.getByRole("button", { name: "依頼する", exact: true }).click();
  const desktopModal = page.locator("#request-editor[open]");
  await expect(desktopModal).toBeVisible();
  const desktopPanel = desktopModal.locator(".drawing");
  const desktopChoose = desktopPanel.locator("[data-choose]");
  await expect(desktopModal.locator("details.drawing")).toHaveCount(0);
  await expect(desktopPanel.locator(".drawing-head")).toContainText("ファイルを添付");
  await expect(desktopChoose).toBeVisible();
  await desktopPanel.scrollIntoViewIfNeeded();
  await readable(desktopPanel.locator(".drawing-head"));
  await readable(desktopChoose);

  const [desktopPicker] = await Promise.all([
    page.waitForEvent("filechooser"),
    desktopChoose.click(),
  ]);
  await desktopPicker.setFiles({ name: "desktop-shot.png", mimeType: "image/png", buffer: sampleBuf });
  await expect(desktopPanel.locator("canvas")).toBeVisible();
  if (evidenceDir) {
    await desktopPanel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(evidenceDir, "desktop-1280-attached.png") });
  }
  await desktopModal.getByLabel("タイトル").fill("展開なしでスクショ送信（PC）");
  await desktopModal.locator("button[type=submit]").click();
  await expect(desktopModal).toHaveCount(0);
});

