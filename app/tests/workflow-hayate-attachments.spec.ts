import { openHayate, openHayateShortcut } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";
import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";

test("ハヤテの画像選択・貼付は端末内に保持し、タスクを明示作成した場合のみ添付する", async ({ page }) => {
  await setup(page, "hayate-attachment");
  await page.setViewportSize({ width:390,height:844 });
  const queries: unknown[] = [];
  const asks = await stubHayate(page, undefined, query => queries.push(query));
  let creates = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/tasks/requests") creates++;
  });
  const uploads: string[] = [];
  let taskPath = "";
  await page.route("**/api/tasks/*/attachments", async route => {
    if (route.request().method() !== "POST") return route.continue();
    taskPath = new URL(route.request().url()).pathname;
    uploads.push(route.request().headers()["x-attachment-retry-id"]);
    // Lose the first response after the real authenticated attachment save.
    if (uploads.length === 1) {
      const saved = await route.fetch();
      expect(saved.status()).toBe(201);
      return route.abort();
    }
    return route.continue();
  });
  // An empty Todo has the mascot rather than #cards and its reply heading.
  // Wait for this test's board response and real chat entry in either state.
  const boardReady = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/tasks/board" && response.ok());
  await page.goto("/?hayate-attachments#todo");
  await boardReady;
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  const field = dialog.locator(".ask-message textarea");
  const button = dialog.getByRole("button", { name:"ファイルを添付",exact:true });
  await expect(field).not.toBeFocused();
  const note = dialog.locator(".hayate-attach-note");
  await expect(note).toBeHidden();
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1080; canvas.height = 2400;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#1752ba"; ctx.fillRect(0,0,1080,2400);
    ctx.fillStyle = "#fff"; ctx.fillRect(6,6,68,12); ctx.fillRect(6,23,40,4); ctx.fillRect(6,31,54,4);
    return canvas.toDataURL("image/png");
  });
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button.click()]);
  await chooser.setFiles({ name:"架空の通知画面.png", mimeType:"image/png", buffer:Buffer.from(image.split(",")[1],"base64") });
  await expect(field).not.toBeFocused();
  await expect(dialog.getByText("架空の通知画面.jpg")).toBeVisible();
  await field.evaluate((el, dataUrl) => {
    const transfer = new DataTransfer();
    const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), c => c.charCodeAt(0));
    transfer.items.add(new File([bytes], "clipboard.png", {type:"image/png"}));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData:transfer, bubbles:true, cancelable:true }));
  }, image);
  await expect(dialog.getByText("貼り付け画像-1.jpg")).toBeVisible();
  await capture(page, "attachment-paste");
  await dialog.getByRole("button", { name:"貼り付け画像-1.jpg を添付から外す" }).click();
  await expect(dialog.getByText("貼り付け画像-1.jpg")).toHaveCount(0);
  await expect(field).not.toBeFocused();
  expect(await field.evaluate(el => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain","通常の貼り付け");
    return el.dispatchEvent(new ClipboardEvent("paste", { clipboardData:transfer,bubbles:true,cancelable:true }));
  })).toBe(true);
  expect(uploads).toHaveLength(0);
  expect(creates).toBe(0);
  await expect(dialog.getByText("画像はタスクを作成するときだけ保存します。Geminiには送信しません。")).toBeVisible();
  await capture(page, "hayate-attachment-draft");
  await field.fill("通知画面を修正したい");
  await dialog.locator("form button[type=submit]").click();
  const confirm = dialog.locator("[data-gemini]");
  const create = dialog.getByRole("button", {name:"タスクを作成",exact:true});
  await expect(confirm).toHaveCount(0);
  await expect(create).toBeVisible();
  expect(asks).toHaveLength(1);
  expect(asks[0]).toMatchObject({ question:"通知画面を修正したい" });
  expect(JSON.stringify(asks[0])).not.toMatch(/attachment|架空の通知画面|data:image/);
  expect(uploads).toHaveLength(0);
  expect(creates).toBe(0);
  await capture(page, "attachment-confirm");
  await dialog.getByRole("button", { name: "今回は作らない" }).click();
  await expect(dialog.locator(".hayate-answer")).toContainText("見送り");
  expect(creates).toBe(0);
  expect(uploads).toHaveLength(0);
  await expect(note).toBeVisible();
  await field.fill("通知画面の修正を依頼");
  await field.press("Enter");
  await expect(create).toBeVisible();
  expect(asks).toHaveLength(2);
  expect(queries.length).toBeGreaterThanOrEqual(2);
  for (const payload of [...queries, ...asks]) {
    expect(JSON.stringify(payload)).not.toMatch(/架空の通知画面|貼り付け画像|data:image|inlineData|inline_data|image\/(png|jpeg)|fileData/);
  }
  expect(creates).toBe(0);
  expect(uploads).toHaveLength(0);
  await create.click();
  await expect(dialog.getByText(/タスクは作成済みです。画像を保存できませんでした/)).toBeVisible();
  await expect(dialog.getByText("架空の通知画面.jpg")).toBeVisible();
  await capture(page, "attachment-retry");
  await dialog.getByRole("button",{name:"残りの添付を再確認"}).click();
  await expect(dialog.getByText("タスクを作成しました",{exact:false})).toBeVisible();
  await expect(note).toBeHidden();
  await capture(page, "attachment-saved");
  expect(creates).toBe(1);
  expect(uploads).toHaveLength(2);
  expect(uploads[0]).toBe(uploads[1]);
  const saved = await page.request.get(taskPath);
  expect(saved.ok()).toBe(true);
  const { attachments } = await saved.json();
  expect(attachments).toHaveLength(1);
  expect(attachments).toMatchObject([{name:"架空の通知画面.jpg", media:"image/jpeg", shared:false}]);
});

