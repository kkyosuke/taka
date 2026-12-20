import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";

test("ハヤテの画像選択・貼付は端末内に保持し、タスクを明示作成した場合のみ添付する", async ({ page }) => {
  await setup(page, "hayate-attachment");
  await page.setViewportSize({ width:390,height:844 });
  await page.route("**/api/tasks/board", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json:{ ...await response.json(), hayateUsesGemini:true } });
  });
  const asks: Record<string,unknown>[] = [];
  await page.route("**/api/tasks/ask", route => {
    asks.push(route.request().postDataJSON());
    return route.fulfill({ json:{ tool:"propose_task", quickText:"架空の通知画面を修正する" } });
  });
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
  const openHayate = page.locator("#ask-hayate");
  await expect(openHayate).toBeVisible();
  await openHayate.click();
  const dialog = page.locator(".hayate-ask");
  const field = dialog.locator(".ask-message textarea");
  const button = dialog.getByRole("button", { name:"ファイルを添付",exact:true });
  await expect(field).not.toBeFocused();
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
  await expect(confirm.or(create)).toBeVisible();
  if (await confirm.isVisible()) await confirm.click();
  await expect(create).toBeVisible();
  expect(asks).toHaveLength(1);
  expect(asks[0]).toMatchObject({ question:"通知画面を修正したい" });
  expect(JSON.stringify(asks[0])).not.toMatch(/attachment|架空の通知画面|data:image/);
  expect(uploads).toHaveLength(0);
  expect(creates).toBe(0);
  await create.click();
  await expect(dialog.getByText(/タスクは作成済みです。画像を保存できませんでした/)).toBeVisible();
  await expect(dialog.getByText("架空の通知画面.jpg")).toBeVisible();
  await dialog.getByRole("button",{name:"残りの添付を再確認"}).click();
  await expect(dialog.getByText("タスクを作成しました",{exact:false})).toBeVisible();
  expect(creates).toBe(1);
  expect(uploads).toHaveLength(2);
  expect(uploads[0]).toBe(uploads[1]);
  const saved = await page.request.get(taskPath);
  expect(saved.ok()).toBe(true);
  const { attachments } = await saved.json();
  expect(attachments).toHaveLength(1);
  expect(attachments).toMatchObject([{name:"架空の通知画面.jpg", media:"image/jpeg", shared:false}]);
});
