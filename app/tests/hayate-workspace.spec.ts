import { expect, test } from "@playwright/test";
import { openHayate } from "./hayate-quick";
import { call, stubHayate } from "./hayate-provider";
import { capture, setup } from "./workflow";

test.use({ hasTouch: true, reducedMotion: "reduce" });

for (const width of [390, 1280]) {
  test(`ハヤテの結果から最新の詳細を再取得し、会話と下書きを保つ ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { ask, api } = await setup(page, "workspace-" + width);
    const id = await ask("春のイベント告知を確認");
    await api("", { title: "イベントの会場案内を作成" }, 201);
    const sent = await stubHayate(page, () => call("search_tasks", { keyword: "イベント" }));
    await page.goto("/app");
    const chat = await openHayate(page, false);
    const field = chat.getByRole("textbox");
    await field.fill("イベントの仕事を見せて");
    await field.press("Control+Enter");
    const card = chat.locator(".hayate-result").filter({ hasText: "春のイベント" });
    await expect(card).toContainText("確認待ち");
    await expect(card).toContainText("Codex");
    await capture(page, "cards-" + width);
    await field.fill("メモを残す");
    await page.route("**/api/tasks/" + id, route => route.fulfill({ status: 503 }), { times: 1 });
    await card.tap();
    const panel = chat.locator(".hayate-workspace[open]");
    await expect(panel).toContainText("詳細を取得できませんでした");
    const close = panel.locator(".hayate-ctx-modal-close");
    const position = await close.boundingBox();
    await page.evaluate(() => {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput: boolean; value: number })[]) {
          if (!entry.hadRecentInput) document.body.dataset.shift = String(Number(document.body.dataset.shift || 0) + entry.value);
        }
      }).observe({ type: "layout-shift" });
    });
    await panel.getByText("再読み込み").click();
    await expect(panel).toContainText("この内容で公開してもよいですか？");
    await capture(page, "inspector-" + width);
    expect(await close.boundingBox()).toEqual(position);
    expect(await page.evaluate(() => Number(document.body.dataset.shift || 0))).toBeLessThan(.001);
    if (width > 960) {
      const box = (await field.boundingBox())!;
      expect(box.width).toBeGreaterThan(300);
      expect((await panel.boundingBox())!.x).toBeGreaterThan(box.x + box.width);
      await field.fill("追記したメモ");
      await page.keyboard.press("Escape");
    } else {
      const session = await page.context().newCDPSession(page);
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 100, y: 30 }] });
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 100, y: 220 }] });
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    }
    await expect(panel).toHaveCount(0);
    await expect(field).toHaveValue(width > 960 ? "追記したメモ" : "メモを残す");
    await expect(card).toBeVisible();
    expect(sent).toHaveLength(1);
  });
}

for (const width of [390, 1280]) {
  test(`相談対象を保持し、送信失敗からの再試行、履歴からの切替と解除ができる ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { api } = await setup(page, "focus-" + width);
    const a = await api("", { title: "見積書を作成" }, 201);
    const b = await api("", { title: "納品日を確認" }, 201);
    const sent = await stubHayate(page, q => q === "一覧" ? call("search_tasks", {}) : { text: "まだ未着手です。" });
    await page.goto("/app");
    const chat = await openHayate(page, false);
    const field = chat.locator(".ask-message textarea");
    const submit = async (text: string) => {
      await field.fill(text);
      await field.press("Control+Enter");
    };
    await submit("一覧");
    const pin = chat.locator(".hayate-context-inline [data-pinned]");
    const panel = chat.locator(".hayate-workspace[open]");
    await chat.locator(".hayate-result").filter({ hasText: "見積書" }).click();
    await expect(panel).toContainText("最新の経過");
    if (width < 960) await panel.getByText("チャットに戻る").click();
    await expect(pin).toContainText("見積書");
    await expect(chat.getByRole("button", { name: "質問する", exact: true })).toBeDisabled();
    expect(sent).toHaveLength(1);
    await field.fill("これどうなってる？");
    await capture(page, "selection-" + width);
    await page.route("**/api/tasks/ask", route => route.fulfill({ status: 503 }), { times: 1 });
    await field.press("Control+Enter");
    await expect(chat.locator(".hayate-answer")).toContainText("もう一度");
    await expect(pin).toHaveCount(1);
    await field.press("Control+Enter");
    await expect(chat.locator(".hayate-answer")).toHaveText("まだ未着手です。");
    await submit("この件の担当は？");
    await expect(chat.locator(".hayate-answer")).toHaveText("まだ未着手です。");
    for (const turn of sent.slice(1)) expect(turn).toMatchObject({ contexts: [{ kind: "task", taskId: a.id }] });
    expect(sent).toHaveLength(3);
    await chat.locator(".hayate-chat-history .hayate-result").filter({ hasText: "納品日" }).click();
    await expect(panel).toContainText("納品日");
    await panel.getByText("チャットに戻る").click();
    await expect(pin).toHaveCount(1);
    await submit("こっちは？");
    await expect(chat.locator(".hayate-answer")).toHaveText("まだ未着手です。");
    expect(sent.at(-1)).toMatchObject({ contexts: [{ kind: "task", taskId: b.id }] });
    await pin.locator(".hayate-ctx-remove").click();
    await submit("ありがとう");
    await expect(chat.locator(".hayate-answer")).toHaveText("まだ未着手です。");
    expect(sent.at(-1)).not.toHaveProperty("contexts");
  });
}
