import { test, expect } from "@playwright/test";
import { PNG } from "pngjs";
import { capture } from "./workflow";
import { login, loginByAPI } from "./task-client";

test("個人アイコンをプレビューして保存し、再読み込み後も表示して解除できる", async ({ page, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginByAPI(page.request, "personal-icon@example.test");
  await page.goto("/app#account");
  await page.getByLabel("プロフィールを編集").click();
  const region = page.getByRole("region", { name: "個人のアイコン" });
  const choose = region.getByRole("button", { name: "画像を選ぶ" });
  await expect(region.getByRole("button", { name: "個人のアイコンを削除" })).toHaveCount(0);
  const [file] = await Promise.all([page.waitForEvent("filechooser"), choose.click()]);
  const png = new PNG({ width: 4, height: 2 });
  png.data.fill(170);
  await file.setFiles({ name: "test.png", mimeType: "image/png", buffer: PNG.sync.write(png) });
  const save = region.getByRole("button", { name: "アイコンを保存" });
  const header = page.locator("#profile .initials img");
  await expect(region.locator("img")).toHaveAttribute("src", /^data:image\/jpeg/);
  await expect(header).toHaveCount(0);
  await save.click();
  await expect(region.getByRole("status")).toHaveText("アイコンを保存しました。");
  await expect(header).toHaveJSProperty("naturalWidth", 128);
  await capture(page, "personal-icon-compact-390");
  const path = (await header.getAttribute("src"))!;
  expect((await page.request.get(path)).headers()["cache-control"]).toBe("private, no-store");
  const visitor = await browser.newContext();
  try {
    expect((await visitor.request.get(new URL(path, page.url()).href)).status()).toBe(401);
  } finally {
    await visitor.close();
  }
  const endpoint = "/api/account/profile-icon";
  const denied = await page.request.delete(endpoint, { headers: { origin: "https://other.example" } });
  expect(denied.status()).toBe(403);
  await page.reload();
  await expect(header).toHaveJSProperty("naturalWidth", 128);
  await page.getByLabel("プロフィールを編集").click();
  const clear = region.getByRole("button", { name: "個人のアイコンを削除" });
  const iconBox = await choose.boundingBox();
  const clearBox = await clear.boundingBox();
  expect(iconBox).not.toBeNull();
  expect(clearBox).not.toBeNull();
  expect(clearBox!.x).toBeGreaterThanOrEqual(iconBox!.x + iconBox!.width);
  await clear.click();
  await expect(region.getByRole("status")).toHaveText("文字アイコンに戻しました。");
  await expect(header).toHaveCount(0);
  expect((await page.request.get(path)).status()).toBe(404);
});

test("プロフィールはアイコンと名前が横に並び、それぞれの変更だけを保存する", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Isolate this login from the shared local mail-code quota in the full suite.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.233" });
  await login(page, "row@example.test");
  const header = page.locator("#profile");
  const editor = page.locator(".profile-editor");
  const choose = editor.getByRole("button", { name: "画像を選ぶ" });
  const name = editor.getByLabel("名前", { exact: true });
  const saveName = editor.getByRole("button", { name: "名前を保存" });
  const saveIcon = editor.getByRole("button", { name: "アイコンを保存" });
  const clear = editor.locator(".profile-icon-clear");
  async function open() {
    await header.click();
    await page.locator('#settings-menu a[href="#account"]').click();
    await editor.locator("summary").press("Enter");
    await expect(name).toBeVisible();
  }
  async function checkRow() {
    const icon = (await choose.boundingBox())!;
    const field = (await name.boundingBox())!;
    expect(Math.abs(icon.y + icon.height / 2 - field.y - field.height / 2)).toBeLessThan(2);
    expect(field.x).toBeGreaterThan(icon.x + icon.width);
    if (await clear.isVisible()) {
      const box = (await clear.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(icon.x + icon.width);
      expect(box.x + box.width).toBeLessThanOrEqual(field.x);
      expect(Math.abs(box.y - icon.y)).toBeLessThan(2);
    }
    for (const control of [choose, clear, name, saveIcon, saveName]) {
      if (!await control.isVisible()) continue;
      const box = (await control.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await open();
  await checkRow();
  const originalHeader = await header.boundingBox();
  const originalField = await name.boundingBox();
  await page.keyboard.press("Tab");
  await expect(choose).toBeFocused();
  const select = async (buffer: Buffer) => {
    const [picker] = await Promise.all([page.waitForEvent("filechooser"), choose.press("Enter")]);
    await picker.setFiles({ name: "sample.png", mimeType: "image/png", buffer });
  };
  await select(Buffer.from("invalid"));
  await expect(editor.getByRole("alert")).toContainText("JPEG");
  const png = new PNG({ width: 12, height: 12 });
  png.data.fill(255);
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 30;
    png.data[i + 1] = i < png.data.length / 2 ? 120 : 170;
  }
  await select(PNG.sync.write(png));
  await expect(saveIcon).toBeVisible();
  await checkRow();
  expect(await name.boundingBox()).toEqual(originalField);
  await clear.click();
  await expect(saveIcon).toHaveCount(0);
  await select(PNG.sync.write(png));
  await name.fill("  ");
  await expect(saveName).toBeDisabled();
  await name.fill("青空");
  await name.press("Enter");
  await expect(editor.locator("summary strong")).toHaveText("青空");
  await expect(header.locator(".initials img")).toHaveCount(0);
  await expect(saveIcon).toBeVisible();
  await capture(page, "profile-row-preview-390");
  await name.fill("未保存");
  await expect(editor.getByText("名前を保存しました。")).toHaveCount(0);
  await saveIcon.click();
  await expect(header.locator(".initials img")).toHaveJSProperty("naturalWidth", 128);
  await expect(name).toHaveValue("未保存");
  await expect(editor.locator("summary strong")).toHaveText("青空");
  expect(await header.boundingBox()).toEqual(originalHeader);
  await name.fill("青空");
  await capture(page, "profile-row-saved-390");
  await page.setViewportSize({ width: 1280, height: 860 });
  await checkRow();
  await capture(page, "profile-row-1280");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", textSize: "largest" })));
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/app?compact#todo");
  await open();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await expect(name).toHaveValue("青空");
  await checkRow();
  await name.focus();
  await capture(page, "profile-row-dark-320");
  const long = "A".repeat(64);
  await name.fill(long);
  await saveName.click();
  await expect(editor.locator("summary strong")).toHaveText(long);
  await checkRow();
  await name.fill("下書き");
  await clear.click();
  await expect(header.locator(".initials img")).toHaveCount(0);
  await expect(name).toHaveValue("下書き");
  await expect(editor.locator("summary strong")).toHaveText(long);
  await checkRow();
});
