import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { capture } from "./workflow";
import { localOrigin, loginByAPI } from "./task-client";

test.use({ hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.181" } });

test("適用先の取得中は前の指示を残さず再取得できる（320 / 390 / 1280px）", async ({ page }) => {
  await loginByAPI(page.request, "scope-load@example.test");
  const headers = { origin: localOrigin() };
  expect((await page.request.post("/api/tasks/projects", {
    headers, data: { name: "読書アプリ", color: "#2555dd" },
  })).ok()).toBe(true);
  const { boardId } = await (await page.request.get("/api/tasks/instructions")).json();
  expect((await page.request.patch("/api/tasks/instructions", {
    headers, data: { boardId, version: 0, instructions: "報告は日本語で。" },
  })).ok()).toBe(true);

  for (const width of [320, 390, 1280] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: width === 320 ? "reduce" : "no-preference" });
    await seedDisplay(page, width === 320 ? { theme: "dark", textSize: "largest" } : { theme: "light" });
    await page.goto("/app?scope-test=" + width + "#tasks");
    await page.locator("#profile").click();
    await page.locator("#settings-menu").getByRole("link", { name: "AIへの指示" }).click();
    const rules = page.locator("#board-instructions");
    const scope = rules.getByRole("combobox");
    const overviewConsult = rules.locator("[data-consult-overview]");
    await expect(rules.locator('button[data-hook="on_claim"] .rules-hook-status')).toHaveText("設定あり");
    await expect(rules.locator("[data-board-version]")).toHaveText("v1");
    await expect(page.locator("body")).not.toHaveAttribute("data-settings-scene");

    // 一覧画面での適用先切替エラー・不一致拒否・再取得
    let releaseSummary!: () => void;
    const summaryGate = new Promise<void>(resolve => { releaseSummary = resolve; });
    let summaryReads = 0;
    const summaryRoute = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
      if (++summaryReads === 2) {
        const result = await route.fetch();
        return route.fulfill({ json: { ...await result.json(), project_id: "other" } });
      }
      if (summaryReads > 2) return route.continue();
      await summaryGate;
      await route.fulfill({ status: 503, json: { error: "一時エラー" } });
    };
    await page.route("**/api/tasks/instructions/summary?project_id=*", summaryRoute);
    try {
      await scope.click();
      await rules.getByRole("option", { name: "読書アプリ" }).click();
      await expect(rules.locator("button.rules-hook-row")).toHaveCount(0);
      await expect(rules.locator("[data-board-version]")).toBeEmpty();
      await expect(scope).toBeDisabled();
      await expect(overviewConsult).toBeDisabled();
      await expect(rules.locator("[data-list-progress]")).toHaveText("指示を読み込んでいます", { timeout: 3000 });
      await expect(rules.locator("[data-list-progress] .taka-sk-inst-row")).toHaveCount(6);
    } finally {
      releaseSummary();
    }
    await expect(rules).toContainText("指示を取得できませんでした");
    await rules.locator("[data-reload-summary]").click();
    await expect.poll(() => summaryReads).toBe(2);
    await expect(rules.locator("[data-reload-summary]")).toBeVisible({ timeout: 3000 });
    await rules.locator("[data-reload-summary]").click();
    await expect(rules.locator('button[data-hook="on_claim"] .rules-hook-status')).toHaveText("全体適用");
    expect(summaryReads).toBe(3);
    await page.unroute("**/api/tasks/instructions/summary?project_id=*", summaryRoute);

    // ボード全体に戻して「タスクを始めるとき」詳細へ入り、詳細側の切替読み込み・履歴遅延耐性を検証
    await scope.click();
    await rules.getByRole("option", { name: "ボード全体" }).click();
    await expect(rules.locator('button[data-hook="on_claim"] .rules-hook-status')).toHaveText("設定あり");
    await rules.locator('button[data-hook="on_claim"]').click();

    const field = rules.getByRole("textbox");
    const consult = rules.locator("[data-consult]");
    const history = rules.locator("[data-history]");
    await expect(field).toBeEnabled();
    await expect(field).not.toBeFocused();
    await field.tap();
    await expect(field).toBeFocused();
    await expect(field).toHaveJSProperty("readOnly", true);
    await expect(rules.locator("[data-version]")).toHaveText("v1");

    let finishHistory!: () => void;
    const delayed = new Promise<void>(resolve => { finishHistory = resolve; });
    await page.route("**/api/tasks/instructions/history*", async route => {
      const result = await route.fetch();
      await delayed;
      await route.fulfill({ response: result });
    }, { times: 1 });
    const started = page.waitForRequest(r => r.url().includes("instructions/history"));
    await history.click();
    await started;
    await page.keyboard.press("Escape");

    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    const detailRoute = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
      if (++reads === 2) {
        const result = await route.fetch();
        return route.fulfill({ json: { ...await result.json(), project_id: "other", instructions: "別の指示" } });
      }
      if (reads > 2) return route.continue();
      await gate;
      await route.fulfill({ status: 503, json: { error: "一時エラー" } });
    };
    await page.route("**/api/tasks/instructions?project_id=*", detailRoute);
    const pos = async () => Promise.all([field, consult].map(node => node.boundingBox()));
    const before = await pos();
    try {
      await scope.click();
      await rules.getByRole("option", { name: "読書アプリ" }).click();
      await expect(field).toBeDisabled();
      await expect(field).toHaveValue("");
      await expect(rules.locator("[data-version]")).toBeEmpty();
      for (const item of [consult, scope, history]) await expect(item).toBeDisabled();
      expect(await field.evaluate(el => getComputedStyle(el, "::placeholder").opacity)).toBe("0");
      await capture(page, "switch-" + width);
      const status = rules.locator(".rules-editor [role=status]");
      await expect(status).toHaveText("指示を読み込んでいます", { timeout: 3000 });
      await expect(status).toBeInViewport();
      expect(await status.evaluate(el => getComputedStyle(el, "::before").animationName)).toBe(width === 320 ? "none" : "taka-inline-spin");
      expect(await pos()).toEqual(before);
      if (width === 390) {
        await page.setViewportSize({ width, height: 520 });
        const indicator = (await status.boundingBox())!;
        const editor = (await field.boundingBox())!;
        const orb = (await page.locator("nav .home-icon").boundingBox())!;
        expect(indicator.y).toBeGreaterThan(editor.y);
        expect(indicator.y + indicator.height).toBeLessThan(Math.min(orb.y, editor.y + editor.height));
        await capture(page, "switch-short");
        await page.setViewportSize({ width, height: 844 });
      }
    } finally {
      release();
    }
    await expect(rules).toContainText("指示を取得できませんでした");
    await expect(field).toBeDisabled();
    await rules.locator("[data-reload]").click();
    await expect.poll(() => reads).toBe(2);
    await expect(rules.locator("[data-reload]")).toBeVisible({ timeout: 3000 });
    await expect(field).toHaveValue("");
    await rules.locator("[data-reload]").click();
    await expect(field).toBeEnabled();
    await expect(field).toHaveValue("");
    await expect(field).not.toBeFocused();
    await field.tap();
    await expect(field).toBeFocused();
    expect(reads).toBe(3);
    await history.click();
    await expect(rules.locator("[data-entries]")).toHaveText("変更履歴はありません。");
    const late = page.waitForResponse(r => r.url().includes("instructions/history"));
    finishHistory();
    await (await late).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    await expect(rules.locator("[data-entries]")).toHaveText("変更履歴はありません。");
    await page.keyboard.press("Escape");
    await page.unroute("**/api/tasks/instructions?project_id=*", detailRoute);
    await scope.click();
    await rules.getByRole("option", { name: "ボード全体" }).click();
    await expect(field).toHaveValue("報告は日本語で。");
  }
});
