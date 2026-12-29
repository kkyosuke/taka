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
        await request.patch("/api/billing/subscription", {
          headers: { origin: baseURL! },
          data: { action: "cancel" },
        })
      ).status(),
    ).toBe(401);
    expect((await request.get("/api/billing/invoices")).status()).toBe(401);
    expect(
      (
        await request.post("/api/billing/sync", {
          headers: { origin: baseURL! },
          data: {},
        })
      ).status(),
    ).toBe(401);
    expect([401, 503]).toContain(
      (await request.post("/api/internal/billing")).status(),
    );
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
      usesPreviousPricing: false,
      offer: "eligible",
      introEndsAt: null,
    });

    const invoicesRes = await request.get("/api/billing/invoices");
    expect(invoicesRes.status()).toBe(200);
    expect(await invoicesRes.json()).toEqual({
      mode: "direct",
      paymentMethod: null,
      invoices: [],
    });

    // Cross-origin writes are rejected with 403.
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
    expect(
      (
        await request.patch("/api/billing/subscription", {
          headers: { origin: "https://evil.example.test" },
          data: { action: "cancel" },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await request.post("/api/billing/sync", {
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
    expect(
      (
        await request.patch("/api/billing/subscription", {
          headers: {
            origin: baseURL!,
            authorization: `Bearer ${token}`,
          },
          data: { action: "cancel" },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await request.post("/api/billing/sync", {
          headers: {
            origin: baseURL!,
            authorization: `Bearer ${token}`,
          },
          data: {},
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await request.get("/api/billing/invoices", {
          headers: { authorization: `Bearer ${token}` },
        })
      ).status(),
    ).toBe(403);

    // Local direct mode rejects Stripe Checkout / Portal / Subscription / Sync with 400.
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
    expect(
      (
        await request.patch("/api/billing/subscription", {
          headers: { origin: baseURL! },
          data: { action: "cancel" },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await request.post("/api/billing/sync", {
          headers: { origin: baseURL! },
          data: {},
        })
      ).status(),
    ).toBe(400);
  },
);

test("Stripe 課金モードの2画面分離・画面内プラン変更・解約／解約取消・請求書詳細・カード変更を PC とスマホで確認できる", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, "billing-ui@example.test");
  await page.emulateMedia({ reducedMotion: "reduce" });

  const initialPlan = await (await page.request.get("/api/account/plan")).json();
  const boardId = initialPlan.boardId as string;

  const standardPlanDef = {
    id: "standard",
    name: "Standard",
    summary: "共有・定期タスク・複数 AI 連携をフルに使い、相棒 AI はお試し枠で使うプラン",
    regularMonthlyPriceYen: 500,
    monthlyPriceYen: 350,
    attachmentStorageLimitBytes: 5 * 1024 * 1024 * 1024,
    monthlyAiCallsLimit: 30,
    monthlyScheduledTasksLimit: null,
    activeAgentLimit: 25,
  };
  const proPlanDef = {
    id: "pro",
    name: "Pro",
    summary: "全機能に加えて相棒 AI・音声会話・指示の自動学習を日常的に活用するプラン",
    regularMonthlyPriceYen: 2000,
    monthlyPriceYen: 1400,
    attachmentStorageLimitBytes: 10 * 1024 * 1024 * 1024,
    monthlyAiCallsLimit: 150,
    monthlyScheduledTasksLimit: null,
    activeAgentLimit: 25,
  };
  const apexPlanDef = {
    id: "apex",
    name: "Apex",
    summary: "相棒 AI・長時間の音声会話・大容量保存を最大限に活用する最上位プラン",
    regularMonthlyPriceYen: 6000,
    monthlyPriceYen: 4200,
    attachmentStorageLimitBytes: 20 * 1024 * 1024 * 1024,
    monthlyAiCallsLimit: 450,
    monthlyScheduledTasksLimit: null,
    activeAgentLimit: 25,
  };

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

  let mockedInvoicesPayload: Record<string, unknown> = {
    mode: "stripe",
    paymentMethod: {
      brand: "visa",
      last4: "4242",
      expMonth: 12,
      expYear: 2030,
    },
    invoices: [
      {
        id: "in_demo_1",
        number: "TAKA-2026-0001",
        status: "paid",
        currency: "jpy",
        amountDue: 350,
        amountPaid: 350,
        total: 350,
        subtotal: 500,
        discountAmount: 150,
        tax: 32,
        createdAt: "2026-12-24T00:00:00.000Z",
        periodStart: "2026-12-24T00:00:00.000Z",
        periodEnd: "2027-01-24T00:00:00.000Z",
        hostedInvoiceUrl: "https://invoice.stripe.com/i/acct_demo/in_demo_1",
        invoicePdf: "https://pay.stripe.com/invoice/acct_demo/in_demo_1/pdf",
        lines: [
          {
            description: "1 × TAKA Standard（月額・通常価格）",
            amount: 500,
            currency: "jpy",
            periodStart: "2026-12-24T00:00:00.000Z",
            periodEnd: "2027-01-24T00:00:00.000Z",
          },
        ],
      },
    ],
  };

  let lastCheckoutRequest: Record<string, unknown> | null = null;
  let lastPortalRequest: Record<string, unknown> | null = null;
  const subscriptionRequests: Record<string, unknown>[] = [];
  let patchPlanCalls = 0;
  let planGetCount = 0;
  const accountBundleResponses: Array<{
    pathname: string;
    cacheControl: string | null;
  }> = [];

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
      planGetCount++;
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

  await page.route("**/api/billing/invoices", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(mockedInvoicesPayload),
    });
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

  const syncRequests: Record<string, unknown>[] = [];
  let nextSyncMode: "ok_unchanged" | "ok_changed" | "fail_502" = "ok_changed";
  let nextSyncOverride: Record<string, unknown> | null = null;
  await page.route("**/api/billing/sync", async (route) => {
    syncRequests.push(JSON.parse(route.request().postData() ?? "{}"));
    if (nextSyncMode === "fail_502") {
      nextSyncMode = "ok_unchanged";
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({
          error: "契約状態の同期に失敗しました。しばらくしてからもう一度お試しください。",
        }),
      });
      return;
    }
    const changed = nextSyncMode === "ok_changed";
    if (nextSyncOverride) {
      mockedPlanPayload = nextSyncOverride;
      nextSyncOverride = null;
    }
    nextSyncMode = "ok_unchanged";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...mockedPlanPayload,
        synced: true,
        changed,
      }),
    });
  });

  await page.route("**/api/billing/subscription", async (route) => {
    const req = JSON.parse(route.request().postData() ?? "{}") as Record<
      string,
      unknown
    >;
    subscriptionRequests.push(req);
    const currentBilling = mockedPlanPayload.billing as Record<string, unknown>;
    if (req.action === "cancel") {
      mockedPlanPayload = {
        ...mockedPlanPayload,
        billing: { ...currentBilling, cancelAtPeriodEnd: true },
      };
    } else if (req.action === "resume") {
      mockedPlanPayload = {
        ...mockedPlanPayload,
        billing: { ...currentBilling, cancelAtPeriodEnd: false },
      };
    } else if (req.action === "change_plan") {
      mockedPlanPayload = {
        ...mockedPlanPayload,
        plan:
          req.planId === "apex"
            ? apexPlanDef
            : req.planId === "pro"
              ? proPlanDef
              : standardPlanDef,
        billing: { ...currentBilling, cancelAtPeriodEnd: false },
      };
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(mockedPlanPayload),
    });
  });

  // 1. #usage shows live usage + upgrade prompt on Free; clicking Upgrade opens pricing modal -> Checkout.
  await page.goto("/app#usage");
  const content = page.locator("#settings-content");
  await expect(content.getByRole("heading", { level: 1, name: "使用量" })).toBeVisible();
  await expect(content.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(content.getByText("2 体 / 2 体")).toBeVisible();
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
  await capture(page, "usage-limit-1280");

  const upgradeButton = content.getByRole("button", {
    name: "Standard プランにアップグレード",
  });
  await expect(upgradeButton).toBeVisible();
  await upgradeButton.click();

  const dialog = content.getByRole("dialog", { name: "プランを選択" });
  await expect(dialog).toBeVisible();
  const standardOption = dialog.locator(".plan-option", { hasText: /^Standard/ });
  const proOption = dialog.locator(".plan-option", { hasText: /^Pro/ });
  const apexOption = dialog.locator(".plan-option", { hasText: /^Apex/ });
  await expect(standardOption.getByText("¥500／月")).toBeVisible();
  await expect(standardOption.getByText("¥350／月")).toBeVisible();
  await expect(proOption.getByText("¥2,000／月")).toBeVisible();
  await expect(proOption.getByText("¥1,400／月")).toBeVisible();
  await expect(apexOption.getByText("¥6,000／月")).toBeVisible();
  await expect(apexOption.getByText("¥4,200／月")).toBeVisible();
  await expect(dialog.getByText("30% OFF", { exact: true })).toHaveCount(3);
  await expect(dialog.getByText(/表示価格はすべて税込です/)).toBeVisible();
  await expect(dialog.getByText(/初回6か月は30% OFF。7か月目から通常料金/)).toBeInViewport();
  await expect(
    dialog.getByText(/決済完了後のキャンセルおよび日割りを含む返金は原則行いません/),
  ).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "返金ポリシー" }),
  ).toHaveAttribute("href", "/tokushoho#refund-policy");
  await capture(page, "stripe-plan-chooser-1280");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(apexOption.getByText("¥4,200／月")).toBeVisible();
  await capture(page, "stripe-plan-chooser-390");
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(
    dialog.getByRole("link", { name: "特定商取引法に基づく表記" }),
  ).toHaveAttribute("href", "/tokushoho");
  const proceedCheckout = dialog.getByRole("button", { name: "お支払いへ進む" });
  await expect(proceedCheckout).toBeEnabled();

  // Switching to Free disables Checkout button.
  await dialog.getByRole("radio", { name: /^無料/ }).check();
  await expect(proceedCheckout).toBeDisabled();
  await dialog.getByRole("radio", { name: /^Standard/ }).check();
  await expect(proceedCheckout).toBeEnabled();

  // Confirming Checkout posts planId="standard" and lands back on /app?billing=success#plan,
  // which immediately triggers POST /api/billing/sync to reflect Standard even if webhook was delayed.
  const syncedStandardPayload = {
    ...initialPlan,
    plan: standardPlanDef,
    usage: {
      ...initialPlan.usage,
      activeAgents: 2,
      monthlyAiCalls: 18,
      monthlyScheduledTasks: 4,
    },
    billing: {
      mode: "stripe",
      status: "active",
      offer: "intro",
      introEndsAt: "2027-06-24T00:00:00.000Z",
      currentPeriodEnd: "2027-01-24T00:00:00.000Z",
      cancelAtPeriodEnd: false,
      hasCustomer: true,
      managedByStripe: true,
    },
  };
  nextSyncMode = "ok_changed";
  nextSyncOverride = syncedStandardPayload;

  await proceedCheckout.click();
  await expect(page.locator(".taka-toast")).toContainText(
    "お支払い手続きが完了し、最新のプランを反映しました。",
  );
  expect(lastCheckoutRequest).toEqual({
    planId: "standard",
    boardId,
    returnTo: "plan",
  });
  expect(syncRequests[0]).toEqual({ boardId });
  await expect(page).toHaveURL(/\/app#plan$/);
  await expect(
    content.getByRole("heading", { level: 1, name: "プラン・お支払い" }),
  ).toBeVisible();
  await expect(content.getByText("現在のプラン：Standard", { exact: true })).toBeVisible();
  await expect(content.locator(".plan-price").getByText("通常 ¥500／月")).toBeVisible();
  await expect(content.locator(".plan-price").getByText("30% OFF", { exact: true })).toBeVisible();
  await expect(content.locator(".plan-price").getByText("¥350／月（税込）")).toBeVisible();
  await expect(content.getByText("次回更新日：2027年1月24日", { exact: true })).toBeVisible();
  await expect(content.getByRole("button", { name: "最新の状態に同期" })).toBeVisible();
  // #plan stays uncluttered: usage metrics live in #usage, linked via shortcut.
  await expect(content.getByRole("region", { name: "利用統計" })).toHaveCount(0);
  await expect(content.getByRole("link", { name: /今月の使用量/ })).toHaveAttribute(
    "href",
    "#usage",
  );
  await expect(content.getByText("Visa •••• 4242（有効期限 12/2030）")).toBeVisible();
  await expect(content.getByText(/TAKA-2026-0001/)).toBeVisible();
  await expect(content.getByText("支払い済み")).toBeVisible();
  await expect(content).toContainText("初回割引は2027年6月24日に終了");
  await capture(page, "stripe-plan-billing-1280");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "intro-notice-390");
  await page.setViewportSize({ width: 1280, height: 900 });

  // 2. In-app invoice detail dialog shows line items, discount, tax, total, and Stripe PDF/receipt links.
  await content.getByRole("button", { name: /請求書を見る/ }).click();
  const invoiceDialog = content.getByRole("dialog", { name: "請求書詳細" });
  await expect(invoiceDialog).toBeVisible();
  await expect(invoiceDialog.getByText("TAKA-2026-0001")).toBeVisible();
  await expect(invoiceDialog.getByText("1 × TAKA Standard（月額・通常価格）")).toBeVisible();
  await expect(invoiceDialog.getByText("割引")).toBeVisible();
  await expect(invoiceDialog.getByText("-￥150")).toBeVisible();
  await expect(invoiceDialog.getByText("消費税")).toBeVisible();
  await expect(
    invoiceDialog.getByRole("link", { name: "PDF をダウンロード" }),
  ).toHaveAttribute("href", "https://pay.stripe.com/invoice/acct_demo/in_demo_1/pdf");
  await expect(
    invoiceDialog.getByRole("link", { name: "Stripe 領収書ページを開く" }),
  ).toHaveAttribute("href", "https://invoice.stripe.com/i/acct_demo/in_demo_1");
  await capture(page, "stripe-invoice-detail-1280");
  await invoiceDialog.getByRole("button", { name: "閉じる" }).click();
  await expect(invoiceDialog).toBeHidden();

  // 3. In-app Standard -> Pro -> Apex plan switch without leaving TAKA.
  await content.getByRole("button", { name: "プランを変更" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "プランを変更" })).toBeDisabled();
  await dialog.getByRole("radio", { name: /^Pro/ }).check();
  await dialog.getByRole("button", { name: "Pro へ変更する" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".taka-toast")).toContainText(
    "「Pro」プランに変更しました。",
  );
  await expect(content.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await expect(content.locator(".plan-price").getByText("通常 ¥2,000／月")).toBeVisible();
  await expect(content.getByText("¥1,400／月（税込）")).toBeVisible();
  expect(subscriptionRequests[0]).toEqual({
    action: "change_plan",
    planId: "pro",
    boardId,
  });

  await content.getByRole("button", { name: "プランを変更" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("radio", { name: /^Apex/ }).check();
  await dialog.getByRole("button", { name: "Apex へ変更する" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".taka-toast")).toContainText(
    "「Apex」プランに変更しました。",
  );
  await expect(content.getByText("現在のプラン：Apex", { exact: true })).toBeVisible();
  await expect(content.locator(".plan-price").getByText("通常 ¥6,000／月")).toBeVisible();
  await expect(content.getByText("¥4,200／月（税込）")).toBeVisible();
  await capture(page, "stripe-plan-apex-1280");
  expect(subscriptionRequests[1]).toEqual({
    action: "change_plan",
    planId: "apex",
    boardId,
  });

  // 4. In-app period-end cancellation confirmation dialog & resume without leaving TAKA.
  await expect(
    content.locator(".plan-legal-links").getByRole("link", { name: "返金ポリシー" }),
  ).toHaveAttribute("href", "/tokushoho#refund-policy");
  await content.getByRole("button", { name: "プランを解約" }).click();
  const cancelDialog = content.getByRole("dialog", { name: "有料プランを解約する" });
  await expect(cancelDialog).toBeVisible();
  await expect(cancelDialog.getByText(/2027年1月24日/)).toBeVisible();
  await expect(
    cancelDialog.getByText(
      /すでに決済済みの請求期間分について、日割りを含む返金は原則行いません/,
    ),
  ).toBeVisible();
  await expect(
    cancelDialog.getByRole("link", { name: "返金ポリシーを確認" }),
  ).toHaveAttribute("href", "/tokushoho#refund-policy");
  await capture(page, "stripe-cancel-dialog-1280");
  await cancelDialog.getByRole("button", { name: "期間終了時に解約する" }).click();
  await expect(cancelDialog).toBeHidden();
  await expect(page.locator(".taka-toast")).toContainText("解約を予約しました");
  await expect(
    content.getByText("解約予約中（2027年1月24日 まで Apex を利用できます）"),
  ).toBeVisible();
  expect(subscriptionRequests[2]).toEqual({ action: "cancel", boardId });

  const resumeButton = content.getByRole("button", { name: "解約を取り消す" });
  await expect(resumeButton).toBeVisible();
  await resumeButton.click();
  await expect(page.locator(".taka-toast")).toContainText("解約予約を取り消しました");
  await expect(content.getByText("次回更新日：2027年1月24日", { exact: true })).toBeVisible();
  expect(subscriptionRequests[3]).toEqual({ action: "resume", boardId });

  // 4b. Manual "最新の状態に同期" handles 502 error gracefully and succeeds on retry.
  nextSyncMode = "fail_502";
  const syncButton = content.getByRole("button", { name: "最新の状態に同期" });
  await syncButton.click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("契約状態の同期に失敗しました");
  await syncButton.click();
  await expect(page.locator(".taka-toast")).toContainText("契約状態は最新です。");

  // 5. Card update opens Stripe payment_method_update flow directly and auto-syncs on return.
  nextSyncMode = "ok_unchanged";
  const planGetsBeforePortal = planGetCount;
  await content.getByRole("button", { name: "カードを変更" }).click();
  await expect(page.locator(".taka-toast")).toContainText(
    "お支払い設定から戻りました。",
  );
  expect(lastPortalRequest).toEqual({
    flow: "payment_method_update",
    boardId,
    returnTo: "plan",
  });
  await expect(page).toHaveURL(/\/app#plan$/);
  // Wait for the post-portal refresh GET /api/account/plan so it cannot consume step 5b's overdue mock.
  await expect.poll(() => planGetCount).toBeGreaterThanOrEqual(planGetsBeforePortal + 2);

  // 5b. Overdue currentPeriodEnd automatically triggers one-shot sync and heals drifted state.
  const syncCountBeforeOverdue = syncRequests.length;
  mockedPlanPayload = {
    ...mockedPlanPayload,
    plan: proPlanDef,
    billing: {
      mode: "stripe",
      status: "active",
      currentPeriodEnd: "2026-01-01T00:00:00.000Z",
      cancelAtPeriodEnd: true,
      hasCustomer: true,
      managedByStripe: true,
    },
  };
  nextSyncMode = "ok_changed";
  nextSyncOverride = {
    ...mockedPlanPayload,
    plan: initialPlan.plan,
    billing: {
      mode: "stripe",
      status: "canceled",
      offer: "regular",
      currentPeriodEnd: "2026-01-01T00:00:00.000Z",
      cancelAtPeriodEnd: false,
      hasCustomer: true,
      managedByStripe: false,
    },
  };
  await page.reload();
  await expect(page.locator(".taka-toast")).toContainText(
    "最新の契約状態を反映しました。",
  );
  await expect(content.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  expect(syncRequests.length).toBe(syncCountBeforeOverdue + 1);
  await content.getByRole("button", { name: "プランを選択", exact: true }).click();
  await expect(dialog).toContainText("初回割引の対象外");
  await expect(dialog).not.toContainText("30% OFF");
  await expect(proOption).toContainText("¥2,000／月");
  await capture(page, "regular-1280");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "regular-390");
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();

  // 6. Cancel return query parameter shows cancellation notice and strips query param.
  await page.goto("/app?billing=cancel#plan");
  await expect(page.locator(".taka-toast")).toContainText(
    "お支払い手続きをキャンセルしました。",
  );
  await expect(page).toHaveURL(/\/app#plan$/);

  // 7. Mobile 390px and 320px dark/largest: past_due alert + open invoice pay link + zero overflow.
  mockedPlanPayload = {
    ...mockedPlanPayload,
    plan: standardPlanDef,
    billing: {
      mode: "stripe",
      status: "past_due",
      currentPeriodEnd: "2027-01-24T00:00:00.000Z",
      cancelAtPeriodEnd: true,
      hasCustomer: true,
      managedByStripe: true,
    },
  };
  mockedInvoicesPayload = {
    ...mockedInvoicesPayload,
    invoices: [
      {
        id: "in_open_1",
        number: "TAKA-2026-0002",
        status: "open",
        currency: "jpy",
        amountDue: 350,
        amountPaid: 0,
        total: 350,
        subtotal: 350,
        tax: null,
        createdAt: "2026-12-24T00:00:00.000Z",
        periodStart: "2026-12-24T00:00:00.000Z",
        periodEnd: "2027-01-24T00:00:00.000Z",
        hostedInvoiceUrl: "https://invoice.stripe.com/i/acct_demo/in_open_1",
        invoicePdf: null,
        lines: [
          {
            description: "1 × TAKA Standard（月額）",
            amount: 350,
            currency: "jpy",
            periodStart: "2026-12-24T00:00:00.000Z",
            periodEnd: "2027-01-24T00:00:00.000Z",
          },
        ],
      },
    ],
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(content.getByText("お支払い要確認")).toBeVisible();
  await expect(
    content.getByText(/解約予約中（2027年1月24日 まで Standard を利用できます）/),
  ).toBeVisible();
  await expect(content.getByRole("alert")).toContainText("お支払いの確認が必要です。");
  await expect(
    content.getByRole("link", { name: "未払い請求書を支払う" }),
  ).toHaveAttribute("href", "https://invoice.stripe.com/i/acct_demo/in_open_1");
  await capture(page, "stripe-plan-billing-390");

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
  const resumeBox = await content
    .getByRole("button", { name: "解約を取り消す" })
    .boundingBox();
  expect(resumeBox!.height).toBeGreaterThanOrEqual(44);
  await capture(page, "stripe-plan-billing-320-dark");

  // 8. Production fail-closed unavailable mode hides purchase buttons and displays notice.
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

  // 9. Legacy non-Stripe Standard board can still start Checkout for Standard.
  mockedPlanPayload = {
    ...initialPlan,
    plan: standardPlanDef,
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
  await expect(content.getByText("現在のプラン：Standard", { exact: true })).toBeVisible();
  await content.getByRole("button", { name: "プランを選択" }).click();
  await expect(dialog).toBeVisible();
  const legacyCheckoutButton = dialog.getByRole("button", { name: "お支払いへ進む" });
  await expect(legacyCheckoutButton).toBeEnabled();
  const [returnSync] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/api/billing/sync") &&
      response.request().method() === "POST"),
    legacyCheckoutButton.click(),
  ]);
  expect(returnSync.status()).toBe(200);
  await expect(page).toHaveURL(/\/app#plan$/);
  await expect(page.locator(".taka-toast")).toContainText(
    "お支払い手続きを受け付けました。",
  );
  expect(lastCheckoutRequest).toEqual({
    planId: "standard",
    boardId,
    returnTo: "plan",
  });
  expect(patchPlanCalls).toBe(0);
});

test("既存契約の旧料金が現在のプランと変更先に表示され、「プランを変更」「プランを解約」がスマホでも左右に並ぶ", async ({
  page,
}) => {
  await loginByAPI(page.request, "billing-layout-ui@example.test");
  const initialPlan = await (await page.request.get("/api/account/plan")).json();
  const standardPlanDef = {
    id: "standard",
    name: "Standard",
    summary: "共有・定期タスク・複数 AI 連携をフルに使い、相棒 AI はお試し枠で使うプラン",
    monthlyPriceYen: 300,
    attachmentStorageLimitBytes: 5 * 1024 * 1024 * 1024,
    monthlyAiCallsLimit: 30,
    monthlyScheduledTasksLimit: null,
    activeAgentLimit: 25,
  };
  const mockedPayload = {
    ...initialPlan,
    plan: standardPlanDef,
    billing: {
      mode: "stripe",
      status: "active",
      offer: "continuing",
      introEndsAt: null,
      currentPeriodEnd: "2027-01-24T00:00:00.000Z",
      cancelAtPeriodEnd: false,
      hasCustomer: true,
      managedByStripe: true,
      usesPreviousPricing: true,
    },
  };
  await page.route("**/api/account/plan*", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockedPayload),
      });
      return;
    }
    await route.continue();
  });
  await page.route("**/api/billing/invoices*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        mode: "stripe",
        paymentMethod: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2030 },
        invoices: [],
      }),
    });
  });

  const verifyLayout = async (label: string, width: number, height: number, theme: "light" | "dark") => {
    await page.setViewportSize({ width, height });
    await page.goto("/app#plan");
    await page.evaluate((t) => {
      localStorage.setItem("taka.display.v1", JSON.stringify({ theme: t, sky: "off" }));
    }, theme);
    await page.reload();
    const content = page.locator("#settings-content");
    await expect(content.getByText("現在のプラン：Standard", { exact: true })).toBeVisible();

    const priceBox = content.locator(".plan-price");
    await expect(priceBox.getByText("通常 ¥600／月")).toBeVisible();
    await expect(priceBox.getByText("50% OFF", { exact: true })).toBeVisible();
    await expect(priceBox.getByText("¥300／月（税込）")).toBeVisible();

    // 価格表示の階層（割引後価格が通常価格より大きく強調され、50% OFF にピル背景があること）
    const priceStyles = await priceBox.evaluate((el) => {
      const regular = el.querySelector(".plan-price-regular");
      const pill = el.querySelector(".plan-discount-pill");
      const amount = el.querySelector(".plan-price-amount");
      if (!regular || !pill || !amount) return null;
      const rs = getComputedStyle(regular);
      const ps = getComputedStyle(pill);
      const as = getComputedStyle(amount);
      return {
        regularSize: parseFloat(rs.fontSize),
        regularStrike: rs.textDecorationLine.includes("line-through"),
        pillBg: ps.backgroundColor,
        pillRadius: parseFloat(ps.borderRadius),
        amountSize: parseFloat(as.fontSize),
        amountWeight: Number(as.fontWeight),
      };
    });
    expect(priceStyles, `${label}: price hierarchy`).not.toBeNull();
    expect(priceStyles!.regularStrike).toBe(true);
    expect(priceStyles!.pillBg).not.toBe("rgba(0, 0, 0, 0)");
    expect(priceStyles!.pillRadius).toBeGreaterThanOrEqual(8);
    expect(priceStyles!.amountSize).toBeGreaterThan(priceStyles!.regularSize);
    expect(priceStyles!.amountWeight).toBeGreaterThanOrEqual(700);

    // 「プランを変更」と「プランを解約」が左右に並んでいること
    const changeBtn = content.getByRole("button", { name: "プランを変更" });
    const cancelBtn = content.getByRole("button", { name: "プランを解約" });
    const changeBox = await changeBtn.boundingBox();
    const cancelBox = await cancelBtn.boundingBox();
    expect(changeBox).not.toBeNull();
    expect(cancelBox).not.toBeNull();
    expect(Math.abs(changeBox!.y - cancelBox!.y)).toBeLessThanOrEqual(4);
    expect(cancelBox!.x).toBeGreaterThanOrEqual(changeBox!.x + changeBox!.width - 1);
    expect(changeBox!.height).toBeGreaterThanOrEqual(44);
    expect(cancelBox!.height).toBeGreaterThanOrEqual(44);

    // 横はみ出しがないこと
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);

    if (process.env.TAKA_EVIDENCE_DIR) {
      await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/${label}.png` });
    }
    await changeBtn.click();
    const dialog = content.getByRole("dialog", { name: "プランを選択" });
    await expect(dialog.getByText("50% OFF", { exact: true })).toHaveCount(3);
    await expect(dialog).toContainText("解約成立後の再申込は通常料金");
    await expect(dialog.locator(".plan-option", { hasText: /^Pro/ })).toContainText("¥500／月");
    await expect(dialog.locator(".plan-option", { hasText: /^Apex/ })).toContainText("¥1,000／月");
    await expect(dialog).not.toContainText("30% OFF");
    if (theme === "light") await capture(page, `previous-prices-${width}`);
  };

  await verifyLayout("plan-billing-mobile-light-390", 390, 844, "light");
  await verifyLayout("plan-billing-mobile-dark-390", 390, 844, "dark");
  await verifyLayout("plan-billing-mobile-narrow-320", 320, 640, "dark");
  await verifyLayout("plan-billing-desktop-1280", 1280, 820, "light");
});


test("プロジェクト詳細からプランを確認し、同じ詳細に戻れる", async ({ page, baseURL }) => {
  await loginByAPI(page.request, "plan-return@example.test");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const res = await page.request.post("/api/tasks/projects", {
    headers: { origin: new URL(baseURL!).origin },
    data: { name: "料金の確認", color: "#205bda" },
  });
  expect(res.ok()).toBe(true);
  const project = await res.json();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/app#projects");
    await page.getByRole("link", { name: /料金の確認/ }).click();
    await expect(page).toHaveURL(`${baseURL}/app#project/${project.id}`);
    await expect(page.locator(".settings-detail-head h1")).toHaveText("料金の確認");
    await page.getByRole("button", { name: "設定を開く" }).click();
    const menu = page.getByRole("dialog", { name: "設定" });
    await menu.locator('a[href="#plan"]').click();
    await expect(page.locator("#settings-content")).toContainText("現在のプラン");
    await capture(page, `from-detail-plan-${width}`);
    await page.getByRole("link", { name: "元の画面に戻る" }).click();
    await expect(page).toHaveURL(`${baseURL}/app#project/${project.id}`);
    await expect(page.locator(".settings-detail-head h1")).toHaveText("料金の確認");
    await expect(menu).toBeHidden();
    await capture(page, `returned-project-${width}`);
    await page.getByRole("link", { name: "プロジェクト管理に戻る" }).click();
    await expect(page).toHaveURL(/#projects$/);
  }
});

test("使用量画面は 1 GiB 以上の正確な MiB 使用量・残量を MB に戻さず GB で表示する", async ({ page }) => {
  await loginByAPI(page.request, "storage-gb-display@example.test");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const MiB = 1024 * 1024;
  const GiB = 1024 * MiB;
  await page.route("**/api/account/plan", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    json.plan = {
      ...json.plan,
      id: "standard",
      name: "Standard",
      attachmentStorageLimitBytes: 5 * GiB,
    };
    json.usage = { ...json.usage, attachmentStorageBytes: 1536 * MiB };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(json) });
  });
  for (const [width, height] of [[1280, 860], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/app#usage");
    const content = page.locator("#settings-content");
    const storageRow = content.getByText("1.5 GB / 5 GB");
    await expect(storageRow).toBeVisible();
    await expect(content.getByText("上限まで残り 3.5 GB")).toBeVisible();
    await expect(content).not.toContainText("1536 MB");
    await expect(content).not.toContainText("3584 MB");
    await storageRow.scrollIntoViewIfNeeded();
    await capture(page, `storage-gb-usage-${width}`);
  }
});
