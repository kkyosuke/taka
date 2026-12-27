import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";

test("未変更のポーリングは If-None-Match で 304 を受け取り DOM を再構築しない", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 });
  const { api } = await setup(page, "perf-etag-304");
  const created = await api("", { title: "キャッシュ確認タスク" }, 201);
  await api("/" + created.id + "/claim", { assignedOnly: false });
  await api("/" + created.id + "/progress", { version: 1, message: "初期進捗です" });

  const boardLog: Array<{ status: number; ifNoneMatch: string | undefined }> = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/tasks/board") {
      boardLog.push({
        status: response.status(),
        ifNoneMatch: response.request().headers()["if-none-match"],
      });
    }
  });

  await page.goto("/app?perf-etag=1#tasks");
  const card = page.locator("#board .card").filter({ hasText: "キャッシュ確認タスク" });
  await expect(card).toBeVisible();
  await expect.poll(() => boardLog.length).toBe(1);
  expect(boardLog[0].status).toBe(200);
  expect(boardLog[0].ifNoneMatch).toBeUndefined();

  // Keep a direct DOM reference to verify 304 avoids tearing down board cards.
  await page.evaluate(() => {
    const el = document.querySelector("#board .card");
    (window as unknown as { __perfCard?: Element | null }).__perfCard = el;
  });

  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => boardLog.length).toBe(2);
  expect(boardLog[1].ifNoneMatch).toBeTruthy();
  expect(boardLog[1].status).toBe(304);
  expect(
    await page.evaluate(() => Boolean((window as unknown as { __perfCard?: Element | null }).__perfCard?.isConnected)),
  ).toBe(true);

  // When server state changes, the next conditional poll returns 200 and updates the card.
  await api("/" + created.id + "/progress", { version: 2, message: "更新後の進捗です" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(card).toContainText("更新後の進捗です");
  await expect.poll(() => boardLog.length).toBeGreaterThanOrEqual(3);
  expect(boardLog[2].ifNoneMatch).toBeTruthy();
  expect(boardLog[2].status).toBe(200);
});

test("プレーンテキストのみのボードでは task-message.bundle.js を読み込まず、リンク出現時のみ遅延読込する", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 });
  const { api } = await setup(page, "perf-plain-msg");
  const task = await api("", { title: "通常メッセージのみ" }, 201);
  await api("/" + task.id + "/claim", { assignedOnly: false });
  await api("/" + task.id + "/progress", { version: 1, message: "問題なく進行中です。次はテストを実行します。" });

  let bundleRequests = 0;
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/live/task-message.bundle.js") bundleRequests++;
  });

  await page.goto("/app?perf-plain=1#tasks");
  const card = page.locator("#board .card").filter({ hasText: "通常メッセージのみ" });
  await expect(card).toContainText("問題なく進行中です。");
  // Open detail view as well; plain text should still skip the bundle.
  await card.getByRole("link", { name: "通常メッセージのみ" }).click();
  await expect(page.locator("#w02")).toContainText("問題なく進行中です。");
  expect(bundleRequests).toBe(0);

  // Once a URL arrives, the full renderer bundle loads on demand and links it.
  await api("/" + task.id + "/progress", { version: 2, message: "結果はこちら https://example.com/report" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator('#w02 a[href="https://example.com/report"]')).toBeVisible();
  expect(bundleRequests).toBeGreaterThanOrEqual(1);
});

