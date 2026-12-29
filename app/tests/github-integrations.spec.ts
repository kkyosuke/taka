import { test, expect } from "@playwright/test";
import { authenticate, confirmPolicies } from "./task-client";
import { capture, setup } from "./workflow";
import { setDarkMode, readable } from "./contrast";

const path = "/api/account/github";

test("外部連携は同意済みの本人に限り、GitHubの拒否と再利用したstateを処理する", async ({ page, baseURL }) => {
  const { request } = page;
  const origin = new URL(baseURL!).origin;
  expect((await request.get(path)).status()).toBe(401);
  const expired = await request.get(path + "/callback?code=sample&return_to=https://other.example", { maxRedirects:0 });
  expect(expired.status()).toBe(303);
  expect(new URL(expired.headers().location, origin).href).toBe(origin + "/app#integrations/invalid");
  await authenticate(page, "github-scope@example.test");
  const pending = await request.get(path);
  expect(pending.status()).toBe(403);
  expect((await pending.json()).code).toBe("CONSENT_REQUIRED");
  await confirmPolicies(page);
  expect((await request.get(path, { headers:{ authorization:"Bearer test" } })).status()).toBe(401);
  for (const method of ["DELETE", "PUT", "POST"]) {
    expect((await request.fetch(path, { method, headers:{ origin:"https://other.example" } })).status()).toBe(403);
  }
  const response = await request.get(path);
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(await response.json()).toEqual({ added:false, status:"available", login:null });
  expect((await request.post(path, { headers:{ origin } })).status()).toBe(409);
  expect((await request.put(path, { headers:{ origin } })).status()).toBe(204);
  const start = await request.post(path, { headers: { origin } });
  const url = new URL((await start.json()).url);
  expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
  expect(url.searchParams.get("redirect_uri")).toBe(origin + path + "/callback");
  expect(url.searchParams.has("client_secret")).toBe(false);
  const callback = path + "/callback?error=access_denied&state=" + url.searchParams.get("state");
  const denied = await request.get(callback, { maxRedirects:0 });
  expect(denied.status()).toBe(303);
  expect(denied.headers()["referrer-policy"]).toBe("no-referrer");
  expect(new URL(denied.headers().location, origin).href).toBe(origin + "/app#integrations/cancelled");
  await page.goto(denied.headers().location);
  await expect(page.locator(".taka-toast")).toContainText("キャンセルしました");
  await expect(page).toHaveURL(/#integrations$/);
  const replay = await request.get(callback, { maxRedirects:0 });
  expect(replay.headers().location).toMatch(/#integrations\/invalid$/);
  const panel = page.locator("#integrations");
  // Intercept before navigation so a local test never visits GitHub.
  await page.route("https://github.com/**", async route => {
    const auth = new URL(route.request().url());
    const callback = new URL(auth.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", auth.searchParams.get("state")!);
    callback.searchParams.set("error", "access_denied");
    await route.fulfill({ status:302, headers:{ location:callback.href } });
  });
  await panel.getByRole("button", { name:"GitHubと連携" }).click();
  await expect(page.locator(".taka-toast")).toContainText("キャンセルしました");
  expect((await request.delete(path, { headers:{ origin } })).status()).toBe(204);
});

test("追加でサービスを選び、認証とは別に保存する。再訪、重複防止、一覧からの削除", async ({ page }) => {
  await setup(page, "github-picker");
  await page.emulateMedia({ reducedMotion:"reduce" });
  await page.goto("/app#tasks");
  let authorizations = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === path) authorizations++;
  });
  const panel = page.locator("#integrations");
  const create = panel.getByRole("button", { name:"サービスを追加" });
  const dialog = panel.getByRole("dialog");
  const detail = panel.locator('[data-view="detail"]');
  const row = panel.locator('[data-view="list"] .integration-row').first();
  await page.locator("#profile").click();
  await capture(page, "integrations-menu");
  await page.locator("#settings-menu").getByRole("link", { name:"外部連携" }).click();
  await expect(create).toBeVisible();
  await expect(row).toBeHidden();
  await capture(page, "integrations-empty");
  await create.click();
  await expect(dialog).toHaveAccessibleName("サービスを追加");
  await capture(page, "integrations-picker");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();
  await expect(row).toBeHidden();

  await create.click();
  const github = dialog.getByRole("button", { name:/GitHub/ });
  await page.route("**" + path, route => route.fulfill({ status:503 }), { times:1 });
  await github.click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("変更できませんでした");
  await expect(row).toBeHidden();
  await expect(github).toBeEnabled();
  await github.click();
  await expect(dialog).toBeHidden();
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("heading", { name:"GitHub" })).toBeVisible();
  await expect(detail.getByRole("button", { name:"GitHubと連携" })).toBeVisible();
  await expect(detail.getByRole("link", { name:/自分宛て/ })).toHaveAttribute("href", /user-review-requested%3A%40me/);
  await capture(page, "integrations-ready");
  await detail.getByRole("button", { name:"外部連携一覧に戻る" }).click();
  await expect(detail).toBeHidden();
  await expect(row).toContainText("未連携");
  await capture(page, "integrations-ready-compact");
  await page.locator(".settings-up").click();
  await expect(page).toHaveURL(/#tasks$/);

  await page.goto("/app#integrations");
  await page.reload();
  await expect(row).toBeVisible();
  await expect(detail).toBeHidden();
  await expect(dialog).toBeHidden();
  await create.click();
  await expect(github).toBeDisabled();
  await expect(github).toContainText("追加済み");
  await page.keyboard.press("Escape");
  await row.click();
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("button", { name:"GitHubと連携" })).toBeVisible();
  await detail.getByRole("button", { name:"一覧から削除" }).click();
  await expect(detail).toBeHidden();
  await expect(row).toBeHidden();
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();
  expect(authorizations).toBe(0);
  expect((await (await page.request.get(path)).json()).added).toBe(false);
});

