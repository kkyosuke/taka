import { expect, type Locator, type Page } from "@playwright/test";

// Use the same per-browser preference as 表示と振動 on the next board load.
export async function setDarkMode(page: Page) {
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark" })));
}

// Find the closest painted surface for text nested in a card or dialog.
export async function readable(label: Locator) {
  await expect(label).toBeVisible();
  const ratio = await label.evaluate((el) => {
    function luminance(color: string) {
      const [r, g, b] = color.match(/\d+/g)!.map(Number).map((value) => {
        const v = value / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const text = luminance(getComputedStyle(el).color);
    for (let node: Element | null = el; node; node = node.parentElement) {
      const bg = getComputedStyle(node).backgroundColor;
      if (bg === "rgba(0, 0, 0, 0)") continue;
      const surface = luminance(bg);
      return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
    }
    throw Error("背景色が見つかりません");
  });
  expect.soft(ratio, label.toString()).toBeGreaterThanOrEqual(4.5);
}
