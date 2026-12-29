import { expect, test, type Locator, type Page } from "@playwright/test";
import { capture, setup } from "./workflow";
import { readable, setDarkMode } from "./contrast";

const current = { sequence: 100, revision: "a".repeat(16) };
const newer = { sequence: 101, revision: "b".repeat(16) };
const newest = { sequence: 102, revision: "c".repeat(16) };

async function markBoard(page: Page, loaded: () => typeof current) {
  await page.route((url) => url.pathname === "/app", async (route) => {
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

async function checkNotice(notice: Locator, name = "更新する") {
  await expect(notice.getByRole("link")).toHaveCount(0);
  await expect(notice.getByRole("button")).toHaveCount(2);
  await readable(notice.getByText("新しいバージョンがあります"));
  await readable(notice.getByText(/未送信の入力/));
  await readable(notice.getByRole("button", { name, exact: true }));
  await readable(notice.getByRole("button", { name: "あとで" }));
}

async function updateHere(page: Page, version: typeof current, name = "更新する") {
  const url = page.url();
  const notice = page.getByRole("region", { name: "バージョン更新" });
  const update = notice.getByRole("button", { name, exact: true });
  await expect(update).toHaveAccessibleDescription(/未送信の入力/);
  await update.click();
  await expect(page.locator('meta[name="taka-release"]')).toHaveAttribute(
    "content", `${version.sequence}:${version.revision}`,
  );
  await expect(page).toHaveURL(url);
  await expect(page.locator("#profile[data-release-available]")).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(1);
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
    const keys = Object.keys(actual).sort();
    expect(keys.every((key) => ["revision", "sequence", "version"].includes(key))).toBe(true);
    expect(keys).toContain("revision");
    expect(keys).toContain("sequence");
    expect(actual.revision).toMatch(/^[a-f0-9]{16}$/);
    if ("version" in actual) {
      expect(actual.version).toMatch(/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
    }
  }
  let loaded = current;
  await markBoard(page, () => loaded);
  await page.clock.install({ time: new Date("2026-12-19T12:00:00Z") });
  let observed: unknown = current, unreachable = true, checks = 0;
  await page.route("**/api/release", async (route) => {
    checks++;
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers().cookie).toBeUndefined();
    if (unreachable) await route.fulfill({ status: 503, json: null });
    else await route.fulfill({ json: observed });
  });
  await page.goto("/app?test=release#tasks");
  const notice = page.getByRole("region", { name: "バージョン更新" });
  const profile = page.getByRole("button", { name: "設定を開く" });
  const dot = page.locator("#profile[data-release-available]");
  const update = notice.getByRole("button", { name: "更新する", exact: true });
  const defer = notice.getByRole("button", { name: "あとで" });
  const advance = async () => {
    const previous = checks;
    // The route counts requests on arrival, but the next poll is scheduled
    // only after the response. Don't advance past it while a request is in flight.
    const [release] = await Promise.all([
      page.waitForResponse("**/api/release"),
      page.clock.fastForward(5 * 60_000 + 2000),
    ]);
    await release.finished();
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
  await expect(profile).toHaveAccessibleDescription(/設定メニューから更新できます/);
  expect(await profile.boundingBox()).toEqual(profileBox);
  await expect(notice).toBeHidden();
  await expect(update).toBeHidden();
  await capture(page, "release-account-dot-390");
  await profile.click();
  await expect(page.locator("#settings-menu")).toHaveCSS("color-scheme", "dark");
  await checkNotice(notice);
  await capture(page, "release-notice-390");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 320, height: 800 });
  await page.evaluate(() => document.body.setAttribute("data-installable", ""));
  await profile.click();
  const menuBox = await page.locator("#settings-menu").boundingBox();
  expect(menuBox).not.toBeNull();
  for (const action of [update, defer]) {
    // WebKit IntersectionObserver can report ~0.9998 on subpixel-width buttons inside overflow:auto dialogs;
    // pair ratio: 0.99 with explicit viewport and dialog bounding-box containment checks.
    await expect(action).toBeInViewport({ ratio: 0.99 });
    const hitbox = await action.boundingBox();
    expect(hitbox).not.toBeNull();
    expect(hitbox!.x).toBeGreaterThanOrEqual(Math.max(0, menuBox!.x) - 0.5);
    expect(hitbox!.y).toBeGreaterThanOrEqual(Math.max(0, menuBox!.y) - 0.5);
    expect(hitbox!.x + hitbox!.width).toBeLessThanOrEqual(Math.min(320, menuBox!.x + menuBox!.width) + 0.5);
    expect(hitbox!.y + hitbox!.height).toBeLessThanOrEqual(Math.min(800, menuBox!.y + menuBox!.height) + 0.5);
    expect(hitbox!.width).toBeGreaterThanOrEqual(44);
    expect(hitbox!.height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(profile).toBeInViewport();
  await expect(notice).toBeInViewport();
  await capture(page, "release-notice-320");
  const beforeOffline = checks;
  await page.context().setOffline(true);
  await expect(dot).toHaveCount(0);
  await page.clock.fastForward(5 * 60_000 + 2000);
  expect(checks).toBe(beforeOffline);
  await page.context().setOffline(false);
  await page.clock.fastForward(1000);
  await expect(dot).toBeVisible();
  expect(checks).toBe(beforeOffline + 1);
  await defer.click();
  await expect(notice).toBeHidden();
  await expect(page.getByRole("dialog", { name: "設定", exact: true })).toBeVisible();
  await advance();
  await expect(dot).toHaveCount(0);
  observed = newest;
  await advance();
  await expect(dot).toBeVisible();
  observed = newer;
  await advance();
  await expect(dot).toHaveCount(0);
  observed = newest;
  await advance();
  await expect(dot).toBeVisible();
  loaded = newest;
  await updateHere(page, newest);
});

test("更新を見送るとTodoの下書きが残り、更新するを押すと同じタブで新版を読み込む", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 850 });
  const { ask } = await setup(page, "release-notice-reply");
  await ask("返信内容を確認する");
  let loaded = current;
  await markBoard(page, () => loaded);
  let observed = current, checks = 0;
  await page.route("**/api/release", (route) => {
    checks++;
    return route.fulfill({ json: observed });
  });
  // Assert the focused tab can wait without closing or reloading.
  await page.clock.install();
  await page.goto("/app?test=release-draft#todo");
  const draft = page.locator("#cards textarea").first();
  await draft.fill("保存していない返信のメモ");
  const notice = page.getByRole("region", { name: "バージョン更新" });
  const profile = page.getByRole("button", { name: "設定を開く" });
  const dot = page.locator("#profile[data-release-available]");
  await page.clock.fastForward(2000);
  await expect.poll(() => checks).toBe(1);
  await expect(dot).toHaveCount(0);
  observed = newer;
  await page.clock.fastForward(5 * 60_000 + 2000);
  await expect(dot).toBeVisible();
  await expect(draft).toHaveValue("保存していない返信のメモ");
  await expect(draft).toBeFocused();
  await profile.click();
  await checkNotice(notice);
  await expect(notice.getByRole("button", { name: "更新する" })).not.toBeFocused();
  await capture(page, "release-notice-1366");
  await notice.getByRole("button", { name: "あとで" }).click();
  await expect(dot).toHaveCount(0);
  await expect(page).toHaveURL(/#todo$/);
  await expect(draft).toHaveValue("保存していない返信のメモ");

  await page.keyboard.press("Escape");
  observed = newest;
  await page.clock.fastForward(5 * 60_000 + 2000);
  await expect(dot).toBeVisible();
  await profile.click();
  await expect(draft).toHaveValue("保存していない返信のメモ");
  loaded = newest;
  await updateHere(page, newest);
  await expect(draft).toHaveValue("");
});

for (const mode of ["display-mode", "ios-standalone"] as const) {
  test(`単独起動 (${mode}) では別タブを案内せず、保留または同じ画面を更新できる`, async ({ page }) => {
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
    await page.route("**/api/release", (route) => route.fulfill({ json: observed }));
    await page.clock.install();
    await page.goto("/app?test=pwa-release#tasks");
    await expect(page.getByRole("heading", { name: "タスク一覧" })).toBeVisible();
    await page.clock.fastForward(2000);
    await expect(page.locator("#profile[data-release-available]")).toBeVisible();
    const profile = page.getByRole("button", { name: "設定を開く" });
    const panel = page.getByRole("region", { name: "バージョン更新" });
    await profile.click();
    await checkNotice(panel, "アプリを更新");
    if (mode === "display-mode") await capture(page, "release-standalone-390");
    await panel.getByRole("button", { name: "あとで" }).click();
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(/#tasks$/);
    await expect(page.locator('meta[name="taka-release"]')).toHaveAttribute("content", `${current.sequence}:${current.revision}`);
    observed = newest;
    await page.clock.fastForward(302000);
    await expect(panel).toBeVisible();
    loaded = observed;
    await updateHere(page, loaded, "アプリを更新");
  });
}
