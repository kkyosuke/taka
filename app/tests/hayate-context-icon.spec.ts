import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { openHayate } from "./hayate-quick";
import { confirmAsk, stubHayate } from "./hayate-provider";
import { capture, setup } from "./workflow";

test.use({ hasTouch: true });

for (const width of [390, 320, 1280]) {
  test(`@ の件数は読み上げ名とコンテキスト欄に残し、アイコン位置を保つ ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await seedDisplay(page, width === 320 ? { theme: "dark", textSize: "largest" } : { theme: "light" });
    if (width === 320) await page.emulateMedia({ reducedMotion: "reduce" });
    const { api } = await setup(page, "context-icon-" + width);
    const titles = ["会場の予約", "招待状の作成"];
    for (const title of titles) await api("", { title }, 201);
    const sent = await stubHayate(page, () => ({ text: "会場の予約状況を確認しましょう。" }));
    await page.goto("/app#tasks");
    const chat = await openHayate(page, false);
    const at = chat.locator(".hayate-context-button");
    const picker = chat.locator(".hayate-context-picker");
    const field = chat.locator(".ask-message textarea");
    const dock = chat.locator(".hayate-context-dock");
    async function check(count: number) {
      await expect(at).toHaveAccessibleName(count ? `コンテキストを追加（現在${count}件）` : "コンテキストを追加");
      await expect(at).toHaveAttribute("aria-expanded", "false");
      expect((await at.getAttribute("data-count")) ?? "").toBe(count ? String(count) : "");
      await expect(at).toHaveText("");
      await expect(dock.locator(".hayate-ctx-chip")).toHaveCount(count);
      if (count) {
        await expect(dock.locator(".hayate-dock-count")).toBeVisible();
        await expect(dock.locator(".hayate-dock-count")).toHaveText(String(count));
      }
      // Read both icons in the same animation frame as the composer moves after a reply.
      const metrics = await at.evaluate(button => {
        const box = button.getBoundingClientRect();
        const icon = button.querySelector("svg")!.getBoundingClientRect();
        const plus = button.closest("form")!.querySelector(".hayate-attach-button svg")!.getBoundingClientRect();
        return {
          width: box.width, height: box.height, icon: icon.width,
          offsetY: icon.y + icon.height / 2 - plus.y - plus.height / 2,
          offsetX: icon.x + icon.width / 2 - box.x - box.width / 2,
        };
      });
      expect(Math.min(metrics.width, metrics.height)).toBeGreaterThanOrEqual(44);
      expect(metrics.icon).toBe(21);
      expect(metrics.offsetY).toBeCloseTo(0, 0);
      expect(metrics.offsetX).toBeCloseTo(0, 0);
      console.log(width, count, metrics);
    }
    await check(0);
    await capture(page, "at-empty-" + width);
    for (const [index, title] of titles.entries()) {
      if (!index) await at.click();
      else await at.press("Enter");
      await expect(at).toHaveAttribute("aria-expanded", "true");
      await picker.getByRole("option", { name: new RegExp(title) }).click();
      await expect(picker).toBeHidden();
      await capture(page, "at-selected-" + width + "-" + (index + 1));
      await check(index + 1);
      if (!index) {
        await field.fill("何から始めましょうか？");
        await field.press("Control+Enter");
        await confirmAsk(chat);
        await expect(chat.locator(".hayate-answer")).toContainText("会場の予約状況");
        await check(1);
        await capture(page, "at-reply-" + width);
      }
    }
    await field.fill("両方の予定を整理して");
    await check(2);
    await capture(page, "at-draft-" + width);
    for (const [index, title] of titles.entries()) {
      await dock.getByRole("button", { name: new RegExp(title + ".*外す") }).click();
      await check(1 - index);
      await expect(field).toHaveValue("両方の予定を整理して");
    }
    expect(sent).toHaveLength(1);
  });
}