test("表示中の端末レイアウトとタブだけを描画し、端末幅切替とタブ遷移に即応する", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { api, ask } = await setup(page, "perf-lazy-tabs");
  await ask("確認してほしい仕様");
  await api("", { title: "裏で進む作業" }, 201);

  await page.goto("/app?perf-lazy=1#todo");
  await expect(page.locator("#cards .deck")).toBeVisible();
  // While on Todo, hidden tasks/schedules containers have not been eagerly populated.
  await expect(page.locator("#list .row")).toHaveCount(0);
  await expect(page.locator("#board .card")).toHaveCount(0);

  // Switch to Tasks on mobile: only #list is populated, #board stays empty.
  await page.locator('nav a[href="#tasks"]').click();
  await expect(page.locator("#list .row")).toHaveCount(2);
  await expect(page.locator("#board .card")).toHaveCount(0);
  await capture(page, "perf-tasks-mobile-390");

  // Switch to PC width: #board populates and #list is cleared.
  await page.setViewportSize({ width: 1280, height: 840 });
  await expect(page.locator("#board .card")).toHaveCount(2);
  await expect(page.locator("#list .row")).toHaveCount(0);
  await capture(page, "perf-tasks-pc-1280");

  // Switch to Schedules: deferred tab renders immediately upon navigation.
  await page.locator('nav a[href="#schedules"]').click();
  await expect(page.locator("#plans")).toContainText("定期予定はまだありません");
  await capture(page, "perf-schedules-pc-1280");

  // Switch back to Todo at PC width and mobile width.
  await page.locator('nav a[href="#todo"]').click();
  await expect(page.locator("#cards .card")).toHaveCount(1);
  await capture(page, "perf-todo-pc-1280");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#cards .deck")).toBeVisible();
  await capture(page, "perf-todo-mobile-390");
});

test("雨天演出はダイアログ表示中に背面を一時停止し、動き軽減で停止する", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page, "perf-weather-gpu");
  await page.addInitScript(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", sky: "rain" }));
  });
  await page.goto("/app?perf-weather=1#todo");

  const skyPrecip = page.locator("#mobile-sky .precipitation");
  await expect(skyPrecip).toHaveCSS("animation-name", "rainfall");
  await expect(skyPrecip).toHaveCSS("animation-play-state", "running");
  await capture(page, "perf-todo-rain-390");

  // Open Hayate dialog via mobile profile menu: hidden background sky pauses while dialog weather clips cleanly.
  await page.locator("#profile").click();
  await page.locator("#settings-menu [data-ask-companion]").click();
  const dialog = page.locator(".hayate-ask[open]");
  await expect(dialog).toBeVisible();
  await expect(skyPrecip).toHaveCSS("animation-play-state", "paused");
  await expect(dialog.locator(".ask-weather")).toHaveCSS("overflow", "hidden");
  await capture(page, "perf-hayate-rain-390");

  await dialog.locator('header button[aria-label="閉じる"]').click();
  await expect(dialog).toHaveCount(0);
  await expect(skyPrecip).toHaveCSS("animation-play-state", "running");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(skyPrecip).toHaveCSS("animation-name", "none");
});

