import { expect, test } from "@playwright/test";
import {
  agentClient,
  authenticate,
  confirmPolicies,
  login,
  loginByAPI,
  registerAgent,
} from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.214" } });

test(
  "プラン API は未認証・別オリジン・AI キー・別ボード・不正入力を拒否し、所有者の変更だけを保存する",
  { tag: "@api" },
  async ({ request, playwright, baseURL }) => {
    expect((await request.get("/api/account/plan")).status()).toBe(401);
    expect(
      (
        await request.patch("/api/account/plan", {
          headers: { origin: baseURL! },
          data: { planId: "pro" },
        })
      ).status(),
    ).toBe(401);

    await loginByAPI(request, "plan-api-owner@example.test");
    const otherContext = await playwright.request.newContext({ baseURL });
    try {
      await loginByAPI(otherContext, "plan-api-other@example.test");

      const initial = await request.get("/api/account/plan");
      expect(initial.status()).toBe(200);
      const initialBody = await initial.json();
      expect(initialBody.plan.id).toBe("free");
      expect(initialBody.plan.activeAgentLimit).toBe(3);
      expect(initialBody.plan.activeScheduleLimit).toBe(5);
      expect(initialBody.plan.monthlyAiCallsLimit).toBe(30);
      expect(initialBody.plan.attachmentStorageLimitBytes).toBe(50 * 1024 * 1024);

      // Cross-origin PATCH is forbidden.
      expect(
        (
          await request.patch("/api/account/plan", {
            headers: { origin: "https://evil.example.test" },
            data: { planId: "pro" },
          })
        ).status(),
      ).toBe(403);

      // Invalid planId and unknown fields return 400.
      expect(
        (
          await request.patch("/api/account/plan", {
            headers: { origin: baseURL! },
            data: { planId: "enterprise" },
          })
        ).status(),
      ).toBe(400);
      expect(
        (
          await request.patch("/api/account/plan", {
            headers: { origin: baseURL! },
            data: { planId: "pro", unknown: true },
          })
        ).status(),
      ).toBe(400);

      // AI agent bearer key cannot read or change the board plan.
      const { token } = await registerAgent({ request }, "plan-api-ai");
      expect(
        (
          await request.get("/api/account/plan", {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status(),
      ).toBe(403);
      expect(
        (
          await request.patch("/api/account/plan", {
            headers: {
              origin: baseURL!,
              authorization: `Bearer ${token}`,
            },
            data: { planId: "pro" },
          })
        ).status(),
      ).toBe(403);

      // Foreign boardId is rejected.
      const otherBoard = (await (await otherContext.get("/api/tasks/board")).json()).boardId;
      expect(
        (
          await request.patch("/api/account/plan", {
            headers: { origin: baseURL! },
            data: { planId: "pro", boardId: otherBoard },
          })
        ).status(),
      ).toBe(403);

      // Owner upgrades Free -> Pro and verifies other user stays on Free.
      const upgraded = await request.patch("/api/account/plan", {
        headers: { origin: baseURL! },
        data: { planId: "pro" },
      });
      expect(upgraded.status()).toBe(200);
      expect((await upgraded.json()).plan.id).toBe("pro");
      expect((await (await otherContext.get("/api/account/plan")).json()).plan.id).toBe("free");

      // Owner downgrades Pro -> Free.
      const downgraded = await request.patch("/api/account/plan", {
        headers: { origin: baseURL! },
        data: { planId: "free" },
      });
      expect(downgraded.status()).toBe(200);
      expect((await downgraded.json()).plan.id).toBe("free");
    } finally {
      await otherContext.dispose();
    }
  },
);

test("未ログイン時は表示せず、/account とボード内のアカウント設定からプランを選択し上限に反映できる（PC）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/account");
  await expect(page).toHaveURL(/\/login$/);
  const heading = page.getByRole("heading", { name: "ボードのプラン" });
  await expect(heading).toHaveCount(0);

  await authenticate(page, "storage-plan@example.test");
  await expect(heading).toHaveCount(0);
  await confirmPolicies(page);

  const plan = page.getByRole("region", { name: "ボードのプラン" });
  await expect(plan.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(plan.getByText("0 バイト / 50 MB")).toBeVisible();
  await expect(plan.getByText("0 / 3 体")).toBeVisible();
  await expect(plan.getByRole("button", { name: "プランを変更" })).toBeDisabled();

  // Register 3 agents on Free; 4th is rejected with 429.
  await page.getByRole("link", { name: "Todo を開く" }).click();
  const a1 = await registerAgent(page, "Codex");
  await registerAgent(page, "Claude Code");
  await registerAgent(page, "Gemini CLI");
  expect((await agentClient(page, a1.token)("")).tasks).toEqual([]);
  const fourthOnFree = await page.request.post("/api/tasks/agents", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "4体目" },
  });
  expect(fourthOnFree.status()).toBe(429);

  // Switch Free -> Pro from in-board Account Settings.
  await page.getByRole("button", { name: "設定" }).click();
  await page.getByRole("link", { name: "アカウント設定" }).click();
  const group = page
    .locator("#account-controls details")
    .filter({ hasText: "ボードのプラン" });
  await group.locator("summary").click();
  await expect(group.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(group.getByText("3 / 3 体")).toBeVisible();
  await capture(page, "plan-free-1280");

  await group.getByRole("radio", { name: /^Pro/ }).check();
  const submit = group.getByRole("button", { name: "プランを変更" });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(group.getByRole("status")).toContainText("「Pro」プランに変更しました。");
  await expect(group.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await expect(group.getByText("3 / 20 体")).toBeVisible();
  await capture(page, "plan-pro-1280");

  // Reloading keeps Pro, and 4th agent creation now succeeds.
  await page.reload();
  await group.locator("summary").click();
  await expect(group.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await registerAgent(page, "Review Bot");

  // Downgrade Pro -> Free while having 4 active agents shows over-limit warning & badge,
  // preserves existing agents, and blocks creating a 5th.
  await page.reload();
  await group.locator("summary").click();
  await expect(group.getByText("4 / 20 体")).toBeVisible();
  await group.getByRole("radio", { name: /^無料/ }).check();
  await expect(group.getByText(/既存データは削除されませんが/)).toBeVisible();
  await group.getByRole("button", { name: "プランを変更" }).click();
  await expect(group.getByRole("status")).toContainText("「無料」プランに変更しました。");
  await expect(group.getByText("4 / 3 体")).toBeVisible();
  await expect(group.getByText("上限超過中")).toBeVisible();
  await capture(page, "plan-overlimit-1280");

  const fifthOnFree = await page.request.post("/api/tasks/agents", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "5体目" },
  });
  expect(fifthOnFree.status()).toBe(429);
  expect((await agentClient(page, a1.token)("")).tasks).toEqual([]);
});

test("スマホ（390px・320px）でもはみ出さずにプランを変更でき、通信失敗後に再試行できる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "plan-mobile@example.test");
  await page.goto("/#account");

  const group = page
    .locator("#account-controls details")
    .filter({ hasText: "ボードのプラン" });
  await group.locator("summary").click();
  await expect(group.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await capture(page, "plan-mobile-free-390");

  // Simulate one transient 500 error and verify selection is kept for retry.
  let failedOnce = false;
  await page.route("**/api/account/plan", async (route) => {
    if (route.request().method() === "PATCH" && !failedOnce) {
      failedOnce = true;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "一時的なエラーです。" }),
      });
      return;
    }
    await route.continue();
  });

  const proRadio = group.getByRole("radio", { name: /^Pro/ });
  await proRadio.check();
  await group.getByRole("button", { name: "プランを変更" }).click();
  await expect(group.getByRole("alert")).toContainText("一時的なエラーです。");
  await expect(proRadio).toBeChecked();

  // Retry succeeds.
  await group.getByRole("button", { name: "プランを変更" }).click();
  await expect(group.getByRole("status")).toContainText("「Pro」プランに変更しました。");
  await expect(group.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await capture(page, "plan-mobile-pro-390");

  // Narrow 320px viewport has no horizontal overflow and preserves 44px+ controls.
  await page.setViewportSize({ width: 320, height: 640 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
  const buttonBox = await group.getByRole("button", { name: "プランを変更" }).boundingBox();
  expect(buttonBox!.height).toBeGreaterThanOrEqual(44);
});
