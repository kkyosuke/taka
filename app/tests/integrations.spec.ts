import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";
import { readable, setDarkMode } from "./contrast";

for (const width of [390, 1280]) {
  test(`外部連携の追加では空の案内だけを表示し、閉じても0件のまま（${width}px）`, async ({ page, baseURL }) => {
    const mobile = width === 390;
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await setup(page, "integrations-" + width);
    if (mobile) await setDarkMode(page);
    await page.goto("/#tasks");
    await page.locator("#profile").click();
    if (!mobile) {
      await page.locator("#settings-menu").getByRole("link", { name: "アカウント設定" }).click();
      await expect(page).toHaveURL(/#account$/);
    }
    const requests: string[] = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if ((url.protocol.startsWith("http") && url.origin !== new URL(baseURL!).origin) ||
        url.pathname.startsWith("/api/account/github")) requests.push(url.pathname);
    });
    const menu = page.locator(mobile ? "#settings-menu" : "#page-settings aside");
    await menu.getByRole("link", { name: "外部連携" }).click();
    await expect(page).toHaveURL(/#integrations$/);
    const list = page.locator("#settings-content");
    const count = list.getByRole("heading", { name: "サービス 0" });
    const add = list.getByRole("button", { name: "サービスを追加" });
    const picker = page.getByRole("dialog", { name: "サービスを追加" });
    const close = picker.getByRole("button", { name: "閉じる" });
    const message = "現在、連携できるサービスはありません。";
    await expect(count).toBeVisible();
    await expect(list.getByText("追加したサービスはありません。")).toBeVisible();
    await expect(picker).toBeHidden();
    await capture(page, "services-" + width);
    await add.click();
    await expect(picker).toHaveAccessibleDescription(message);
    await readable(picker.getByText(message));
    await expect(picker.getByRole("button")).toHaveCount(1);
    await expect(picker.getByRole("link")).toHaveCount(0);
    await expect(close).toBeFocused();
    await capture(page, "services-empty-" + width);
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 568 });
      expect(await picker.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await capture(page, "services-empty-320");
    }
    await close.click();
    await expect(add).toBeFocused();
    await add.press("Enter");
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    await expect(count).toBeVisible();
    await add.click();
    await page.goBack();
    await expect(picker).toBeHidden();
    await expect(page).toHaveURL(/#tasks$/);
    expect(requests).toEqual([]);
  });
}