test.describe("Todoの添付後の追記", () => {
  test.use({ hasTouch:true, isMobile:true, reducedMotion:"reduce" });
  test("ファイル選択で本文に戻さず、タップして追記し貼り付け後も編集できる", async ({ page }) => {
    await page.setViewportSize({ width:390, height:844 });
    await setup(page, "todo-attachment-write");
    const sent = await stubHayate(page);
    await page.goto("/?attachment-input#todo");
    const dialog = await openHayate(page);
    const field = dialog.locator(".ask-message textarea");
    const pick = dialog.getByRole("button", { name:"ファイルを添付", exact:true });
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1080; canvas.height = 2400;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#2875d0";
      ctx.fillRect(0,0,1080,2400);
      return canvas.toDataURL();
    });
    const choose = async () => {
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), pick.tap()]);
      await chooser.setFiles({ name:"資料.png", mimeType:"image/png", buffer:Buffer.from(png.split(",")[1],"base64") });
      await expect(dialog.getByText("資料.jpg", {exact:true})).toBeVisible();
      await expect(field).not.toBeFocused();
    };
    await field.tap();
    await page.keyboard.insertText("こんに");
    await choose();
    await expect(field).toHaveValue("こんに");
    await field.tap();
    await page.keyboard.press("End");
    await page.keyboard.insertText("ちは");
    await expect(field).toHaveValue("こんにちは");
    await capture(page,"todo-attach-input-390");
    await dialog.locator("form [type=submit]").tap();
    await expect(dialog.locator(".hayate-answer")).toContainText("こんにちは！");
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toMatch(/資料|data:image/);
    await dialog.getByRole("button",{name:"資料.jpg を添付から外す"}).tap();
    await page.setViewportSize({ width:320, height:568 });
    await field.tap();
    await page.keyboard.insertText("この資料の");
    await choose();
    await field.tap();
    await page.keyboard.press("End");
    await page.keyboard.insertText("内容を");
    await field.evaluate((el, url) => {
      const transfer = new DataTransfer();
      const bytes = Uint8Array.from(atob(url.split(",")[1]), c => c.charCodeAt(0));
      transfer.items.add(new File([bytes],"paste.png",{type:"image/png"}));
      el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:transfer,bubbles:true,cancelable:true}));
    }, png);
    await expect(dialog.getByText("貼り付け画像-1.jpg")).toBeVisible();
    await expect(field).toBeFocused();
    await page.keyboard.insertText("確認したい");
    await expect(field).toHaveValue("この資料の内容を確認したい");
    await capture(page,"todo-attach-followup-320");
    // The complete draft should be readable, even in the follow-up composer.
    expect(await field.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await page.setViewportSize({ width:320, height:330 });
    await expect(field).toBeInViewport({ ratio:1 });
    await expect(dialog.locator("form [type=submit]")).toBeInViewport({ ratio:1 });
    expect(sent).toHaveLength(1);
  });
});
