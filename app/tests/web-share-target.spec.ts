import { expect, test } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { loginByAPI } from "./task-client";
import { capture } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.232" },
});

test("OS 共有シートからの受け取りでシート表示・URL 消去・タスク依頼への下書き反映と登録ができる（スマホ ライト/ダーク）", async ({
  page,
}) => {
  // Unauthenticated access redirects to login.
  await page.goto("/app?share_title=未ログイン共有&share_url=https://example.test/page");
  await expect(page).toHaveURL(/\/login/);

  await loginByAPI(page.request, "share-mobile@example.test");
  await seedDisplay(page, { theme: "light" });

  // Manifest contains share_target.
  const manifestRes = await page.request.get("/taka.webmanifest");
  expect(manifestRes.ok()).toBe(true);
  const manifest = await manifestRes.json();
  expect(manifest.share_target).toEqual({
    action: "/app",
    method: "GET",
    params: { title: "share_title", text: "share_text", url: "share_url" },
  });

  const writes: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/api/tasks/")) writes.push(req.url());
  });

  // Dangerous scheme is ignored without opening the sheet.
  await page.goto("/app?share_url=javascript:alert(1)");
  await expect(page.locator("#page-todo")).toBeVisible();
  await expect(page.locator(".share-target-sheet")).toHaveCount(0);
  expect(new URL(page.url()).search).toBe("");

  // Valid share payload opens bottom sheet and immediately strips query params.
  const query = new URLSearchParams({
    share_title: "競合のモバイル機能調査メモ",
    share_text: "外出先から確認してほしいポイントをまとめました。",
    share_url: "https://example.test/reports/mobile-ux",
  });
  await page.goto("/app?" + query.toString());
  const sheet = page.locator(".share-target-sheet");
  await expect(sheet).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  await expect(sheet).toContainText("共有内容を受け取りました");
  await expect(sheet).toContainText("競合のモバイル機能調査メモ");
  await expect(sheet).toContainText("https://example.test/reports/mobile-ux");
  await capture(page, "share-sheet-mobile-390");

  // Reloading does not reopen the consumed share sheet.
  await page.reload();
  await expect(page.locator(".share-target-sheet")).toHaveCount(0);

  // Dark theme mobile screenshot & task draft handoff.
  await setDarkMode(page);
  await page.goto("/app?" + query.toString());
  await expect(sheet).toBeVisible();
  await capture(page, "share-sheet-mobile-dark-390");

  await sheet.getByRole("button", { name: "タスクを依頼する" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/#create$/);
  const titleInput = page.locator('#create-editor input[name="title"]');
  const descInput = page.locator('#create-editor textarea[name="description"]');
  await expect(titleInput).toHaveValue("競合のモバイル機能調査メモ");
  await expect(descInput).toHaveValue(
    "外出先から確認してほしいポイントをまとめました。\n\nhttps://example.test/reports/mobile-ux",
  );
  // No automatic save before explicit submit.
  expect(writes).toEqual([]);

  await page.locator('#create-editor button[type="submit"]').click();
  await expect(page.locator("#w02")).toContainText("競合のモバイル機能調査メモ");
  expect(writes.some((u) => u.includes("/api/tasks/requests"))).toBe(true);
});

test("共有シートから「相棒に相談する」を選ぶと下書き入力済みで開き、明示送信まで送信しない", async ({
  page,
}) => {
  await loginByAPI(page.request, "share-ask@example.test");
  const writes: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/api/tasks/ask")) writes.push(req.url());
  });
  await page.goto(
    "/app?share_title=" +
      encodeURIComponent("リリース前の確認事項") +
      "&share_url=" +
      encodeURIComponent("https://example.test/pr/12"),
  );
  const sheet = page.locator(".share-target-sheet");
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: /に相談する/ }).click();
  const askDialog = page.locator(".hayate-ask[open]");
  await expect(askDialog).toBeVisible();
  await expect(askDialog.getByRole("textbox")).toHaveValue(
    "リリース前の確認事項\nhttps://example.test/pr/12",
  );
  expect(writes).toEqual([]);
});

test.describe("PC", () => {
  test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 840 } });

  test("PC 幅では中央モーダルで受け取り、タスク依頼モーダルへ下書きを引き継ぐ", async ({
    page,
  }) => {
    await loginByAPI(page.request, "share-pc@example.test");
    await page.goto(
      "/app?share_title=" +
        encodeURIComponent("PC 共有リンク確認") +
        "&share_url=" +
        encodeURIComponent("https://example.test/docs/spec"),
    );
    const sheet = page.locator(".share-target-sheet");
    await expect(sheet).toBeVisible();
    await capture(page, "share-sheet-pc-1280");
    await sheet.getByRole("button", { name: "タスクを依頼する" }).click();
    const editor = page.locator("#request-editor[open]");
    await expect(editor).toBeVisible();
    await expect(editor.locator('input[name="title"]')).toHaveValue("PC 共有リンク確認");
    await expect(editor.locator('textarea[name="description"]')).toHaveValue(
      "https://example.test/docs/spec",
    );
  });
});
