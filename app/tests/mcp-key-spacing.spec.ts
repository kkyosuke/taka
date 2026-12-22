import { test, expect } from "@playwright/test";
import { login } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.217" } });

for (const width of [320, 390, 1280]) test("MCP のコピー結果と失効を分ける " + width, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await login(page, "spacing-" + width + "@example.test");
  await page.route("**/api/tasks/agents/*/key", route =>
    route.fulfill({ json: { token: "SAMPLE-ONLY-NOT-A-KEY", expiresAt: "2030-01-01T00:00:00Z" } }));
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => {
      if (text !== "SAMPLE-ONLY-NOT-A-KEY") throw new Error();
    } } });
  });
  await page.getByRole("link", { name: "MCP接続" }).click();
  await page.getByRole("button", { name: "エージェントを追加" }).click();
  await page.getByLabel("エージェント名").fill("デモ担当");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await page.getByText("API キーを発行").click();
  const status = page.locator("#key-copy-status");
  await expect(status).toBeEmpty();
  await page.getByRole("button", { name: "API キーをコピー" }).click();
  await expect(status).toHaveText("キーをコピーしました。");
  const revoke = page.getByRole("button", { name: "API キーを失効" });
  await revoke.scrollIntoViewIfNeeded();
  await capture(page, "key-space-" + width);
  const gaps = await page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const status = box("#key-copy-status"), issue = box("[data-action=issue]");
    return [status.top - box("#key-result .s-code").bottom, issue.top - status.bottom,
      box("[data-action=revoke]").top - issue.bottom];
  });
  expect(gaps).toEqual([12, 16, 20]);
  await page.getByRole("link", { name: "タスク一覧" }).click();
  await expect(page.locator("#key-result code")).toHaveCount(0);
});
