import { expect, test, type Locator } from "@playwright/test";
import { capture } from "./workflow";
import { agentClient, login, registerAgent } from "./task-client";

const spot = async (el: Locator) => {
  const box = await el.boundingBox();
  expect(box).not.toBeNull();
  return { x: box!.x, y: box!.y };
};

for (const [width, ip] of [[320, 206], [390, 201], [1280, 207], [1366, 202]]) {
  test(`遅いボード取得で画面を切り替えても固定UIは動かない (${width}px)`, async ({
    page,
  }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `192.0.2.${ip}` });
    await page.setViewportSize({ width, height: width === 320 ? 700 : 900 });
    await page.emulateMedia({ reducedMotion: width === 1280 ? "no-preference" : "reduce" });
    await login(page, `board-loading-${width}@example.test`);
    const origin = new URL(page.url()).origin;
    expect(
      (await page.request.post("/api/tasks/projects", {
        headers: { origin },
        data: { name: "表示確認", color: "#064ac3" },
      })).status(),
    ).toBe(200);
    const agent = await registerAgent(page, "Codex");
    const request = agentClient(page, agent.token);
    const { id } = await request("", { title: "読み込みの確認" }, 201);
    await request(`/${id}/claim`, {});
    await request(`/${id}/questions`, {
      version: 1,
      message: "続けてもいいですか？",
    });

    await page.evaluate(night => localStorage.setItem("taka.display.v1", JSON.stringify({
      theme: night ? "dark" : "light", textSize: night ? "largest" : "standard",
      companion: night ? "nagi" : "hayate",
    })), width === 320);
    await page.addInitScript(() => {
      const shifts: { startTime: number; value: number; hadRecentInput: boolean }[] = [];
      Object.defineProperty(window, "boardTestShifts", { value: shifts });
      new PerformanceObserver((entries) => {
        for (const e of entries.getEntries()) shifts.push(e as unknown as typeof shifts[number]);
      }).observe({ type: "layout-shift", buffered: true });
    });
    let requests = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/tasks/board", async (route) => {
      requests++;
      await gate;
      await route.continue();
    });
    try {
      await page.goto("/app?loading-test=1#tasks");
      const nav = page.getByRole("navigation", { name: "メイン" });
      const title = page.getByRole("heading", { name: "タスク一覧" });
      const search = page.getByRole("searchbox", { name: "タスクを検索" });
      const requestButton = page.getByRole("button", { name: "依頼する" });
      await expect(title).toBeVisible();
      if (width <= 800) await expect(requestButton).toBeHidden();
      else await expect(requestButton).toBeDisabled();
      const results = page.locator(width <= 800 ? "#list" : "#board");
      await expect(results.getByText("タスクを読み込んでいます…")).toBeVisible();
      await capture(page, "tasks-" + width);
      const pending = results.getByRole("status");
      await expect(pending.locator(width <= 800 ? ".board-pulse" : ".loading-flight")).toHaveAttribute("aria-hidden", "true");
      const animation = pending.locator(width <= 800 ? ".board-pulse" : ".flight-bird");
      await expect(animation).toHaveCSS("animation-name", width === 1280 ? "flight-lap" : "none");
      if (width <= 800) {
        await nav.getByRole("link", { name: "タスクを追加" }).click();
        const editor = page.locator("#create-editor");
        await expect(editor.getByRole("status")).toHaveText("作成画面を読み込んでいます…");
        await capture(page, "create-" + width);
      }
      await nav.getByRole("link", { name: "定期タスク" }).click();
      await expect(page.getByRole("heading", { name: "定期タスク" })).toBeVisible();
      await expect(page.locator("#plans").getByText("タスクを読み込んでいます…")).toBeVisible();
      await capture(page, "plans-" + width);
      await expect(page.locator("#plans").getByRole("status")).toContainText("定期タスクを読み込んでいます");
      await nav.getByRole("link", { name: "Todo" }).click();
      const loadingTodo = width <= 800
        ? page.locator("#mobile-sky")
        : page.locator("#cards").getByText("タスクを読み込んでいます…");
      await expect(loadingTodo).toBeVisible();
      if (width <= 800) {
        const status = page.locator("#todo-load-status");
        await expect(status).toHaveText("返信待ちのタスクを読み込んでいます");
      }
      await capture(page, "todo-" + width);
      expect(requests).toBe(1);
      await expect(page.getByText("返信待ちはありません")).toBeHidden();
      await nav.getByRole("link", { name: "タスク一覧" }).click();
      const statusNode = await pending.elementHandle();
      await search.fill("読み込み");
      expect(await statusNode.evaluate(node => node.isConnected)).toBe(true);
      await expect(search).toBeFocused();
      const fixed = [title, search, ...(width <= 800 ? [] : [requestButton]), nav.getByRole("link", { name: "定期タスク" })];
      const before = await Promise.all(fixed.map(spot));
      // Exclude any layout change attributed to the preceding key or tab action.
      await page.waitForTimeout(550);
      const start = await page.evaluate(() => performance.now());
      release();
      if (width > 800) await expect(requestButton).toBeEnabled();
      await expect(results.getByText("読み込みの確認")).toBeVisible();
      await expect(search).toHaveValue("読み込み");
      await expect(page.locator(".board-load:visible")).toHaveCount(0);
      expect(requests).toBe(1);
      await expect(search).toBeFocused();
      expect(await Promise.all(fixed.map(spot))).toEqual(before);
      const cls = await page.evaluate(async (startTime) => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        const { boardTestShifts } = window as typeof window & {
          boardTestShifts: { startTime: number; value: number; hadRecentInput: boolean }[];
        };
        return boardTestShifts.filter((s) => s.startTime >= startTime && !s.hadRecentInput)
          .reduce((total, s) => total + s.value, 0);
      }, start);
      expect(cls).toBeLessThan(0.01);
    } finally {
      release();
    }
  });
}

