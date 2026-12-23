import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { capture, fetchUnconditional } from "./workflow";
import { localOrigin, loginByAPI } from "./task-client";

test.use({ hasTouch: true });

test("指示の相談は明示送信まで下書きに留める（320 / 390 / 1280px）", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginByAPI(page.request, "layout-rules@example.test");
  const headers = { origin: localOrigin() };
  const project = await (await page.request.post("/api/tasks/projects", {
    headers, data: { name: "読書アプリ", color: "#2555dd" },
  })).json();
  const { boardId } = await (await page.request.get("/api/tasks/instructions")).json();
  const secret = "進捗は結論から、短く報告してください。";
  expect((await page.request.patch("/api/tasks/instructions", {
    headers, data: { boardId, version: 0, instructions: secret, project_id: project.id },
  })).ok()).toBe(true);
  const writes: string[] = [];
  page.on("request", req => {
    if (req.url().includes("/api/tasks/instructions") && req.method() !== "GET") writes.push(req.method());
  });
  await page.route("**/api/tasks/board", async route => {
    const response = await fetchUnconditional(route);
    await route.fulfill({ response, json: { ...await response.json(), hayateUsesGemini: true } });
  });

  // 390px は末尾で boardId 切替モックを追加するため最後に検証する。
  for (const width of [320, 1280, 390] as const) {
    await page.setViewportSize({ width, height: 844 });
    await seedDisplay(page, width === 320 ? { theme: "dark", textSize: "largest" } : { theme: "light" });
    const sent: Record<string, unknown>[] = [];
    const askHandler = (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 503, json: { error: "テスト" } });
    };
    await page.route("**/api/tasks/ask", askHandler);
    try {
      await page.goto("/app?rule-layout=" + width + "#tasks");
      await page.locator("#profile").click();
      await page.locator("#settings-menu").getByRole("link", { name: "AIへの指示" }).click();
      const rules = page.locator("#board-instructions");
      const scope = rules.getByRole("combobox");
      const overviewConsult = rules.locator("[data-consult-overview]");
      const dialog = page.locator(".hayate-ask[open]");
      const message = dialog.getByRole("textbox");

      // 一覧画面のレイアウト確認と相談下書き
      await expect(overviewConsult).toBeEnabled();
      await expect(rules.locator("button.rules-hook-row")).toHaveCount(6);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await capture(page, "rules-list-" + width);

      // 詳細画面を開いて相談コンテキストブロック・破棄確認
      await rules.locator('button[data-hook="on_claim"]').click();
      const field = rules.getByRole("textbox");
      const consult = rules.locator("[data-consult]");
      await expect(field).toBeEnabled();
      await expect(field).toHaveJSProperty("readOnly", true, { timeout: 2500 });
      await expect(rules.getByRole("button", { name: /保存|元に戻す/ })).toHaveCount(0);
      await consult.press("Enter");
      const boardChip = dialog.locator(".hayate-context-inline .hayate-ctx-chip[data-kind=instruction]");
      await expect(boardChip).toBeVisible();
      await expect(boardChip).toContainText("タスクを始めるとき");
      await expect(boardChip).toContainText("v1");
      await expect(message).toHaveValue("");
      await expect(message).not.toBeFocused();
      await message.fill("残したい下書き");
      await page.keyboard.press("Escape");
      const discard = dialog.locator(".draft-discard[open]");
      await discard.getByRole("button", { name: "編集に戻る" }).click();
      await expect(message).toHaveValue("残したい下書き");
      await expect(boardChip).toBeVisible();
      await page.keyboard.press("Escape");
      await discard.getByText("破棄して閉じる").click();
      await expect(consult).toBeFocused();

      await scope.click();
      await rules.getByRole("option", { name: "読書アプリ" }).click();
      await expect(field).toHaveValue(secret);
      await expect(field).not.toBeFocused();
      const box = (await field.boundingBox())!;
      const button = (await consult.boundingBox())!;
      console.log("指示欄と相談ボタン", width, box.height, button.width, button.height);
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.width).toBeLessThan(box.width * .8);
      expect(box.height).toBeGreaterThanOrEqual(200);
      await expect(rules.locator(".rules-trigger-box,.rules-meta")).toHaveCount(0);
      await consult.scrollIntoViewIfNeeded();
      await capture(page, "rules-" + width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (width <= 800) {
        const gap = async () => (await page.locator("nav").boundingBox())!.y - await consult.evaluate(el => el.getBoundingClientRect().bottom);
        await consult.evaluate(el => el.scrollIntoView({ block: "center" }));
        await expect.poll(gap).toBeGreaterThanOrEqual(32);
        if (width === 390) await page.setViewportSize({ width, height: 520 });
        await consult.evaluate(el => el.scrollIntoView({ block: "center" }));
        await expect.poll(gap).toBeGreaterThanOrEqual(32);
        await consult.tap();
      } else await consult.press("Enter");
      const projectChip = dialog.locator(".hayate-context-inline .hayate-ctx-chip[data-kind=instruction]");
      await expect(projectChip).toBeVisible();
      await expect(projectChip).toContainText("タスクを始めるとき");
      await expect(projectChip).toContainText("v1");
      await expect(message).toHaveValue("");
      await expect(message).not.toBeFocused();
      await expect(dialog.locator(".ask-project-name")).toHaveText("読書アプリ");
      expect(await message.inputValue()).not.toContain(secret);
      await capture(page, "consult-" + width);
      // コンテキストブロックをクリックして全画面モーダルで閲覧し、Escape でモーダルだけ閉じる
      await projectChip.locator(".hayate-ctx-open").click();
      const modal = dialog.locator("dialog.hayate-context-modal[open]");
      await expect(modal).toBeVisible();
      await expect(modal).toContainText("タスクを始めるとき");
      await expect(modal).toContainText(secret);
      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await expect(dialog).toBeVisible();
      expect(sent).toHaveLength(0);
      await message.fill("案をください");
      await message.press("Control+Enter");
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]).toMatchObject({
        question: "案をください",
        projectId: project.id,
        boardId,
        contexts: [{ kind: "instruction", hook: "on_claim", projectId: project.id }],
      });
      expect(JSON.stringify(sent)).not.toContain(secret);
      // 503 失敗時は本文とコンテキストブロックの両方を復元して再送できる
      await expect(message).toHaveValue("案をください");
      await expect(projectChip).toBeVisible();
      if (width === 390) {
        await page.route("**/api/tasks/board", async route => {
          const response = await fetchUnconditional(route);
          await route.fulfill({ response, json: { ...await response.json(), boardId: "other", projects: [] } });
        });
        await page.route("**/api/tasks/instructions/summary*", route => route.fulfill({
          json: {
            boardId: "other",
            version: 7,
            hooks: [
              { hook: "on_pick", project_supported: false, board_configured: false, board_version: 0 },
              { hook: "on_claim", project_supported: true, board_configured: true, board_version: 7 },
              { hook: "on_resume", project_supported: true, board_configured: false, board_version: 0 },
              { hook: "before_review", project_supported: true, board_configured: false, board_version: 0 },
              { hook: "on_intake", project_supported: false, board_configured: false, board_version: 0 },
              { hook: "on_complete", project_supported: true, board_configured: false, board_version: 0 },
            ],
          },
        }));
        await page.route("**/api/tasks/instructions?*", route => route.fulfill({
          json: { boardId: "other", hook: "on_claim", instructions: "新しいボード", version: 7 },
        }));
        await page.evaluate(() => (window as unknown as { takaBoard: { sync(force: boolean): Promise<void> } }).takaBoard.sync(true));
        await expect(dialog).toHaveCount(0);
        await expect(scope).toHaveAccessibleDescription("ボード全体");
        await expect(rules.locator('button[data-hook="on_claim"] .rules-hook-status')).toHaveText("設定あり");
        await rules.locator('button[data-hook="on_claim"]').click();
        await expect(field).toHaveValue("新しいボード");
        await consult.click();
        await expect(dialog.locator(".hayate-context-inline .hayate-ctx-chip")).toContainText("v7");
        await expect(message).toHaveValue("");
        expect(sent).toHaveLength(1);
      }
    } finally {
      await page.unroute("**/api/tasks/ask", askHandler);
    }
  }
  expect(writes).toEqual([]);
});
