import { expect, test } from "@playwright/test";
import { login, registerAgent } from "./task-client";

for (const [width, ip] of [[320, "192.0.2.110"], [1366, "192.0.2.111"]] as const) {
  test.describe(`ヘッダー ${width}px`, () => {
    test.use({ viewport: { width, height: 850 }, extraHTTPHeaders: { "x-forwarded-for": ip } });

    test("鷹はTodo、ロボットはMCP接続へ進み、設定も使える", async ({ page }) => {
      await login(page, `header-shortcuts-${width}@example.test`);
      const agent = await registerAgent(page, "端末接続確認");
      await page.goto("/?header-shortcuts=1#tasks");
      const header = page.getByRole("banner");
      const home = header.getByRole("link", { name: "taka ホーム" });
      const robot = header.getByRole("link", { name: "MCP接続" });
      const profile = header.getByRole("button", { name: "設定を開く" });
      const [left, middle, right] = await Promise.all([home, robot, profile].map((control) => control.boundingBox()));
      expect(left && middle && right).toBeTruthy();
      expect(left!.x + left!.width).toBeLessThan(middle!.x);
      expect(middle!.x + middle!.width).toBeLessThanOrEqual(right!.x);
      expect(right!.x + right!.width).toBeLessThanOrEqual(width);
      expect(middle!.width).toBeGreaterThanOrEqual(44);
      expect(middle!.height).toBeGreaterThanOrEqual(44);

      // Click the actual bird, not just the wordmark. It must stay in the signed-in app.
      await home.locator(".brand-mascot").click();
      await expect(page).toHaveURL(/#todo$/);
      await expect(page.getByText("返信待ちはありません")).toBeVisible();

      await robot.focus();
      await page.keyboard.press("Tab");
      await expect(profile).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog", { name: "設定", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");

      await robot.focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/#agents$/);
      await expect(robot).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("heading", { name: "AIエージェント管理" })).toBeVisible();
      await page.getByRole("link", { name: /端末接続確認/ }).click();
      await expect(page).toHaveURL(new RegExp("#mcp/" + agent.id + "$"));
      await expect(page.getByRole("heading", { name: "MCP接続設定" })).toBeVisible();
      await home.locator(".brand-mascot").click();
      await expect(page).toHaveURL(/#todo$/);
      await expect(robot).toHaveAttribute("aria-current", "false");
    });
  });
}
