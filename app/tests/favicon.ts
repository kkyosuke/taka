import { expect, type Page } from "@playwright/test";

export async function expectFavicon(page: Page) {
  const icons = page.locator('head link[rel="icon"]');
  await expect(icons).toHaveCount(2);
  await expect(icons.first()).toHaveAttribute("href", "/favicon.ico");
  await expect(icons.last()).toHaveAttribute("href", "/brand/icon.svg");
  await expect(icons.last()).toHaveAttribute("type", "image/svg+xml");
  await expect(icons.last()).toHaveAttribute("sizes", "any");
  await expect(
    page.locator('head link[rel="apple-touch-icon"][sizes="180x180"]'),
  ).toHaveAttribute("href", "/apple-touch-icon.png");
}
