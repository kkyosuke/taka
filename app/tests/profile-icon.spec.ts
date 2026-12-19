import { test, expect } from "@playwright/test";
import { PNG } from "pngjs";
import { capture } from "./workflow";
import { login } from "./task-client";

test("個人アイコンをプレビューして保存し、再読み込み後も表示して解除できる", async ({ page, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "personal-icon@example.test");
  await page.goto("/#account");
  await page.getByLabel("プロフィールを編集").click();
  const region = page.getByRole("region", { name: "個人のアイコン" });
  const file = region.getByLabel("アイコン画像");
  const png = new PNG({ width: 4, height: 2 });
  png.data.fill(170);
  await file.setInputFiles({ name: "test.png", mimeType: "image/png", buffer: PNG.sync.write(png) });
  const save = region.getByRole("button", { name: "アイコンを保存" });
  const header = page.locator("#profile .initials img");
  await expect(region.locator("img")).toHaveAttribute("src", /^data:image\/jpeg/);
  await expect(header).toHaveCount(0);
  await save.click();
  await expect(region.getByRole("status")).toHaveText("アイコンを保存しました。");
  await expect(header).toHaveJSProperty("naturalWidth", 128);
  await capture(page, "personal-icon-saved-390");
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
  await region.getByRole("button", { name: "文字アイコンに戻す" }).click();
  await expect(region.getByRole("status")).toHaveText("文字アイコンに戻しました。");
  await expect(header).toHaveCount(0);
  expect((await page.request.get(path)).status()).toBe(404);
});
