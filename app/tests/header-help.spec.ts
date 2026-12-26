import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { capture } from "./workflow";
import { loginByAPI } from "./task-client";
import { openHayate } from "./hayate-quick";

for (const group of [
  { id: "mobile", label: "モバイル", hasTouch: true, widths: [320, 390, 800] },
  { id: "desktop", label: "デスクトップ", hasTouch: false, widths: [801, 1366] },
] as const) {
  test.describe(`質問ショートカット ${group.label}`, () => {
    test.use({ hasTouch: group.hasTouch });

    test("AIエージェント管理で隣のボタンと揃い、質問を開いて元に戻る", async ({ page }) => {
      await loginByAPI(page.request, "header-help-" + group.id + "@example.test");
      await seedDisplay(page, { theme: "light" });
      for (const width of group.widths) {
        await page.setViewportSize({ width, height: 820 });
        await page.goto(`/app?header-help=${width}#agents`);
        await expect(page.getByRole("heading", { name: "AIエージェント管理" })).toBeVisible();
        const header = page.getByRole("banner");
        const help = header.getByRole("button", { name: "ハヤテに聞く", exact: true });
        const robot = header.getByRole("button", { name: "エージェントを連携" });
        const profile = header.getByRole("button", { name: "設定を開く" });
        if (width <= 800) {
          await expect(header.locator("#ask-hayate")).toBeHidden();
          await expect(help).toHaveCount(0);
          for (const neighbor of [robot, profile]) {
            await expect(neighbor).toBeInViewport({ ratio: 1 });
            expect((await neighbor.boundingBox())!.width).toBeGreaterThanOrEqual(44);
          }
          await capture(page, "mobile-header-help-" + width);
          await profile.focus();
          await page.keyboard.press("Enter");
          const menu = page.locator("#settings-menu");
          const shortcut = menu.getByRole("button", { name: "ハヤテに聞く", exact: true });
          await expect(shortcut).toBeVisible();
          if (width === 390) await capture(page, "mobile-header-help-menu-390");
          await shortcut.press("Enter");
          const dialog = page.getByRole("dialog", { name: "ハヤテに聞く", exact: true });
          await expect(dialog).toBeVisible();
          await expect(menu).not.toBeVisible();
          await page.keyboard.press("Escape");
          await expect(dialog).toHaveCount(0);
          await expect(profile).toBeFocused();
          await expect(page).toHaveURL(/#agents$/);
          if (width === 390) {
            await openHayate(page);
            await expect(dialog).toBeVisible();
            await dialog.getByRole("button", { name: "閉じる", exact: true }).tap();
            await expect(dialog).toHaveCount(0);
            await expect(page).toHaveURL(/#agents$/);
          }
          continue;
        }
        await expect(help).toBeVisible();
        const controlBoxes = await Promise.all([help, robot, profile].map(async (control) => {
          await expect(control).toBeInViewport({ ratio: 1 });
          return (await control.boundingBox())!;
        }));
        const center = (b: { y: number; height: number }) => b.y + b.height / 2;
        const [askBox, mcpBox, profileBox] = controlBoxes;
        expect(askBox.width).toBeGreaterThanOrEqual(44);
        expect(askBox.height).toBeGreaterThanOrEqual(44);
        expect(Math.abs(center(askBox) - center(mcpBox))).toBeLessThan(1);
        expect(Math.abs(center(askBox) - center(profileBox))).toBeLessThan(1);
        expect(mcpBox.x + mcpBox.width).toBeLessThanOrEqual(askBox.x);

        const glyph = help.locator("svg");
        await expect(glyph).toHaveAttribute("aria-hidden", "true");
        const glyphStyle = (node: Element) => {
          const s = getComputedStyle(node);
          return { width: s.width, height: s.height, padding: s.padding, radius: s.borderRadius };
        };
        const helpTile = await glyph.evaluate(glyphStyle);
        expect(helpTile).toEqual(await robot.locator("svg").evaluate(glyphStyle));
        await expect(glyph).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        const questionRing = glyph.locator("circle");
        await expect(questionRing).toHaveAttribute("cx", "12");
        await expect(questionRing).toHaveAttribute("cy", "12");
        await expect(help).toHaveAttribute("aria-haspopup", "dialog");

        await robot.focus();
        await page.keyboard.press("Tab");
        await expect(help).toBeFocused();
        await expect(help).toHaveCSS("outline-style", "solid");
        await page.keyboard.press("Space");
        const dialog = page.getByRole("dialog", { name: "ハヤテに聞く", exact: true });
        await expect(dialog).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(help).toBeFocused();
        await expect(page).toHaveURL(/#agents$/);

        await robot.click();
        await expect(page.locator("#agent-guide")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page).toHaveURL(/#agents$/);
      }
    });
  });
}
