import { test, expect } from "@playwright/test";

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
