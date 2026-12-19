import { expect, test, type Page } from "@playwright/test";
import { capture, setup } from "./workflow";
import { readable, setDarkMode } from "./contrast";

const current = { sequence: 100, revision: "a".repeat(16) };
const newer = { sequence: 101, revision: "b".repeat(16) };

async function markBoard(page: Page, loaded = () => current) {
  await page.route((url) => url.pathname === "/", async (route) => {
    if (!route.request().isNavigationRequest()) return route.continue();
    const response = await route.fetch();
    const board = (await response.text())
      .replace(/<meta name="taka-release"[^>]*>/, "")
      .replace('<link rel="stylesheet" href="/live/release-notice.css">', "")
      .replace('<script type="module" src="/live/release-notice.js"></script>', "");
    const version = loaded();
    await route.fulfill({
      response,
      body: board.replace("</head>", `
        <meta name="taka-release" content="${version.sequence}:${version.revision}">
        <link rel="stylesheet" href="/live/release-notice.css">
        <script type="module" src="/live/release-notice.js"></script></head>`),
    });
  });
}

test("最新版の案内は古い画面や失敗時に出さず、保留と次の新バージョンを区別する", async ({ page }) => {
  await setup(page, "release-notice-prompt");
  await setDarkMode(page);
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
  const notice = page.getByRole("region", { name: "バージョン更新" });
  const profile = page.getByRole("button", { name: "設定を開く" });
  const dot = page.locator("#profile[data-release-available]");
  const entry = page.getByRole("button", { name: "更新する", exact: true });
  const advance = async () => {
    const previous = checks;
    await page.clock.fastForward(5 * 60_000 + 2000);
    await expect.poll(() => checks).toBe(previous + 1);
  };
  await advance();
  await expect(dot).toHaveCount(0);
  unreachable = false;
  await advance(); // Same version
  await expect(dot).toHaveCount(0);
  observed = { ...newer, sequence: 99 };
  await advance(); // Older edge / rollback
  await expect(dot).toHaveCount(0);
  observed = { sequence: 101, revision: "broken" };
  await advance(); // Malformed server response
  await expect(dot).toHaveCount(0);
  const profileBox = await profile.boundingBox();
  observed = newer;
  await advance();
  await expect(dot).toBeVisible();
  expect(await profile.boundingBox()).toEqual(profileBox);
  await expect(notice).toBeHidden();
  await expect(entry).toBeHidden();
  await capture(page, "release-account-dot-390");
  await profile.click();
  await expect(entry).toBeVisible();
  await readable(entry);
  await expect(notice).toBeHidden();
  await capture(page, "release-account-menu-390");
  await entry.click();
  await readable(notice.getByRole("link", { name: "新しいタブで開く" }));
  await expect(notice.getByRole("link", { name: "新しいタブで開く" })).toHaveAttribute("target", "_blank");
  await capture(page, "release-notice-390");
  await page.setViewportSize({ width: 320, height: 800 });
  await page.evaluate(() => document.body.setAttribute("data-installable", ""));
  const hitbox = await entry.boundingBox();
  expect(hitbox?.width).toBeGreaterThanOrEqual(44);
  expect(hitbox?.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(profile).toBeInViewport();
  await expect(notice).toBeInViewport();
  const beforeOffline = checks;
  await page.context().setOffline(true);
  await expect(dot).toHaveCount(0);
  await page.clock.fastForward(5 * 60_000 + 2000);
  expect(checks).toBe(beforeOffline);
  await page.context().setOffline(false);
  await page.clock.fastForward(1000);
  await expect(dot).toBeVisible();
  expect(checks).toBe(beforeOffline + 1);
  await expect(entry).toBeVisible();
  await entry.click();
  await notice.getByRole("button", { name: "あとで" }).click();
  await expect(entry).toBeHidden();
  await advance();
  await expect(dot).toHaveCount(0);
  observed = { sequence: 102, revision: "c".repeat(16) };
  await advance();
  await expect(dot).toBeVisible();
  observed = newer;
  await advance();
  await expect(dot).toHaveCount(0);
});

test("更新を別タブで開いてもTodoの返信下書きと現在の画面が残る", async ({ page, context }) => {
  await page.setViewportSize({ width: 1366, height: 850 });
  const { ask } = await setup(page, "release-notice-reply");
  await ask("返信内容を確認する");
  let loaded = current;
  await markBoard(page, () => loaded);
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
  const notice = page.getByRole("region", { name: "バージョン更新" });
  const profile = page.getByRole("button", { name: "設定を開く" });
  const dot = page.locator("#profile[data-release-available]");
  const entry = page.getByRole("button", { name: "更新する", exact: true });
  await page.clock.fastForward(2000);
  await expect.poll(() => checks).toBe(1);
  await expect(dot).toHaveCount(0);
  observed = newer;
  await page.clock.fastForward(5 * 60_000 + 2000);
  await expect(dot).toBeVisible();
  await expect(draft).toHaveValue("保存していない返信のメモ");
  await expect(draft).toBeFocused();
  await profile.click();
  await entry.click();
  await expect(notice).toBeVisible();
  await expect(notice.getByText(/未送信の入力/)).toBeFocused();
  await capture(page, "release-notice-1366");
  const popupPromise = page.waitForEvent("popup");
  await notice.getByRole("link", { name: "新しいタブで開く" }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL(/#todo$/);
  await expect(page).toHaveURL(/#todo$/);
  await expect(draft).toHaveValue("保存していない返信のメモ");
  await expect(popup.locator("#cards textarea").first()).toHaveValue("");
  await popup.close();

  // Explicitly update in place, retaining the current route (also the PWA entry).
  loaded = newer;
  const navigation = page.waitForEvent("framenavigated", { predicate: (frame) => frame === page.mainFrame() });
  await notice.getByRole("button", { name: "この画面を更新" }).click();
  await navigation;
  await expect(page).toHaveURL(/#todo$/);
  await expect(page.locator('meta[name="taka-release"]')).toHaveAttribute("content", `${newer.sequence}:${newer.revision}`);
  await expect(dot).toHaveCount(0);
  await expect(draft).toHaveValue("");
});

for (const mode of ["display-mode", "ios-standalone"] as const) {
  test(`単独起動 (${mode}) では別タブを案内せず、保留または同じ画面を更新できる`, async ({ page, context }) => {
    await setup(page, `release-${mode}`);
    await page.addInitScript((mode) => {
      if (mode === "ios-standalone") {
        Object.defineProperty(navigator, "standalone", { value: true });
      } else {
        const matchMedia = window.matchMedia.bind(window);
        window.matchMedia = (query) => matchMedia(query === "(display-mode: standalone)" ? "all" : query);
      }
    }, mode);
    let loaded = current;
    await markBoard(page, () => loaded);
    let observed = newer;
    await context.route("**/api/release", (route) => route.fulfill({ json: observed }));
    await page.clock.install();
    await page.goto("/?test=pwa-release#tasks");
    await expect(page.getByRole("heading", { name: "タスク一覧" })).toBeVisible();
    await page.clock.fastForward(2000);
    await expect(page.locator("#profile[data-release-available]")).toBeVisible();
    const profile = page.getByRole("button", { name: "設定を開く" });
    const entry = page.getByRole("button", { name: "更新する", exact: true });
    const panel = page.getByRole("region", { name: "バージョン更新" });
    await profile.click();
    await entry.click();
    await expect(panel.getByText(/未送信の入力/)).toBeFocused();
    await expect(panel.locator("a")).toBeHidden();
    await expect(panel.getByRole("button", { name: "この画面を更新" })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "アプリを更新" })).toBeVisible();
    if (mode === "display-mode") await capture(page, "release-standalone-390");
    await panel.getByRole("button", { name: "あとで" }).click();
    await expect(entry).toBeHidden();
    await expect(page).toHaveURL(/#tasks$/);
    await expect(page.locator('meta[name="taka-release"]')).toHaveAttribute("content", `${current.sequence}:${current.revision}`);
    observed = { sequence: 102, revision: "c".repeat(16) };
    await page.clock.fastForward(302000);
    await expect(entry).toBeVisible();
    await entry.click();
    loaded = observed;
    await Promise.all([
      page.waitForEvent("framenavigated", { predicate: (frame) => frame === page.mainFrame() }),
      panel.getByRole("button", { name: "アプリを更新" }).click(),
    ]);
    await expect(page).toHaveURL(/#tasks$/);
    await expect(page.locator('meta[name="taka-release"]')).toHaveAttribute("content", `${loaded.sequence}:${loaded.revision}`);
    expect(context.pages()).toHaveLength(1);
  });
}
