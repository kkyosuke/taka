import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { authenticate, confirmPolicies, login, registerAgent } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.238" } });

test("ボードからの問い合わせは設定のヘッダーと昼夜の配色を保ち、アカウント設定へ戻る", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "support-display@example.test");
  for (const [theme, width] of [["dark", 390], ["light", 320], ["light", 1280]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(theme => localStorage.setItem("taka.display.v1", JSON.stringify({ theme })), theme);
    await page.goto("/?support=" + width + "#tasks");
    await page.locator("#profile").click();
    await page.getByRole("dialog", { name: "設定" }).getByRole("link", { name: "アカウント設定" }).click();
    const entry = page.getByRole("link", { name: "サポートに問い合わせ" });
    await expect(entry).toBeVisible();
    const settings = page.locator("#settings-content");
    const panel = await settings.evaluate(el => getComputedStyle(el).backgroundColor);
    const ink = await page.locator(".profile-editor summary").evaluate(el => getComputedStyle(el).color);
    await expect(entry).toHaveCSS("color", ink);
    await entry.click();
    await expect(page.getByLabel("件名")).toBeEditable();
    await capture(page, "support-" + width);
    await expect(page.locator("body > header #profile")).toBeVisible();
    await expect(settings.locator(".settings-scene h1")).toHaveText("サポートに問い合わせ");
    await expect(settings).toHaveCSS("background-color", panel);
    await expect(page.locator(".support-form label").first()).toHaveCSS("color", ink);
    const back = page.getByRole("link", { name: "アカウント設定に戻る" });
    await expect(back).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.getByLabel("件名").fill("入力の確認");
    await page.getByLabel("お問い合わせ内容").fill("問い合わせフォームの確認です。");
    if (theme === "dark") {
      await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
      await expect(page.getByLabel("件名")).toHaveCSS("color", ink);
      await expect(page.getByLabel("お問い合わせ内容")).toHaveCSS("color", ink);
    }
    if (width <= 390) {
      await page.getByRole("button", { name: "問い合わせを送信" }).click();
      const receipt = page.locator(".support-form [role=status]");
      await expect(receipt).toContainText("受け付けました");
      await expect(receipt).toBeInViewport({ ratio: 1 });
      await expect.poll(() => receipt.evaluate(el =>
        el.getBoundingClientRect().bottom <= document.querySelector("nav .home-icon")!.getBoundingClientRect().top
      )).toBe(true);
    }
    if (width === 320) await page.goBack();
    else await back.click();
    await expect(page).toHaveURL(/#account$/);
    await expect(entry).toBeVisible();
    await expect(page.locator(".support-form")).toHaveCount(0);
    await page.locator(".settings-up").click();
    await expect(page).toHaveURL(/#tasks$/);
  }
});

test("以前のボード用リンクでも入力を初回読込で消さず、設定に戻れる", async ({ page }) => {
  await login(page, "support-link@example.test");
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/tasks/board", async route => {
    await pending.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await page.goto("/account/support?from=board");
    await expect(page).toHaveURL(/\/#support$/);
    await page.getByLabel("件名").fill("読み込み中の質問");
  } finally {
    pending.resolve();
  }
  await expect(page.locator("#cards")).toHaveAttribute("data-todo-state", "ready");
  await expect(page.getByLabel("件名")).toHaveValue("読み込み中の質問");
  await page.getByRole("link", { name: "アカウント設定に戻る" }).click();
  await expect(page.getByRole("heading", { name: "アカウント設定" })).toBeVisible();
  await expect(page.locator(".support-form")).toHaveCount(0);
});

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
  await expect(page.locator(".account-heading h1")).toHaveText("サポートに問い合わせ");
  await expect(page.getByRole("link", { name: "アカウント設定に戻る" })).toHaveAttribute("href", "/account");
  await expect(page.getByLabel("件名")).toBeEditable();
  await capture(page, "support-direct-390");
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
    await expect(operator.locator("#results")).not.toContainText("サンプルの問い合わせです。");
    if (process.env.TAKA_SUPPORT_SCREENSHOTS) await operator.screenshot({ path: test.info().outputPath("support-inbox-1280.png"), fullPage: true });
    await operator.getByRole("link", { name: title }).click();
    await expect(operator.locator(".support-message")).toHaveText(body);
    await expect(operator.getByText(/送信者：.*support-synthetic@example.test/)).toBeVisible();
    if (process.env.TAKA_SUPPORT_SCREENSHOTS) await operator.screenshot({ path: test.info().outputPath("support-detail-1280.png"), fullPage: true });
    const link = new URL(operator.url());
    const inbox = await operator.request.get("/api/admin?section=support");
    expect(await inbox.text()).not.toContain(body);
    const replyText = "運営からの合成返信です。";
    await operator.getByLabel("返信内容").fill(replyText);
    await operator.getByRole("button", { name: "返信を送信" }).click();
    await expect(operator.getByText(replyText, { exact: true })).toBeVisible();
    await operator.getByRole("link", { name: "お問い合わせ一覧へ" }).click();
    await expect(operator.locator("#results")).toContainText("返信済み");
    await page.goto("/account/support/history");
    await page.getByRole("link", { name: title }).click();
    await expect(page.getByText(replyText, { exact: true })).toBeVisible();
    expect((await page.request.get(link.href)).status()).toBe(404);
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
      expect((await editor.request.get(link.href)).status()).toBe(404);
      const params = new URLSearchParams({ section: "support-detail", sender: link.searchParams.get("sender")!, id: link.searchParams.get("id")! });
      expect((await editor.request.get("/api/admin?" + params)).status()).toBe(403);
      expect((await editor.request.post("/api/admin", {
        headers: { origin: baseURL! },
        data: { action: "support.reply", userId: params.get("sender"), inquiryId: params.get("id"), id: randomUUID(), body: "拒否される返信" },
      })).status()).toBe(403);
      const otherHistory = await editor.request.get("/account/support/history?id=" + params.get("id"));
      expect(await otherHistory.text()).not.toContain(replyText);
      await editor.goto("/admin");
      await expect(editor.getByRole("link", { name: "お問い合わせ", exact: true })).toHaveCount(0);
    } finally {
      await editor.close();
    }
  } finally {
    await operator.close();
  }
});
