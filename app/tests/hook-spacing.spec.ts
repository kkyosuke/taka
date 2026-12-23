import { expect, test } from "@playwright/test";
import { login } from "./task-client";
import { capture } from "./workflow";

for (const width of [320,390,1280]) test("最終タイミングの直下から相談できる " + width, async ({page}) => {
  await page.setViewportSize({width,height:width === 390 ? 990 : 844});
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page, "spacing-" + width + "@example.test");
  await page.evaluate(night => localStorage.setItem("taka.display.v1", JSON.stringify(
    night ? {theme:"dark",textSize:"largest"} : {theme:"light"})),width === 320);
  await page.goto("/app?spacing#tasks");
  await page.locator("#profile").click();
  await page.locator("#settings-menu").getByRole("link",{name:"AIへの指示"}).click();
  const last = page.locator('button[data-hook="on_complete"]');
  const consult = page.locator("[data-consult-overview]");
  await expect(consult).toBeEnabled();
  await consult.scrollIntoViewIfNeeded();
  const box = (await consult.boundingBox())!;
  const row = (await last.boundingBox())!;
  const gap = box.y-row.y-row.height;
  expect(gap).toBeGreaterThanOrEqual(8);
  expect(gap).toBeLessThanOrEqual(20);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await capture(page,"spacing-"+width);
  await page.setViewportSize({width,height:520});
  await consult.click();
  await expect(page.locator(".hayate-ask[open]")).toBeVisible();
});
