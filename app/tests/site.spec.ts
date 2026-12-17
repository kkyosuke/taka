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

test("スマホとPCでベータ版チップと見出しを表示し、TAKAにログインできる", async ({
  page,
}) => {
  await page.goto("/");
  const banner = page.getByRole("banner");
  const chip = banner.getByText("ベータ版");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveCSS("-webkit-text-stroke-width", "0px");
  await expect(title).toHaveCSS("font-weight", "700");
  for (const width of [320, 375, 390, 430, 768, 920, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(chip).toBeVisible();
    const logo = (await banner.locator('img[alt="taka"]').boundingBox())!;
    const tag = (await chip.boundingBox())!;
    const login = (await banner
      .getByRole("link", { name: "ログイン" })
      .boundingBox())!;
    expect(tag.x).toBeGreaterThan(logo.x + logo.width);
    expect(tag.x + tag.width).toBeLessThan(login.x);
    expect(await banner.evaluate((e) => e.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await banner.getByRole("link", { name: "ログイン" }).click();
  await expect(
    page.getByRole("heading", { name: "TAKAにログイン" }),
  ).toBeVisible();
  await expect(page.getByRole("img", { name: "ハヤテ" })).toBeVisible();
});
