import { expect, test } from "@playwright/test";
import { agentClient, localOrigin, loginByAPI, registerAgent } from "./task-client";

for (const [width, ip] of [[320, "192.0.2.110"], [1366, "192.0.2.111"]] as const) {
  test.describe(`ヘッダー ${width}px`, () => {
    test.use({ viewport: { width, height: 850 }, extraHTTPHeaders: { "x-forwarded-for": ip } });

    test("ロゴはTodo、未接続のロボットは連携ガイドを開き、設定も使える", async ({ page }) => {
      await loginByAPI(page.request, `header-shortcuts-${width}@example.test`);
      const response = await page.request.post("/api/tasks/agents", {
        headers: { origin: localOrigin() }, data: { name: "端末接続確認" },
      });
      expect(response.ok()).toBe(true);
      const agent = await response.json();
      await page.goto("/app?header-shortcuts=1#tasks");
      const header = page.getByRole("banner");
      const home = header.getByRole("link", { name: "taka ホーム" });
      const robot = header.getByRole("button", { name: "エージェントを連携" });
      const profile = header.getByRole("button", { name: "設定を開く" });
      await expect(robot).toBeVisible();
      const [left, middle, right] = await Promise.all([home, robot, profile].map((control) => control.boundingBox()));
      expect(left && middle && right).toBeTruthy();
      expect(left!.x + left!.width).toBeLessThan(middle!.x);
      expect(middle!.x + middle!.width).toBeLessThanOrEqual(right!.x);
      expect(right!.x + right!.width).toBeLessThanOrEqual(width);
      expect(middle!.width).toBeGreaterThanOrEqual(44);
      expect(middle!.height).toBeGreaterThanOrEqual(44);

      await expect(home.locator(".brand-icon")).toHaveAttribute("src", "/brand/icon.svg");
      await expect(home.locator('img[src="/brand/wordmark.svg"]')).toBeVisible();
      await home.locator(".brand-icon").click();
      await expect(page).toHaveURL(/#todo$/);
      await expect(page.getByText(width <= 800 ? "返信待ち 0件" : "返信待ちはありません")).toBeVisible();

      await robot.focus();
      await page.keyboard.press("Tab");
      if (width > 800) {
        await expect(header.locator("#ask-hayate")).toBeFocused();
        await page.keyboard.press("Tab");
      }
      await expect(profile).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog", { name: "設定", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");

      await robot.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog", { name: "連携するエージェントを選択" })).toBeVisible();
      await expect(page).toHaveURL(/#todo$/);
      await page.keyboard.press("Escape");
      await expect(robot).toBeFocused();
      await profile.click();
      await page.locator('#settings-menu a[href="#agents"]').click();
      await expect(page).toHaveURL(/#agents$/);
      await expect(page.getByRole("heading", { name: "AIエージェント管理" })).toBeVisible();
      await page.getByRole("link", { name: /端末接続確認/ }).click();
      await expect(page).toHaveURL(new RegExp("#mcp/" + agent.id + "$"));
      await expect(page.getByRole("heading", { name: "MCP接続設定" })).toBeVisible();
      await home.locator('img[src="/brand/wordmark.svg"]').click();
      await expect(page).toHaveURL(/#todo$/);
      await expect(robot).toBeVisible();
    });

    test("タスク詳細の直リンクでも同じヘッダーから一覧・MCP・設定・Todoへ移動できる", async ({ page }) => {
      await loginByAPI(page.request, `detail-header-${width}@example.test`);
      const { token } = await registerAgent(page, "詳細表示確認");
      const api = agentClient(page, token);
      const task = await api("", { title: "共通ヘッダーの詳細" }, 201);
      const hash = "#tasks/" + task.id;
      await page.goto("/app" + hash);
      const header = page.getByRole("banner");
      const originalHeader = await header.elementHandle();
      const detail = page.getByRole("region", { name: task.title });
      const list = header.getByRole("link", { name: "タスク一覧", exact: true });
      const home = header.getByRole("link", { name: "taka ホーム" });
      const robot = header.locator("#connect-agent");
      const profile = header.getByRole("button", { name: "設定を開く" });
      await expect(detail).toBeVisible();
      await expect(header).toHaveCount(1);
      expect(await header.evaluate((node) => getComputedStyle(node).position)).toBe("sticky");
      await expect(page.locator("#w02 .w-bar")).toHaveCount(0);
      await expect(page.locator("#page-tasks")).toBeHidden();
      await expect(list).toHaveAttribute("aria-current", "page");
      await expect(robot).toBeHidden();
      for (const control of [list, home, profile]) {
        await expect(control).toBeInViewport({ ratio: 1 });
        await control.click({ trial: true });
      }
      expect(await page.locator("#w02").evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(width);

      await profile.click();
      const menu = page.getByRole("dialog", { name: "設定", exact: true });
      await expect(menu).toBeVisible();
      await menu.getByRole("link", { name: "通知設定" }).click();
      await expect(page).toHaveURL(/#notifications$/);
      await expect(detail).toBeHidden();
      await page.goBack();
      await expect(detail).toBeVisible();

      await profile.click();
      await menu.getByRole("link", { name: "AIエージェント管理" }).click();
      await expect(page).toHaveURL(/#agents$/);
      await expect(robot).toBeHidden();
      await page.goBack();
      await expect(detail).toBeVisible();
      await expect(list).toHaveAttribute("aria-current", "page");

      await detail.getByRole("button", { name: "タスク一覧に戻る" }).click();
      await expect(page).toHaveURL(/#tasks$/);
      await expect(detail).toBeHidden();
      await expect(page.locator("#page-tasks")).toBeVisible();
      expect(await header.evaluate((node, original) => node === original, originalHeader)).toBe(true);
      await page.goto("/app" + hash);
      await expect(detail).toBeVisible();
      await home.locator(".brand-icon").click();
      await expect(page).toHaveURL(/#todo$/);
      await expect(detail).toBeHidden();
      await expect(page.locator("#page-todo")).toBeVisible();
    });
  });
}
