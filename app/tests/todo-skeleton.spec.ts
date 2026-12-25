import { expect, test, type Locator } from "@playwright/test";
import { agentClient, loginByAPI, registerAgent } from "./task-client";

const position = (locator: Locator) => locator.evaluate((el) => {
  const { x, y } = el.getBoundingClientRect();
  return { x, y };
});

for (const mobile of [true, false]) {
  test.describe(mobile ? "Android" : "PC", () => {
    test.use({
      viewport: mobile ? { width: 393, height: 820 } : { width: 1366, height: 920 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: mobile ? "reduce" : "no-preference",
      extraHTTPHeaders: { "x-forwarded-for": mobile ? "192.0.2.211" : "192.0.2.212" },
    });
    test("初回の返信待ちを読み込み表示し、ドラフトの更新には使わない", async ({ page }) => {
      await loginByAPI(page.request, `todo-skeleton-${mobile}@example.test`);
      const { token } = await registerAgent(page, "Todo表示");
      const api = agentClient(page, token);
      const { id } = await api("", { title: "今回の質問" }, 201);
      await api(`/${id}/claim`, { assignedOnly: false });
      await api(`/${id}/questions`, { version: 1, message: "続けてもいいですか？" });
      const endpoint = "**/api/tasks/board";
      let release!: () => void;
      const first = new Promise<void>((resolve) => { release = resolve; });
      await page.route(endpoint, async (route) => {
        await first;
        await route.continue();
      }, { times: 1 });
      try {
        await page.goto("/app?todo-skeleton-test=1#todo");
        const cards = page.locator("#cards");
        const nav = page.getByRole("navigation", { name: "メイン" });
        const profile = page.getByRole("button", { name: "設定を開く" });
        const skeleton = cards.locator(".todo-skeleton").filter({ visible: true });
        await expect(skeleton).toHaveCount(mobile ? 0 : 2);
        const banner = page.locator(".todo-compact-banner");
        await expect(banner).toBeHidden();
        if (mobile) {
          await expect(page.locator("#mobile-sky")).toHaveAttribute("aria-hidden", "true");
          await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
          expect(await page.locator("#page-todo").evaluate((el) =>
            getComputedStyle(el, "::before").backgroundImage)).toContain("/brand/mascot.svg");
        }
        await expect(cards).toHaveAttribute("aria-busy", "true");
        await expect(cards.locator(".todo-loading")).toHaveAttribute("aria-hidden", "true");
        await expect(page.getByRole("status").filter({ hasText: "返信待ちのタスクを読み込んでいます" })).toHaveCount(1);
        await expect(page.getByText("返信待ちはありません")).toBeHidden();
        await expect(cards.locator("button, textarea, input, a, [tabindex]")).toHaveCount(0);
        if (!mobile) {
          expect(
            await skeleton.first().locator(".todo-skeleton-title").evaluate((el) =>
              getComputedStyle(el, "::after").animationName,
            ),
          ).toBe("taka-skeleton-shimmer");
          const titles = skeleton.locator(".todo-skeleton-title");
          expect((await position(titles.first())).y).toBe((await position(titles.last())).y);
        }
        const fixed = await Promise.all([position(nav), position(profile)]);
        await page.screenshot({
          path: test.info().outputPath(mobile ? "todo-loading-android.png" : "todo-loading-desktop.png"),
          animations: "disabled",
        });

        release();
        const task = cards.locator("article.card").first();
        await expect(task).toContainText("今回の質問");
        await expect(cards.locator(".todo-skeleton")).toHaveCount(0);
        await expect(cards).not.toHaveAttribute("aria-busy", "true");
        expect(await Promise.all([position(nav), position(profile)])).toEqual(fixed);
        if (mobile) {
          await expect(banner).toBeHidden();
          expect((await task.boundingBox())!.height).toBeGreaterThan(300);
          await page.screenshot({ path: test.info().outputPath("todo-active-android.png"), animations: "disabled" });
        }

        let refresh!: () => void;
        const next = new Promise<void>((resolve) => { refresh = resolve; });
        await page.route(endpoint, async (route) => {
          await next;
          await route.continue();
        }, { times: 1 });
        const started = page.waitForRequest("**/api/tasks/board");
        const settled = page.evaluate(() =>
          (window as typeof window & { takaBoard: { sync(): Promise<unknown> } }).takaBoard.sync(),
        );
        try {
          await started;
          const field = cards.getByRole("textbox");
          await field.fill("返信の下書き");
          await expect(field).toBeFocused();
          await expect(cards.locator(".todo-skeleton")).toHaveCount(0);
          refresh();
          await settled;
          await expect(field).toHaveValue("返信の下書き");
          await expect(field).toBeFocused();
        } finally {
          refresh();
          await settled;
        }
      } finally {
        release();
      }
    });
  });
}

test("Todoの取得エラーと空状態を読み込みカードと区別し、再試行できる", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.213" });
  await loginByAPI(page.request, "todo-skeleton-retry@example.test");
  await registerAgent(page, "Todo表示");
  await page.route("**/api/tasks/board", (route) => route.fulfill({
    status: 503,
    json: { error: "取得失敗" },
  }), { times: 1 });
  await page.goto("/app?todo-skeleton-retry=1#todo");
  const cards = page.locator("#cards");
  await expect(cards.getByRole("alert")).toHaveText(/タスクを取得できませんでした/);
  await expect(cards.locator(".todo-skeleton")).toHaveCount(0);
  await expect(page.locator(".todo-compact-banner")).toBeHidden();
  await expect(cards).not.toHaveAttribute("aria-busy", "true");
  await expect(page.getByText("返信待ちはありません")).toHaveCount(0);
  let release!: () => void;
  const retry = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/tasks/board", async (route) => {
    await retry;
    await route.continue();
  }, { times: 1 });
  try {
    await cards.getByRole("button", { name: "再読み込み" }).click();
    await expect(page.locator(".todo-compact-banner")).toBeHidden();
    await expect(page.locator("#mobile-sky")).toBeVisible();
    await expect(page.locator("#todo-load-status")).toHaveText("返信待ちのタスクを読み込んでいます");
    await expect(cards.locator(".todo-skeleton").filter({ visible: true })).toHaveCount(0);
    await expect(cards).toHaveAttribute("aria-busy", "true");
    await expect(cards.getByRole("alert")).toHaveCount(0);
    release();
    await expect(page.locator(".todo-compact-banner")).toContainText("返信待ち 0件");
    await expect(cards).not.toHaveAttribute("aria-busy", "true");
    await expect(cards.locator(".todo-skeleton")).toHaveCount(0);
  } finally {
    release();
  }
});
