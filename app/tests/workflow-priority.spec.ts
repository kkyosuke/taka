import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";

test("緊急の質問を先頭にし、スキップは優先度にかかわらず末尾へ", async ({ page }) => {
  const { ask } = await setup(page, "queue");
  await ask("記事の写真を確認");
  await ask("緊急のお知らせを確認", "urgent");
  await page.goto("/app");
  const title = page.locator("#cards .deck:not([inert]) h1");
  await expect(title).toHaveText("緊急のお知らせを確認");
  await capture(page, "priority");
  await page.locator(".skip").click();
  await expect(title).toHaveText("記事の写真を確認");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator("#cards .cardtitle strong")).toHaveText(["記事の写真を確認", "緊急のお知らせを確認"]);
});
