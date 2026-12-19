import { expect, test } from "@playwright/test";
import { login } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.253" }, hasTouch: true });

test("PC の選択タブは直線で示し、キーボードフォーカスとモバイルを保つ", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, "desktop-header-tab@example.test");
  const header = page.locator("body > header");
  const nav = header.getByRole("navigation", { name: "メイン" });
  const todo = nav.getByRole("link", { name: "Todo" });
  const tasks = nav.getByRole("link", { name: "タスク一覧" });
  const schedules = nav.getByRole("link", { name: "定期タスク" });
  const style = (link: typeof todo) => link.evaluate((el) => {
    const bar = getComputedStyle(el);
    const ring = getComputedStyle(el, "::after");
    return {
      radius: bar.borderRadius,
      underline: bar.borderBottomColor,
      thickness: bar.borderBottomWidth,
      outline: bar.outlineStyle,
      background: bar.backgroundColor,
      focus: el.matches(":focus-visible"),
      focusRing: ring.content !== "none" && ring.outlineStyle !== "none",
      tapColor: bar.getPropertyValue("-webkit-tap-highlight-color"),
    };
  });

  for (const width of [801, 1024, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    await tasks.click();
    await expect(tasks).toHaveAttribute("aria-current", "page");
    const active = await style(tasks);
    expect(active).toMatchObject({
      radius: "0px", thickness: "3px", outline: "none",
      background: "rgba(0, 0, 0, 0)", focus: false, focusRing: false,
    });
    expect(active.underline).not.toBe("rgba(0, 0, 0, 0)");
    expect((await style(todo)).underline).toBe("rgba(0, 0, 0, 0)");
    await todo.click();
    await expect(todo).toHaveAttribute("aria-current", "page");
    expect(await style(todo)).toMatchObject({ radius: "0px", outline: "none", focusRing: false });
  }
  await header.screenshot({ path: test.info().outputPath("desktop-header-tab-1366.png"), animations: "disabled" });
  await page.keyboard.press("Tab");
  await schedules.focus();
  expect(await style(schedules)).toMatchObject({ outline: "none", focus: true, focusRing: true });
  await page.keyboard.press("Enter");
  await expect(schedules).toHaveAttribute("aria-current", "page");
  expect((await style(schedules)).underline).not.toBe("rgba(0, 0, 0, 0)");
  await header.screenshot({ path: test.info().outputPath("desktop-header-focus-1366.png"), animations: "disabled" });

  await page.setViewportSize({ width: 390, height: 800 });
  await tasks.tap();
  await expect(tasks).toHaveAttribute("aria-current", "page");
  expect(await style(tasks)).toMatchObject({ radius: "12px", tapColor: "rgba(0, 0, 0, 0)" });
  expect(await nav.evaluate(el => {
    const marker = getComputedStyle(el, "::before");
    return [marker.height, marker.visibility];
  })).toEqual(["3px", "visible"]);
});
