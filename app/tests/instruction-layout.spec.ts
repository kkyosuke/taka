import { expect, test } from "@playwright/test";
import { capture } from "./workflow";
import { login } from "./task-client";

for (const width of [320, 390, 1280]) test("指示本文に余白を使い固定ナビに操作を隠さない " + width, async ({page}) => {
  await page.setViewportSize({width, height:844});
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page, "layout-rules-" + width + "@example.test");
  await page.evaluate(night => localStorage.setItem("taka.display.v1", JSON.stringify(
    night ? {theme:"dark", textSize:"largest"} : {theme:"light"})), width === 320);
  await page.goto("/app?rule-layout#tasks");
  await page.locator("#profile").click();
  await page.locator("#settings-menu").getByRole("link", {name:"AIへの指示"}).click();
  const field = page.locator("#rule-text");
  await expect(field).toBeEnabled();
  await expect(field).not.toBeFocused();
  const save = page.locator("[data-save]");
  const reset = page.locator("#board-instructions [data-reset]");
  const nav = page.getByRole("navigation",{name:"メイン"});
  const gap = async () => (await nav.boundingBox())!.y - await save.evaluate(el => el.getBoundingClientRect().bottom);
  await field.fill("進捗は結論から、短く報告してください。\n\n・変更点\n・確認したこと\n・次に進めること");
  await field.press("Tab");
  await expect(reset).toBeFocused();
  await reset.press("Tab");
  await expect(save).toBeFocused();
  await capture(page, "layout-" + width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (width <= 800) {
    console.log("navigation gap", width, await gap());
    expect(await gap()).toBeGreaterThanOrEqual(34);
    expect(await gap()).toBeLessThanOrEqual(52);
    await field.click();
    await page.setViewportSize({width, height:520});
    await expect(field).toBeFocused();
    await field.press("Tab");
    await reset.press("Tab");
    await expect(save).toBeFocused();
    await save.scrollIntoViewIfNeeded();
    await expect.poll(gap).toBeGreaterThanOrEqual(32);
  }
  await save.press("Enter");
  await expect(page.getByText("保存しました。",{exact:true})).toBeVisible();
  await field.fill("下書き");
  await reset.click();
  await expect(field).toHaveValue(/^進捗/);
});
