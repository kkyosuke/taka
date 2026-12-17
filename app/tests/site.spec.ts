import { test, expect } from "@playwright/test";
import { expectFavicon } from "./favicon";

test("公開サイトからサンプルの Todo と MCP 設定を試せる", async ({ page }) => {
  await page.goto("/");
  const demo = page.frameLocator("#preview iframe");
  await page.getByRole("banner").getByText("デモを試す").click();
  await expect(
    demo.getByText("日次コードレビュー", { exact: true }).first(),
  ).toBeVisible();
  await expect(demo.locator("body")).not.toHaveAttribute("data-authenticated");
  await page.getByRole("button", { name: "閉じる" }).click();
  await page.getByRole("button", { name: "メニューを開く" }).click();
  await page.getByRole("link", { name: "MCP接続ガイド" }).click();
  await page.getByText("接続設定のデモを開く").click();
  await demo.getByRole("link", { name: /Codex/ }).click();
  await expect(demo.getByText(/Streamable HTTP/).first()).toBeVisible();
  await page.getByRole("button", { name: "閉じる" }).click();
  await page.getByRole("button", { name: "利用規約" }).click();
  await page.getByRole("dialog").getByText("お問い合わせ").click();
  await expect(
    page.getByRole("button", { name: "下書きをコピー" }),
  ).toBeVisible();
});

test("公開サイト、デモ、認証画面で鷹のアイコンを使える", async ({ page }) => {
  for (const url of ["/", "/demo/preview.html", "/register", "/login"]) {
    await page.goto(url);
    await expectFavicon(page);
  }
  for (const [url, type] of [
    ["/favicon.ico", /^image\/(x-icon|vnd\.microsoft\.icon)/],
    ["/brand/icon.svg", /^image\/svg\+xml/],
    ["/apple-touch-icon.png", /^image\/png/],
  ] as const) {
    const response = await page.request.get(url);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(type);
  }
});
