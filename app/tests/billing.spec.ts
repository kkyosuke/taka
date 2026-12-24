import { expect, test } from "@playwright/test";
import { login, loginByAPI, registerAgent } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.216" } });

test(
  "課金 API は未認証・別オリジン・AI キーを拒否し、Stripe 未設定のローカル環境では直接切替モードを返す",
  { tag: "@api" },
  async ({ request, baseURL }) => {
    expect(
      (
        await request.post("/api/billing/checkout", {
          headers: { origin: baseURL! },
          data: { planId: "pro" },
        })
      ).status(),
    ).toBe(401);
    expect(
      (
        await request.post("/api/billing/portal", {
          headers: { origin: baseURL! },
          data: {},
        })
      ).status(),
    ).toBe(401);
    expect(
      (
        await request.post("/api/billing/webhook", {
          headers: { "stripe-signature": "t=1,v1=0" },
          data: "{}",
        })
      ).status(),
    ).toBe(503);

    await loginByAPI(request, "billing-api-owner@example.test");
    const planRes = await request.get("/api/account/plan");
    expect(planRes.status()).toBe(200);
    const planBody = await planRes.json();
    expect(planBody.plan.monthlyPriceYen).toBe(0);
    expect(planBody.billing).toEqual({
      mode: "direct",
      status: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      hasCustomer: false,
      managedByStripe: false,
    });

    // Cross-origin POST is rejected with 403.
    expect(
      (
        await request.post("/api/billing/checkout", {
          headers: { origin: "https://evil.example.test" },
          data: { planId: "pro" },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await request.post("/api/billing/portal", {
          headers: { origin: "https://evil.example.test" },
          data: {},
        })
      ).status(),
    ).toBe(403);

    // AI agent bearer token is rejected with 403.
    const { token } = await registerAgent({ request }, "billing-api-ai");
    expect(
      (
        await request.post("/api/billing/checkout", {
          headers: {
            origin: baseURL!,
            authorization: `Bearer ${token}`,
          },
          data: { planId: "pro" },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await request.post("/api/billing/portal", {
          headers: {
            origin: baseURL!,
            authorization: `Bearer ${token}`,
          },
          data: {},
        })
      ).status(),
    ).toBe(403);

    // Local direct mode rejects Stripe Checkout / Portal with 400.
    expect(
      (
        await request.post("/api/billing/checkout", {
          headers: { origin: baseURL! },
          data: { planId: "pro" },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await request.post("/api/billing/portal", {
          headers: { origin: baseURL! },
          data: {},
        })
      ).status(),
    ).toBe(400);
  },
);

test("Stripe 課金モードの申込・契約管理・戻り通知・支払い遅延・準備中表示を PC とスマホで確認できる", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, "billing-ui@example.test");
  await page.emulateMedia({ reducedMotion: "reduce" });

  const initialPlan = await (await page.request.get("/api/account/plan")).json();
  const boardId = initialPlan.boardId as string;

  let mockedPlanPayload: Record<string, unknown> = {
    ...initialPlan,
    usage: {
      ...initialPlan.usage,
      activeAgents: 2,
      monthlyAiCalls: 18,
      monthlyScheduledTasks: 4,
    },
    billing: {
      mode: "stripe",
      status: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      hasCustomer: false,
      managedByStripe: false,
    },
  };

  let lastCheckoutRequest: Record<string, unknown> | null = null;
  let lastPortalRequest: Record<string, unknown> | null = null;
  let patchPlanCalls = 0;
  const accountBundleResponses: Array<{ pathname: string; cacheControl: string | null }> = [];

  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.includes("account.") && pathname.endsWith(".bundle.js")) {
      accountBundleResponses.push({
        pathname,
        cacheControl: response.headers()["cache-control"] ?? null,
      });
    }
  });

  await page.route("**/api/account/plan", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockedPlanPayload),
      });
      return;
    }
    if (route.request().method() === "PATCH") {
      patchPlanCalls++;
    }
    await route.continue();
  });

  await page.route("**/api/billing/checkout", async (route) => {
    lastCheckoutRequest = JSON.parse(route.request().postData() ?? "{}");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ url: `${baseURL}/app?billing=success#plan` }),
    });
  });

  await page.route("**/api/billing/portal", async (route) => {
    lastPortalRequest = JSON.parse(route.request().postData() ?? "{}");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ url: `${baseURL}/app?billing=portal#plan` }),
    });
  });

  // 1. Free plan on Stripe mode (limit reached -> Upgrade opens pricing modal -> Checkout redirect -> ?billing=success).
  await page.goto("/app#plan");
  const content = page.locator("#settings-content");
  await expect(content.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  expect(
    accountBundleResponses.some(
      (item) =>
        /^\/live\/bundles\/account\.[a-f0-9]{10}\.bundle\.js$/.test(item.pathname) &&
        item.cacheControl === "public, max-age=31536000, immutable",
    ),
  ).toBe(true);
  expect(
    accountBundleResponses.some((item) => item.pathname === "/live/account.bundle.js"),
  ).toBe(false);
  const upgradeButton = content.getByRole("button", {
    name: "Pro プランにアップグレード",
  });
  await expect(upgradeButton).toBeVisible();
  await upgradeButton.click();

  const dialog = content.getByRole("dialog", { name: "プランを選択" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("¥300／月")).toBeVisible();
  await expect(dialog.getByText("¥500／月")).toBeVisible();
  await expect(dialog.getByText(/表示価格はすべて税込です/)).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "特定商取引法に基づく表記" }),
  ).toHaveAttribute("href", "/tokushoho");
  const proceedCheckout = dialog.getByRole("button", { name: "お支払いへ進む" });
  await expect(proceedCheckout).toBeEnabled();
  await capture(page, "stripe-free-modal-1280");

  // Switching to Free disables the Checkout button.
  await dialog.getByRole("radio", { name: /^無料/ }).check();
  await expect(proceedCheckout).toBeDisabled();
  await dialog.getByRole("radio", { name: /^Pro/ }).check();
  await expect(proceedCheckout).toBeEnabled();

  // Confirming Checkout posts planId="pro" and lands back on /app?billing=success#plan (query cleaned).
  mockedPlanPayload = {
    ...initialPlan,
    plan: {
      id: "pro",
      name: "Pro",
      summary: "複数の AI や定期タスク、相棒 AI を本格的に活用するプラン",
      monthlyPriceYen: 300,
      attachmentStorageLimitBytes: 1 * 1024 * 1024 * 1024,
      monthlyAiCallsLimit: 300,
      monthlyScheduledTasksLimit: 30,
      activeAgentLimit: 5,
    },
    usage: {
      ...initialPlan.usage,
      activeAgents: 2,
      monthlyAiCalls: 18,
      monthlyScheduledTasks: 4,
    },
    billing: {
      mode: "stripe",
      status: "active",
      currentPeriodEnd: "2027-01-23T00:00:00.000Z",
      cancelAtPeriodEnd: false,
      hasCustomer: true,
      managedByStripe: true,
    },
  };

  await proceedCheckout.click();
  await expect(content.getByRole("status")).toContainText(
    "お支払い手続きを受け付けました。",
  );
  expect(lastCheckoutRequest).toEqual({
    planId: "pro",
    boardId,
    returnTo: "plan",
  });
  await expect(page).toHaveURL(/\/app#plan$/);
  await expect(content.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await expect(content.getByText("¥300／月（税込）")).toBeVisible();
  await expect(content.getByText("次回更新日：2027年1月23日", { exact: true })).toBeVisible();
  const portalButton = content.getByRole("button", { name: "お支払い・解約を管理" });
  await expect(portalButton).toBeVisible();
  await portalButton.scrollIntoViewIfNeeded();
  await capture(page, "stripe-active-pro-1280");

  // 2. Active Pro subscription can open Customer Portal directly or compare plans first.
  await content.getByRole("button", { name: "プランを比較" }).click();
  await expect(
    dialog.getByRole("button", { name: "契約管理ページへ進む" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await portalButton.click();
  await expect(content.getByRole("status")).toContainText(
    "契約管理ページから戻りました。",
  );
  expect(lastPortalRequest).toEqual({ boardId, returnTo: "plan" });
  await expect(page).toHaveURL(/\/app#plan$/);

  // 3. Cancel return query parameter shows cancellation notice and strips query param.
  await page.goto("/app?billing=cancel#plan");
  await expect(content.getByRole("status")).toContainText(
    "お支払い手続きをキャンセルしました。",
  );
  await expect(page).toHaveURL(/\/app#plan$/);

  // 4. Mobile 390px and 320px dark/largest: past_due alert + cancelAtPeriodEnd + zero overflow.
  mockedPlanPayload = {
    ...mockedPlanPayload,
    billing: {
      mode: "stripe",
      status: "past_due",
      currentPeriodEnd: "2027-01-23T00:00:00.000Z",
      cancelAtPeriodEnd: true,
      hasCustomer: true,
      managedByStripe: true,
    },
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(content.getByText("お支払い要確認")).toBeVisible();
  await expect(content.getByText(/解約予約中（2027年1月23日 まで Pro を利用できます）/)).toBeVisible();
  await expect(content.getByRole("alert")).toContainText("お支払いの確認が必要です。");
  await capture(page, "stripe-past-due-390");

  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() =>
    localStorage.setItem(
      "taka.display.v1",
      JSON.stringify({ theme: "dark", textSize: "largest" }),
    ),
  );
  await page.reload();
  await expect(content.getByText("お支払い要確認")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
  const manageBox = await content
    .getByRole("button", { name: "お支払い・解約を管理" })
    .boundingBox();
  expect(manageBox!.height).toBeGreaterThanOrEqual(44);
  await capture(page, "stripe-past-due-320-dark");

  // 5. Production fail-closed unavailable mode hides purchase buttons and displays notice.
  mockedPlanPayload = {
    ...initialPlan,
    usage: {
      ...initialPlan.usage,
      activeAgents: 2,
    },
    billing: {
      mode: "unavailable",
      status: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      hasCustomer: false,
      managedByStripe: false,
    },
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => localStorage.removeItem("taka.display.v1"));
  await page.reload();
  await expect(
    content.getByText("有料プランのお申し込みは現在準備中です。").first(),
  ).toBeVisible();
  await expect(content.getByRole("button", { name: "プランを選択" })).toHaveCount(0);
  await expect(content.getByRole("button", { name: /アップグレード/ })).toHaveCount(0);
  await capture(page, "stripe-unavailable-1280");

  // 6. Legacy non-Stripe Pro board (e.g. switched on dev before Stripe was enabled) can still start Checkout for Pro.
  mockedPlanPayload = {
    ...initialPlan,
    plan: {
      id: "pro",
      name: "Pro",
      summary: "複数の AI や定期タスク、相棒 AI を本格的に活用するプラン",
      monthlyPriceYen: 300,
      attachmentStorageLimitBytes: 1 * 1024 * 1024 * 1024,
      monthlyAiCallsLimit: 300,
      monthlyScheduledTasksLimit: 30,
      activeAgentLimit: 5,
    },
    billing: {
      mode: "stripe",
      status: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      hasCustomer: false,
      managedByStripe: false,
    },
  };
  lastCheckoutRequest = null;
  await page.reload();
  await expect(content.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await content.getByRole("button", { name: "プランを選択" }).click();
  await expect(dialog).toBeVisible();
  const legacyCheckoutButton = dialog.getByRole("button", { name: "お支払いへ進む" });
  await expect(legacyCheckoutButton).toBeEnabled();
  await capture(page, "stripe-legacy-pro-1280");
  await legacyCheckoutButton.click();
  await expect(content.getByRole("status")).toContainText(
    "お支払い手続きを受け付けました。",
  );
  expect(lastCheckoutRequest).toEqual({
    planId: "pro",
    boardId,
    returnTo: "plan",
  });
  expect(patchPlanCalls).toBe(0);
});