test("初回 /app はハッシュ付きバンドルを immutable で読み込み、先行取得で二重リクエストを防ぎ PWA 起動も保つ", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { api, ask } = await setup(page, "perf-bundles-preflight");
  await ask("バンドル配信後の確認質問");
  await api("", { title: "一覧の並行タスク" }, 201);

  const staticLog: Array<{ pathname: string; status: number; cacheControl: string | null }> = [];
  const boardLog: Array<{ status: number; ifNoneMatch: string | undefined }> = [];
  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (pathname === "/api/tasks/board") {
      boardLog.push({
        status: response.status(),
        ifNoneMatch: response.request().headers()["if-none-match"],
      });
      return;
    }
    if (
      pathname.startsWith("/live/") ||
      pathname.startsWith("/demo/") ||
      pathname === "/push-sw.js"
    ) {
      staticLog.push({
        pathname,
        status: response.status(),
        cacheControl: response.headers()["cache-control"] ?? null,
      });
    }
  });

  await page.goto("/app?perf-bundle=1#todo");
  expect(staticLog.map(item => item.pathname)).not.toContain("/demo/app.js");
  await expect(page.locator("#cards .deck")).toBeVisible();
  await expect(page.locator("#cards")).toContainText("バンドル配信後の確認質問");

  // Exactly one initial /api/tasks/board request (preflight consumed without duplicate fetch).
  await expect.poll(() => boardLog.length).toBe(1);
  expect(boardLog[0].status).toBe(200);
  expect(boardLog[0].ifNoneMatch).toBeUndefined();

  // Cold load uses the 2 hashed CSS bundles and hashed JS bundles with immutable 1-year caching.
  const cssRequests = staticLog.filter((item) => item.pathname.endsWith(".css"));
  const bundleCssRequests = cssRequests.filter((item) => item.pathname.startsWith("/live/bundles/"));
  const extraCssRequests = cssRequests.filter((item) => !item.pathname.startsWith("/live/bundles/"));
  expect(bundleCssRequests).toHaveLength(2);
  expect(bundleCssRequests.map((item) => item.pathname).sort()).toEqual([
    expect.stringMatching(/^\/live\/bundles\/board-base\.[a-f0-9]{10}\.css$/),
    expect.stringMatching(/^\/live\/bundles\/board-ui\.[a-f0-9]{10}\.css$/),
  ]);
  expect(bundleCssRequests.every((item) => item.cacheControl === "public, max-age=31536000, immutable")).toBe(true);
  // Release builds (CI/deploy) also load /live/release-notice.css under /live/* caching; no other unbundled CSS may load.
  const hasReleaseNotice = (await page.locator('meta[name="taka-release"]').count()) > 0;
  expect(extraCssRequests.map((item) => item.pathname)).toEqual(
    hasReleaseNotice ? ["/live/release-notice.css"] : [],
  );
  expect(
    extraCssRequests.every(
      (item) => item.cacheControl === "public, max-age=3600, stale-while-revalidate=86400",
    ),
  ).toBe(true);

  const bundleJsRequests = staticLog.filter((item) =>
    item.pathname.startsWith("/live/bundles/") && item.pathname.endsWith(".bundle.js"),
  );
  expect(bundleJsRequests.map((item) => item.pathname).sort()).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/^\/live\/bundles\/preflight\.[a-f0-9]{10}\.bundle\.js$/),
      expect.stringMatching(/^\/live\/bundles\/companion\.[a-f0-9]{10}\.bundle\.js$/),
      expect.stringMatching(/^\/live\/bundles\/board-core\.[a-f0-9]{10}\.bundle\.js$/),
      expect.stringMatching(/^\/live\/bundles\/board-runtime\.[a-f0-9]{10}\.bundle\.js$/),
      expect.stringMatching(/^\/live\/bundles\/board-app\.[a-f0-9]{10}\.bundle\.js$/),
      expect.stringMatching(/^\/live\/bundles\/hayate\.[a-f0-9]{10}\.bundle\.js$/),
    ]),
  );
  expect(bundleJsRequests.every((item) => item.cacheControl === "public, max-age=31536000, immutable")).toBe(true);

  // Subsequent focus poll still negotiates 304 Not Modified using the ETag from preflight.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => boardLog.length).toBe(2);
  expect(boardLog[1].ifNoneMatch).toBeTruthy();
  expect(boardLog[1].status).toBe(304);

  await capture(page, "perf5-todo-mobile-390");

  // Open deferred Hayate dialog on mobile to confirm hayate.*.bundle.js runs cleanly.
  await page.locator("#profile").click();
  await page.locator("#settings-menu [data-ask-companion]").click();
  const dialog = page.locator(".hayate-ask[open]");
  await expect(dialog).toBeVisible();
  await capture(page, "perf5-hayate-mobile-390");
  await dialog.locator('header button[aria-label="閉じる"]').click();
  await expect(dialog).toHaveCount(0);

  // Switch to Tasks at PC width and verify bundled styles/scripts render board cleanly.
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.locator('nav a[href="#tasks"]').click();
  await expect(page.locator("#board .card")).toHaveCount(2);
  await capture(page, "perf5-tasks-pc-1280");

  // PWA startup (?launch=home) injects /live/pwa-startup.js at <!-- pwa-startup-slot --> and clears ?launch.
  await page.setViewportSize({ width: 390, height: 844 });
  // Model an incompatible cached script at the old URL. Launch must never execute it.
  await page.route("**/demo/app.js", route => route.fulfill({
    contentType: "application/javascript",
    body: 'throw new Error("Obsolete /demo/app.js")',
  }));
  await page.goto("/app?launch=home#todo");
  expect(staticLog.map(item => item.pathname)).not.toContain("/demo/app.js");
  await expect(page.locator("#cards .deck")).toBeVisible();
  await expect(page.locator("#cards .deck")).toContainText("バンドル配信後の確認質問");
  await expect(page.locator("#cards .todo-skeleton")).toHaveCount(0);
  await expect(page.locator("#load-state")).toBeHidden();
  await expect(page).toHaveURL(/\/app#todo$/);
});

