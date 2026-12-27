import { expect, test } from "@playwright/test";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.243" },
});

test("初回描画から中央の鷹の左右に同じ余白を確保する", async ({ page }) => {
  await login(page, "mobile-spacing@example.test");
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const entry = "**/live/bundles/board-app.*.bundle.js";
  const requested = page.waitForRequest(entry);
  await page.route(entry, async route => {
    await gate;
    await route.continue();
  });
  const nav = page.locator("nav");
  const centers = () => nav.locator(":scope > *").evaluateAll(items =>
    items.map(item => {
      const rect = item.getBoundingClientRect();
      return rect.x + rect.width / 2;
    }));
  await page.goto("/app?cold#tasks", { waitUntil: "commit" });
  try {
    await requested;
    // The DOM can have geometry before render-blocking stylesheets have loaded.
    // Measure the first painted layout while the app script is still gated.
    await page.waitForFunction(() =>
      performance.getEntriesByName("first-contentful-paint").length > 0);
    await expect(nav).toBeVisible();
    await expect(nav.locator(".mobile-board-nav[hidden]")).toHaveCount(0);
    await expect(nav.locator(".mobile-board-nav")).toHaveCount(2);
    await expect(page.locator("#mobile-new-request")).toBeVisible();
    await expect(page.locator("#mobile-notices-link")).toBeVisible();
    const before = await centers();
    resume();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("#mobile-new-request")).toBeVisible();
    expect(await centers()).toEqual(before);
    for (const width of [320, 375, 390, 430]) {
      await page.setViewportSize({width, height: 844});
      const [left, add, todo, plans, right] = await centers();
      expect(Math.abs(left + right - width)).toBeLessThan(1);
      expect(Math.abs(add + plans - width)).toBeLessThan(1);
      expect(Math.abs(todo - width / 2)).toBeLessThan(1);
      // The orb is about 40px wider than a side icon.
      expect(todo - add - (add - left)).toBeGreaterThan(12);
      expect(todo - add - (add - left)).toBeLessThan(24);
    }
  } finally {
    resume();
  }
});

test("本人情報の読み込み中は仮名を出さず、詳細のタグで題名を動かさない", async ({page}) => {
  await loginByAPI(page.request, "mobile-detail-stable@example.test");
  const api = agentClient(page, (await registerAgent(page, "確認用")).token);
  const { id } = await api("", { title: "タイトルの末尾がタグと重なる幅でも最初から同じ位置で折り返す" }, 201);
  await page.route("**/api/auth/get-session", route => route.abort());
  await page.goto("/app?stable#tasks");
  await expect(page.locator("#profile .initials")).toBeEmpty();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/" + id, async route => {
    await gate;
    await route.continue();
  });
  await page.locator("#list .task-list-detail").first().click();
  const title = page.locator("#w-title");
  await expect(title).toBeVisible();
  const before = await title.boundingBox();
  release();
  await expect(page.locator("#w02 .w-info")).toBeVisible();
  expect(await title.boundingBox()).toEqual(before);
});

test("時間帯が変わっても操作位置は固定", async ({page}) => {
  await loginByAPI(page.request, "mobile-daylight@example.test");
  await page.goto("/app?daylight#tasks");
  const sky = page.locator("#mobile-sky");
  const search = page.getByRole("searchbox");
  await expect(search).toBeVisible();
  const before = await search.boundingBox();
  for (const [hour, light] of [[4, "night"], [5, "morning"], [9, "day"], [16, "evening"], [19, "night"]] as const) {
    await page.clock.setFixedTime(new Date(2026, 1, 1, hour));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(sky).toHaveAttribute("data-light", light);
    expect(await search.boundingBox()).toEqual(before);
  }
});