test("初回失敗は表示中のデータ欄だけに出て、定期タスクから再取得できる", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.203" });
  await login(page, "board-loading-retry@example.test");
  await page.route("**/api/tasks/board", (route) => route.fulfill({
    status: 503,
    json: { error: "取得失敗" },
  }), { times: 1 });
  await page.goto("/app?loading-test=1#schedules");
  const title = page.getByRole("heading", { name: "定期タスク" });
  await expect(title).toBeVisible();
  const before = await spot(title);
  const date = page.locator("#page-schedules .title time");
  const add = page.getByRole("button", { name: "定期予定を追加" });
  const positions = await Promise.all([date, add].map(spot));
  await expect(add).toBeDisabled();
  const plans = page.locator("#plans");
  await expect(plans.getByRole("alert")).toContainText("タスクを取得できませんでした。");
  await plans.getByRole("button", { name: "再読み込み" }).click();
  await expect(plans.getByText(/定期予定はまだありません/)).toBeVisible();
  await expect(add).toBeEnabled();
  expect(await spot(title)).toEqual(before);
  expect(await Promise.all([date, add].map(spot))).toEqual(positions);
});

test("初回取得が完了しても操作中の設定ダイアログを閉じない", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.204" });
  await login(page, "board-loading-dialog@example.test");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/tasks/board", async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await page.goto("/app?loading-dialog-test=1");
    await page.getByRole("button", { name: "設定を開く" }).click();
    await page.getByRole("dialog", { name: "設定", exact: true })
      .getByRole("button", { name: "ログアウト" }).click();
    const confirmation = page.getByRole("dialog", { name: "ログアウトしますか？" });
    await expect(confirmation).toBeVisible();
    release();
    await expect(page.locator("#todo-compact-setup")).toBeVisible();
    await expect(confirmation).toBeVisible();
  } finally {
    release();
  }
});