test("追加済みの1行から詳細画面へ右スライド遷移し、更新・再認証・解除・スワイプバックができる", async ({ page }) => {
  await setup(page, "github-settings");
  await page.emulateMedia({ reducedMotion:"reduce" });
  const panel = page.locator("#integrations");
  const row = panel.locator('[data-view="list"] button.integration-row').first();
  const detail = panel.locator('[data-view="detail"]');
  const dialog = panel.getByRole("dialog");
  async function compact(label: string) {
    await expect(row).toContainText(label);
    await expect(detail).toBeHidden();
    await expect(dialog).toBeHidden();
    const height = await row.evaluate(el => el.getBoundingClientRect().height);
    expect(height).toBeGreaterThanOrEqual(44);
    expect(height).toBeLessThanOrEqual(64);
  }

  let status = "connected";
  let removed = 0;
  const accounts = [
    { name:"aozora", organization:false, selected:false, readable:true },
    { name:"bookclub-team", organization:true, selected:true, readable:true },
  ];
  await page.route("**" + path, async route => {
    if (route.request().method() === "DELETE") {
      removed++;
      status = "available";
      return route.fulfill({ status:204 });
    }
    if (status === "error") return route.fulfill({ status:503 });
    return route.fulfill({ json:{
      added:status !== "available", status, login:status === "available" || status === "unconfigured" ? null : "aozora",
      accounts, installUrl:"https://github.com/apps/taka-local-test/installations/new",
    } });
  });
  await page.setViewportSize({ width:1280, height:860 });
  await page.goto("/app#account");
  await page.locator("#page-settings aside").getByRole("link", { name:"外部連携" }).click();
  await compact("連携済み");
  await expect(panel.getByText("@aozora")).toBeHidden();
  await expect(page.locator('#page-settings aside [aria-current="page"]')).toContainText("外部連携");
  await capture(page, "integrations-desktop-compact");
  await row.press("Enter");
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("heading", { name:"GitHub" })).toBeVisible();
  await expect(detail.getByText("bookclub-team")).toBeVisible();
  await expect(detail.getByText("選択したリポジトリ")).toBeVisible();
  await expect(page.locator("#integrations .is-subview-sliding")).toHaveCount(0);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/integrations-github-detail-desktop-1280.png` });
  }
  await capture(page, "integrations-desktop");
  await page.keyboard.press("Escape");
  await compact("連携済み");
  await expect(row).toBeFocused();

  await page.setViewportSize({ width:390, height:844 });
  await setDarkMode(page);
  await page.reload();
  await compact("連携済み");
  await readable(row.locator(".integration-state"));
  await capture(page, "integrations-connected-compact");
  await row.getByText("連携済み").click();
  await expect(detail).toBeVisible();
  await expect(detail.getByText("@aozora")).toBeVisible();
  await expect(detail.getByText("bookclub-team")).toBeVisible();
  await expect(page.locator("#integrations .is-subview-sliding")).toHaveCount(0);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/integrations-github-detail-mobile-dark-390.png` });
  }
  await capture(page, "integrations-connected-mobile");

  // Swipe right on mobile returns from GitHub detail to service list
  await page.evaluate(() => {
    const target = document.elementFromPoint(48, 360) || document.body;
    const base = { pointerId: 21, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
    target.dispatchEvent(new PointerEvent("pointerdown", { ...base, clientX: 48, clientY: 360 }));
    target.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: 110, clientY: 362 }));
    target.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: 190, clientY: 364 }));
    target.dispatchEvent(new PointerEvent("pointerup", { ...base, clientX: 190, clientY: 364 }));
  });
  await compact("連携済み");

  await page.setViewportSize({ width:320, height:568 });
  await row.click();
  await expect(detail).toBeVisible();
  expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page, "integrations-night");
  const disconnect = detail.getByRole("button", { name:"連携を解除" });
  await disconnect.click();
  await expect(detail.getByRole("button", { name:"解除する" })).toBeVisible();
  await page.keyboard.press("Escape");
  await compact("連携済み");
  await row.press("Space");
  await expect(detail.getByRole("button", { name:"解除する" })).toBeHidden();
  await disconnect.click();
  await detail.getByRole("button", { name:"キャンセル" }).click();
  expect(removed).toBe(0);
  accounts.length = 0;
  await detail.getByRole("button", { name:"更新" }).click();
  await expect(detail.getByRole("link", { name:"GitHub Appをインストール" })).toBeVisible();
  status = "unavailable";
  await detail.getByRole("button", { name:"更新" }).click();
  await expect(detail).toContainText("確認できません");
  expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  status = "reconnect";
  await detail.getByRole("button", { name:"再読み込み" }).click();
  await expect(detail.getByRole("button", { name:"GitHubで再認証" })).toBeVisible();
  await disconnect.click();
  await detail.getByRole("button", { name:"解除する" }).click();
  await expect(page.locator(".taka-toast")).toContainText("解除しました");
  expect(removed).toBe(1);
  await expect(row).toBeHidden();
  await expect(detail).toBeHidden();
  status = "error";
  await page.reload();
  await expect(panel.getByRole("alert")).toBeVisible();
  status = "unconfigured";
  await panel.getByRole("button", { name:"再読み込み" }).click();
  await compact("準備中");
  await row.click();
  await expect(detail.getByRole("link", { name:/自分宛て/ })).toBeVisible();
  await expect(detail.getByRole("button", { name:"GitHubと連携" })).toHaveCount(0);
  status = "connected";
  await page.goto("/app#tasks");
  await expect(page.locator("#integration-picker[open]")).toHaveCount(0);
  await page.goto("/app#integrations/connected");
  await expect(page).toHaveURL(/#integrations$/);
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("link", { name:"GitHub Appをインストール" })).toBeVisible();
});
