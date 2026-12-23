import { expect, type Locator, type Page } from "@playwright/test";

let seedCounter = 0;

// Use the same per-browser preference as 表示と振動 on the next board load.
export async function seedDisplay(page: Page, preferences: Record<string, unknown>) {
  const raw = JSON.stringify(preferences);
  if (page.url() === "about:blank") {
    const key = `__taka_seed_display_${++seedCounter}`;
    await page.addInitScript(({ key, value }: { key: string; value: string }) => {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
      localStorage.setItem("taka.display.v1", value);
    }, { key, value: raw });
    return;
  }
  await page.evaluate((value: string) => localStorage.setItem("taka.display.v1", value), raw);
}

export async function setDarkMode(page: Page) {
  await seedDisplay(page, { theme: "dark" });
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
