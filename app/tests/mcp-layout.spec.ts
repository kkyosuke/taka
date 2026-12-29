import { readable, seedDisplay } from "./contrast";
import { test, expect } from "@playwright/test";
import { loginByAPI } from "./task-client";
import { capture } from "./workflow";

test.use({extraHTTPHeaders:{"x-forwarded-for":"192.0.2.184"}});
test("MCP 接続状態と権限をまとめ、操作なしで確認できる（320 / 390 / 1280px）", async ({page}) => {
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.context().grantPermissions(["clipboard-read","clipboard-write"]);
  await loginByAPI(page.request, "mcp-layout@example.test");
  await page.setViewportSize({width:320, height:844});
  await seedDisplay(page, {theme:"dark", textSize:"largest"});
  await page.goto("/app?mcp-layout=320#agents");
  await page.getByRole("button", {name:"エージェントを追加"}).click();
  await page.getByLabel("エージェント名").fill("読書アプリ担当");
  await page.getByRole("button",{name:"追加", exact:true}).click();
  const panel = page.locator(".settings-panel");
  const issue = panel.getByRole("button",{name:"API キーを発行"});
  await expect(issue).toBeVisible();
  const mcpHash = new URL(page.url()).hash;
  const changes: string[] = [];
  await page.route("**/api/tasks/agents/**", route => {
    changes.push(route.request().method());
    return route.abort();
  });
  for (const width of [320,390,1280] as const) {
    if (width !== 320) {
      await page.setViewportSize({width, height:844});
      await seedDisplay(page, {theme:"light"});
      await page.goto("/app?mcp-layout=" + width + mcpHash);
      await expect(issue).toBeVisible();
    }
    if (width < 800) {
      const height = await panel.evaluate(el => el.scrollHeight);
      expect(height).toBeLessThan(width === 320 ? 1500 : 1350);
    }
    await capture(page, "connect-" + width);
    await expect(panel.getByRole("heading", {name:"接続と認証"})).toBeVisible({timeout:2000});
    await expect(panel).toContainText("未接続");
    await expect(panel).toContainText("有効な API キーなし");
    const permissions = panel.getByRole("group",{name:"このAIの権限"});
    await expect(permissions.getByRole("switch")).toHaveCount(4);
    await expect(permissions.getByRole("switch", { name: /子タスクの担当変更を許可/ })).toBeVisible();
    for (const item of await permissions.getByRole("switch").all()) {
      await expect(item).not.toBeChecked();
      await readable(item.locator("..").locator("strong"));
      await readable(item.locator("..").locator("small"));
      expect((await item.locator("..").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    const copy = panel.getByRole("button",{name:"MCP の URL をコピー"});
    await copy.press("Enter");
    await expect(page.locator(".taka-toast")).toContainText("URL をコピーしました。");
    expect(await page.evaluate(()=> navigator.clipboard.readText())).toBe(new URL(page.url()).origin + "/mcp");
    await copy.press("Tab");
    await expect(permissions.getByRole("switch").first()).toBeFocused();
    await permissions.scrollIntoViewIfNeeded();
    await capture(page, "permissions-" + width);
    await expect(panel.locator("#key-result")).toBeEmpty();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  expect(changes).toEqual([]);
});
