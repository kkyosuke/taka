import { readable } from "./contrast";
import { test, expect } from "@playwright/test";
import { login } from "./task-client";
import { capture } from "./workflow";

test.use({extraHTTPHeaders:{"x-forwarded-for":"192.0.2.184"}});
for (const width of [320,390,1280]) test("MCP 接続状態と権限をまとめ、操作なしで確認できる " + width, async ({page}) => {
  await page.setViewportSize({width, height:844});
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page, "mcp-layout-" + width + "@example.test");
  await page.evaluate(night => localStorage.setItem("taka.display.v1", JSON.stringify(
    night ? {theme:"dark", textSize:"largest"} : {theme:"light"})), width === 320);
  await page.reload();
  await page.getByRole("link", {name:"MCP接続"}).click();
  await page.getByRole("button", {name:"エージェントを追加"}).click();
  await page.getByLabel("エージェント名").fill("読書アプリ担当");
  await page.getByRole("button",{name:"追加", exact:true}).click();
  const panel = page.locator(".settings-panel");
  const issue = panel.getByRole("button",{name:"API キーを発行"});
  await expect(issue).toBeVisible();
  const changes: string[] = [];
  await page.route("**/api/tasks/agents/**", route => {
    changes.push(route.request().method());
    return route.abort();
  });
  if (width < 800) {
    const height = await panel.evaluate(el => el.scrollHeight);
    console.log("panel height", width, height);
    expect(height).toBeLessThan(width === 320 ? 1500 : 1350);
  }
  await capture(page, "connect-" + width);
  await expect(panel.getByRole("heading", {name:"接続と認証"})).toBeVisible({timeout:2000});
  await expect(panel).toContainText("未接続");
  await expect(panel).toContainText("有効な API キーなし");
  const permissions = panel.getByRole("group",{name:"このAIの権限"});
  await expect(permissions.getByRole("switch")).toHaveCount(3);
  for (const item of await permissions.getByRole("switch").all()) {
    await expect(item).not.toBeChecked();
    await readable(item.locator("..").locator("strong"));
    await readable(item.locator("..").locator("small"));
    expect((await item.locator("..").boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.context().grantPermissions(["clipboard-read","clipboard-write"]);
  const copy = panel.getByRole("button",{name:"MCP の URL をコピー"});
  await copy.press("Enter");
  await expect(panel.locator("#copy-status")).toHaveText("URL をコピーしました。");
  expect(await page.evaluate(()=> navigator.clipboard.readText())).toBe(new URL(page.url()).origin + "/mcp");
  await copy.press("Tab");
  await expect(permissions.getByRole("switch").first()).toBeFocused();
  await permissions.scrollIntoViewIfNeeded();
  await capture(page, "permissions-" + width);
  await expect(panel.locator("#key-result")).toBeEmpty();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(changes).toEqual([]);
});
