import { expect, test } from "@playwright/test";
import { login } from "./task-client";

test.describe("スマホの新規依頼", () => {
  test.use({
    isMobile: true,
    hasTouch: true,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.218" },
  });

  for (const { width, route, name } of [
    { width: 320, route: "/#todo", name: "タスクを追加" },
    { width: 390, route: "/#tasks", name: "依頼する" },
  ]) {
    test(`${width}px の「${name}」は入力欄を触るまで編集フォーカスしない`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await login(page, `request-focus-${width}@example.test`);
      await page.goto(route);
      const trigger = page.getByRole("button", { name, exact: true });
      const isQuick = name === "タスクを追加";
      const editor = page.getByRole("dialog", { name: isQuick ? "QUICK作成" : "AI にタスクを依頼" });
      const heading = editor.getByRole("heading");
      const title = editor.getByLabel(isQuick ? "やりたいこと" : "タイトル");

      await page.evaluate(() => {
        const state = window as Window & { requestEditableFocus?: number };
        state.requestEditableFocus = 0;
        document.addEventListener("focusin", (event) => {
          if (
            event.target instanceof Element &&
            event.target.closest("#request-editor") &&
            event.target.matches("input, textarea, [contenteditable]")
          ) {
            state.requestEditableFocus = (state.requestEditableFocus ?? 0) + 1;
          }
        });
      });
      let submissions = 0;
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          request.url().endsWith("/api/tasks/requests")
        ) submissions++;
      });

      await trigger.tap();
      await expect(heading).toBeFocused();
      expect(await page.evaluate(() =>
        (window as Window & { requestEditableFocus?: number }).requestEditableFocus,
      )).toBe(0);
      await title.tap();
      await expect(title).toBeFocused();
      await title.fill("キーボードを自分で開く");
      await expect(title).toHaveValue("キーボードを自分で開く");

      await page.keyboard.press("Escape");
      await expect(editor).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(submissions).toBe(0);

      await trigger.tap();
      await expect(heading).toBeFocused();
      await expect(title).toHaveValue(isQuick ? "キーボードを自分で開く" : "");
      await title.tap();
      await title.fill("スマホから依頼を登録");
      await editor.getByRole("button", { name: isQuick ? "QUICK登録" : "依頼を登録" }).tap();
      await expect(
        page.locator("#w02").getByRole("heading", { name: "スマホから依頼を登録" }),
      ).toBeVisible();
      expect(submissions).toBe(1);
    });
  }
});

test("PCはタイトルから入力でき、Tab移動とEscapeで開いたボタンへ戻る", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await login(page, "request-focus-desktop@example.test");
  await page.goto("/#tasks");
  const trigger = page.getByRole("button", { name: "依頼する", exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.focus();
  await page.keyboard.press("Enter");
  const editor = page.getByRole("dialog", { name: "AI にタスクを依頼" });
  await expect(editor.getByLabel("タイトル")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(editor.getByLabel("作業内容")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
