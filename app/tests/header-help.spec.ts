import { expect, test } from "@playwright/test";
import { setup } from "./workflow";

for (const width of [320, 390, 1366]) {
  test.describe(`質問ショートカット ${width}px`, () => {
    test.use({ viewport: { width, height: 820 }, hasTouch: width < 800 });

    test("AIエージェント管理で隣のボタンと揃い、質問を開いて元に戻る", async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));
      await setup(page, "header-help-" + width);
      await page.goto("/#agents");
      await expect(page.getByRole("heading", { name: "AIエージェント管理" })).toBeVisible();
      const header = page.getByRole("banner");
      const help = header.getByRole("button", { name: "ハヤテに聞く", exact: true });
      const robot = header.getByRole("link", { name: "MCP接続" });
      const profile = header.getByRole("button", { name: "設定を開く" });
      await expect(help).toBeVisible();
      if (width === 390 && process.env.TAKA_HELP_EVIDENCE) {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: process.env.TAKA_HELP_EVIDENCE,
          clip: { x: 0, y: 0, width, height: 220 },
          animations: "disabled",
        });
      }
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
      expect(askBox.x + askBox.width).toBeLessThanOrEqual(mcpBox.x);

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
      await page.keyboard.press("Shift+Tab");
      await expect(help).toBeFocused();
      await expect(help).toHaveCSS("outline-style", "solid");
      await page.keyboard.press("Space");
      const dialog = page.getByRole("dialog", { name: "ハヤテに聞く", exact: true });
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(help).toBeFocused();
      await expect(page).toHaveURL(/#agents$/);

      if (width < 800) {
        await help.tap();
        await expect(dialog).toBeVisible();
        await dialog.getByRole("button", { name: "閉じる", exact: true }).tap();
        await expect(dialog).toHaveCount(0);
        await expect(page).toHaveURL(/#agents$/);
      }
      await robot.click();
      await expect(page).toHaveURL(/#agents$/);

      if (width === 390) {
        await profile.tap();
        await page.locator("[data-display]:visible").tap();
        await expect(page).toHaveURL(/#display$/);
        const display = page.getByRole("main");
        await expect(display.getByRole("heading", { name: "表示と振動", level: 1 })).toBeVisible();
        await display.getByLabel("スマホの配色").selectOption("dark");
        await display.getByRole("button", { name: "この端末に保存" }).tap();
        await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
        await expect(glyph).toHaveCSS("color", "rgb(161, 200, 255)");
        await expect(robot.locator("svg")).toHaveCSS("color", "rgb(161, 200, 255)");
        await expect(glyph).toHaveCSS("background-color", "rgb(34, 57, 91)");
      }
    });
  });
}
