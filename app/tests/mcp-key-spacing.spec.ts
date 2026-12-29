import { test, expect } from "@playwright/test";
import { loginByAPI } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.217" } });

test("MCP のコピー結果と失効を分ける（320 / 390 / 1280px）", async ({ page }) => {
  await loginByAPI(page.request, "mcp-key-spacing@example.test");
  await page.route("**/api/tasks/agents/*/key", route =>
    route.fulfill({ json: { token: "SAMPLE-ONLY-NOT-A-KEY", expiresAt: "2030-01-01T00:00:00Z" } }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => {
        if (text !== "SAMPLE-ONLY-NOT-A-KEY") throw new Error();
      } },
    });
  });
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/app#agents");
  await page.getByRole("button", { name: "エージェントを追加" }).click();
  await page.getByLabel("エージェント名").fill("デモ担当");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.getByText("API キーを発行")).toBeVisible();
  const mcpHash = new URL(page.url()).hash;
  for (const width of [320, 390, 1280] as const) {
    await page.setViewportSize({ width, height: 844 });
    if (width !== 320) await page.goto("/app?key-space=" + width + mcpHash);
    await page.getByText("API キーを発行").click();
    const copy = page.getByRole("button", { name: "API キーをコピー" });
    const issue = page.locator("[data-action=issue]");
    const revoke = page.getByRole("button", { name: "API キーを失効" });
    await expect(copy).toBeVisible();
    await expect(issue).toBeVisible();
    await expect(revoke).toBeVisible();
    const beforeIssueTop = (await issue.boundingBox())!.y;
    const beforeRevokeTop = (await revoke.boundingBox())!.y;
    await copy.click();
    await expect(page.locator(".taka-toast")).toContainText("キーをコピーしました。");
    expect((await issue.boundingBox())!.y).toBeCloseTo(beforeIssueTop, 0);
    expect((await revoke.boundingBox())!.y).toBeCloseTo(beforeRevokeTop, 0);
    await revoke.scrollIntoViewIfNeeded();
    await capture(page, "key-space-" + width);
    const revokeGap = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return Math.round(box("[data-action=revoke]").top - box("[data-action=issue]").bottom);
    });
    expect(revokeGap).toBe(20);
    await page.getByRole("link", { name: "タスク一覧" }).click();
    await expect(page.locator("#key-result code")).toHaveCount(0);
  }
});
