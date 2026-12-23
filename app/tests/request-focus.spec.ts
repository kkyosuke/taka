import { expect, test } from "@playwright/test";
import { loginByAPI } from "./task-client";

test.describe("スマホの新規依頼", () => {
  test.use({
    isMobile: true,
    hasTouch: true,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.218" },
  });

  for (const { width, route, name } of [
    { width: 320, route: "/app#todo", name: "タスクを追加" },
    { width: 390, route: "/app#tasks", name: "タスクを追加" },
  ]) {
    test(`${width}px の「${name}」は入力欄を触るまで編集フォーカスしない`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await loginByAPI(page.request, `request-focus-${width}@example.test`);
      await page.goto(route);
      const trigger = page.getByRole("link", { name, exact: true });
      const editor = page.locator("#page-create");
      const heading = editor.getByRole("heading", { name: "作成", exact: true });
      const title = editor.getByLabel("タイトル");

      await page.evaluate(() => {
        const state = window as Window & { requestEditableFocus?: number };
        state.requestEditableFocus = 0;
        document.addEventListener("focusin", (event) => {
          if (
            event.target instanceof Element &&
            event.target.closest("#create-editor") &&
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
      await expect(page).toHaveURL(/#create$/);
      await page.goBack();
      await expect(editor).toBeHidden();
      await expect(trigger).toBeFocused();
      expect(submissions).toBe(0);

      await trigger.tap();
      await expect(heading).toBeFocused();
      await expect(title).toHaveValue("キーボードを自分で開く");
      await title.tap();
      await title.fill("スマホから依頼を登録");
      await editor.getByRole("button", { name: "依頼を登録" }).tap();
      await expect(
        page.locator("#w02").getByRole("heading", { name: "スマホから依頼を登録" }),
      ).toBeVisible();
      expect(submissions).toBe(1);
    });
  }
});

test("PCはタイトルから入力でき、Tab移動とEscapeで開いたボタンへ戻る", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.244" });
  await page.setViewportSize({ width: 1280, height: 850 });
  await loginByAPI(page.request, "request-focus-desktop@example.test");
  await page.goto("/app#tasks");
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

test("作成への直リンクは他のページを覆わず、保存前のスクロールとタブ操作を妨げない", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 660 });
  // Keep the direct-entry signup separate from the CI suite’s shared OTP throttle.
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.190" });
  await loginByAPI(page.request, "request-direct-create@example.test");
  await page.goto("/app#create");
  const create = page.locator("#page-create");
  const nav = page.getByRole("navigation", { name: "メイン" });
  await expect(create.getByRole("heading", { name: "作成", exact: true })).toBeFocused();
  await expect(create.getByRole("textbox", { name: "タイトル" })).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "タスクを追加" })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-sky-slot", "add");
  await expect(page.locator("main > section:visible")).toHaveCount(1);
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390);
  await create.getByRole("button", { name: "キャンセル" }).click();
  await expect(page).toHaveURL(/#tasks$/);
  await expect(page.getByRole("button", { name: "依頼する", exact: true })).toBeHidden();
  await nav.getByRole("link", { name: "タスクを追加" }).click();
  await create.getByRole("textbox", { name: "タイトル" }).fill("直接開いた作成の下書き");
  await nav.getByRole("link", { name: "定期タスク" }).click();
  await expect(page).toHaveURL(/#schedules$/);
  await page.goBack();
  await expect(create.getByRole("textbox", { name: "タイトル" })).toHaveValue("直接開いた作成の下書き");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/tasks/requests", async (route) => {
    await gate;
    await route.continue();
  }, { times: 1 });
  try {
    await create.getByRole("button", { name: "依頼を登録" }).click();
    await expect(create.locator("form")).toHaveAttribute("inert", "");
    await nav.getByRole("link", { name: "定期タスク" }).click();
    await page.goBack();
    await expect(create.locator("form")).toHaveAttribute("inert", "");
  } finally { release(); }
  await expect(page.locator("#w02").getByRole("heading", { name: "直接開いた作成の下書き" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#tasks$/);
});
