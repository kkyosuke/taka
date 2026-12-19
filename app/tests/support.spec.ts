import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { authenticate, confirmPolicies, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.238" } });

test("スマホの問い合わせ再送と本人確認。PCの運営だけが一覧・本文を閲覧できる", async ({ page, browser, baseURL }) => {
  expect((await page.request.post("/api/support", {
    headers: { origin: baseURL! }, data: { id: randomUUID(), subject: "未認証", body: "入力" },
  })).status()).toBe(401);
  expect((await page.request.get("/admin/support", { maxRedirects: 0 })).status()).toBe(307);
  await authenticate(page, "support-synthetic@example.test");
  await confirmPolicies(page);
  const agent = await registerAgent(page, "合成テスト");
  expect((await page.request.post("/api/support", {
    headers: { origin: baseURL!, authorization: "Bearer " + agent.token }, data: {},
  })).status()).toBe(403);
  await page.setViewportSize({ width: 390, height: 844 });
  if (process.env.TAKA_SUPPORT_SCREENSHOTS) await page.screenshot({ path: test.info().outputPath("support-account-390.png"), fullPage: true });
  await page.getByRole("link", { name: /サポートに問い合わせ/ }).click();
  const title = "一覧画面の表示について";
  const body = "サンプルの問い合わせです。\n記号 <見本> と改行を確認します。";
  await page.getByLabel("件名").fill(title);
  await page.getByLabel("お問い合わせ内容").fill(body);
  if (process.env.TAKA_SUPPORT_SCREENSHOTS) await page.screenshot({ path: test.info().outputPath("support-form-390.png"), fullPage: true });
  const route = "**/api/support";
  await page.route(route, async (request) => {
    const submission = request.request().postDataJSON();
    const saved = await page.request.post("/api/support", {
      headers: { origin: baseURL! }, data: submission,
    });
    expect(saved.status(), await saved.text()).toBe(200);
    await request.fulfill({ status: 503, json: { error: "送信を確認できませんでした" } });
  }, { times: 1 });
  await page.getByRole("button", { name: "問い合わせを送信" }).click();
  await expect(page.locator(".support-form").getByRole("alert")).toContainText("送信を確認できませんでした");
  await expect(page.getByLabel("お問い合わせ内容")).toHaveValue(body);
  await page.getByRole("button", { name: "問い合わせを送信" }).click();
  await expect(page.locator(".support-form").getByRole("status")).toContainText("受け付けました");
  await expect(page.getByLabel("件名")).toBeEmpty();
  expect((await page.request.get("/admin/support")).status()).toBe(404);
  const operator = await browser.newPage({ baseURL, viewport: { width: 1280, height: 850 },
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.239" } });
  try {
    await authenticate(operator, "operator@example.test");
    if (await operator.getByRole("checkbox", { name: "利用規約に同意する" }).count()) await confirmPolicies(operator);
    await operator.goto("/admin");
    await operator.getByRole("link", { name: "お問い合わせ", exact: true }).click();
    await expect(operator.getByRole("heading", { name: "お問い合わせ管理" })).toBeVisible();
    await expect(operator.getByRole("link", { name: title })).toHaveCount(1);
    await expect(operator.locator(".support-list")).not.toContainText("サンプルの問い合わせです。");
    if (process.env.TAKA_SUPPORT_SCREENSHOTS) await operator.screenshot({ path: test.info().outputPath("support-inbox-1280.png"), fullPage: true });
    await operator.getByRole("link", { name: title }).click();
    await expect(operator.locator(".support-message")).toHaveText(body);
    await expect(operator.getByText(/送信者：.*support-synthetic@example.test/)).toBeVisible();
    if (process.env.TAKA_SUPPORT_SCREENSHOTS) await operator.screenshot({ path: test.info().outputPath("support-detail-1280.png"), fullPage: true });
    expect((await page.request.get(operator.url())).status()).toBe(404);
    // A global platform editor still cannot read private support.
    const editor = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": "198.51.100.240" } });
    try {
      await authenticate(editor, "support-editor@example.test");
      await confirmPolicies(editor);
      const grant = await operator.request.post("/api/admin", {
        headers: { origin: baseURL! },
        data: { action: "add", email: "support-editor@example.test", role: "editor" },
      });
      expect(grant.status()).toBe(200);
      expect((await editor.request.get("/admin/support")).status()).toBe(404);
      expect((await editor.request.get(operator.url())).status()).toBe(404);
      await editor.goto("/admin");
      await expect(editor.getByRole("link", { name: "お問い合わせ", exact: true })).toHaveCount(0);
    } finally {
      await editor.close();
    }
  } finally {
    await operator.close();
  }
});
