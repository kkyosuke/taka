import { expect, test, type Page } from "@playwright/test";
import { capture, setup } from "./workflow";

const current = { sequence: 100, revision: "a".repeat(16) };
const newer = { sequence: 101, revision: "b".repeat(16) };

async function markBoard(page: Page) {
  await page.route((url) => url.pathname === "/", async (route) => {
    if (!route.request().isNavigationRequest()) return route.continue();
    const response = await route.fetch();
    const board = (await response.text())
      .replace(/<meta name="taka-release"[^>]*>/, "")
      .replace('<link rel="stylesheet" href="/live/release-notice.css">', "")
      .replace('<script type="module" src="/live/release-notice.js"></script>', "");
    await route.fulfill({
      response,
      body: board.replace("</head>", `
        <meta name="taka-release" content="${current.sequence}:${current.revision}">
        <link rel="stylesheet" href="/live/release-notice.css">
        <script type="module" src="/live/release-notice.js"></script></head>`),
    });
  });
}

test("最新版の案内は古い画面や失敗時に出さず、保留と次の新バージョンを区別する", async ({ page }) => {
  await setup(page, "release-notice-prompt");
  const manifest = await page.request.get("/api/release");
  expect(manifest.ok()).toBe(true);
  expect(manifest.headers()["cache-control"]).toContain("no-store");
  expect(manifest.headers()["content-type"]).toContain("application/json");
  const actual = await manifest.json();
  if (actual !== null) {
    expect(Object.keys(actual).sort()).toEqual(["revision", "sequence"]);
    expect(actual.revision).toMatch(/^[a-f0-9]{16}$/);
  }
  await markBoard(page);
  await page.clock.install({ time: new Date("2026-12-19T12:00:00Z") });
  let observed: unknown = current, unreachable = true, checks = 0;
  await page.route("**/api/release", async (route) => {
    checks++;
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers().cookie).toBeUndefined();
    if (unreachable) await route.fulfill({ status: 503, json: null });
    else await route.fulfill({ json: observed });
  });
  await page.goto("/?test=release#tasks");
  const notice = page.getByRole("complementary", { name: "バージョン更新" });
  const launcher = page.getByRole("button", { name: "新しいバージョンがあります" });
  const advance = async () => {
    const previous = checks;
    await page.clock.fastForward(5 * 60_000 + 2000);
    await expect.poll(() => checks).toBe(previous + 1);
  };
  await advance();
  await expect(launcher).toBeHidden();
  unreachable = false;
  await advance(); // Same version
  await expect(launcher).toBeHidden();
  observed = { ...newer, sequence: 99 };
  await advance(); // Older edge / rollback
  await expect(launcher).toBeHidden();
  observed = { sequence: 101, revision: "broken" };
  await advance(); // Malformed server response
  await expect(launcher).toBeHidden();
  observed = newer;
  await advance();
  await expect(launcher).toBeVisible();
  await expect(notice).toBeHidden();
  await capture(page, "release-launcher-390");
  await launcher.click();
  await expect(notice.getByRole("link", { name: "新しいタブで開く" })).toHaveAttribute("target", "_blank");
  await capture(page, "release-notice-390");
  await page.setViewportSize({ width: 320, height: 800 });
  await page.evaluate(() => document.body.setAttribute("data-installable", ""));
  const hitbox = await launcher.boundingBox();
  expect(hitbox?.width).toBeGreaterThanOrEqual(44);
  expect(hitbox?.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(page.getByRole("button", { name: "設定を開く" })).toBeInViewport();
  await expect(notice).toBeInViewport();
  const beforeOffline = checks;
  await page.context().setOffline(true);
  await expect(launcher).toBeHidden();
  await page.clock.fastForward(5 * 60_000 + 2000);
  expect(checks).toBe(beforeOffline);
  await page.context().setOffline(false);
  await page.clock.fastForward(1000);
  await expect(launcher).toBeVisible();
  expect(checks).toBe(beforeOffline + 1);
  await launcher.click();
  await notice.getByRole("button", { name: "あとで" }).click();
  await advance();
  await expect(launcher).toBeHidden();
  observed = { sequence: 102, revision: "c".repeat(16) };
  await advance();
  await expect(launcher).toBeVisible();
  observed = newer;
  await advance();
  await expect(launcher).toBeHidden();
});

test("更新を別タブで開いてもTodoの返信下書きと現在の画面が残る", async ({ page, context }) => {
  await page.setViewportSize({ width: 1366, height: 850 });
  const { ask } = await setup(page, "release-notice-reply");
  await ask("返信内容を確認する");
  await markBoard(page);
  let observed = current, checks = 0;
  await context.route("**/api/release", (route) => {
    checks++;
    return route.fulfill({ json: observed });
  });
  // Assert the focused tab can wait without closing or reloading.
  await page.clock.install();
  await page.goto("/?test=release-draft#todo");
  const draft = page.locator("#cards textarea").first();
  await draft.fill("保存していない返信のメモ");
  const notice = page.getByRole("complementary", { name: "バージョン更新" });
  const launcher = page.getByRole("button", { name: "新しいバージョンがあります" });
  await page.clock.fastForward(2000);
  await expect.poll(() => checks).toBe(1);
  await expect(launcher).toBeHidden();
  observed = newer;
  await page.clock.fastForward(5 * 60_000 + 2000);
  await expect(launcher).toBeVisible();
  await expect(draft).toHaveValue("保存していない返信のメモ");
  await expect(draft).toBeFocused();
  await launcher.click();
  await expect(notice).toBeVisible();
  await capture(page, "release-notice-1366");
  const popupPromise = page.waitForEvent("popup");
  await notice.getByRole("link", { name: "新しいタブで開く" }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL(/#todo$/);
  await expect(page).toHaveURL(/#todo$/);
  await expect(draft).toHaveValue("保存していない返信のメモ");
  await expect(popup.locator("#cards textarea").first()).toHaveValue("");
  await popup.close();
});
