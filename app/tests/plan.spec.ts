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

test("未ログイン時は表示せず、アカウントアイコンの「プラン」と /account から利用統計・上限残り・アップグレードを確認できる（PC）", async ({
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

  // Standalone /account shows current plan, usage stats, remaining counts, and disabled submit when unchanged.
  const accountPlan = page.getByRole("region", { name: "ボードのプラン" });
  await expect(accountPlan.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(accountPlan.getByText("上限まであと 30 回")).toBeVisible();
  await expect(accountPlan.getByText("上限まであと 3 体")).toBeVisible();
  await expect(accountPlan.getByText("上限まであと 5 件")).toBeVisible();
  await expect(accountPlan.getByText("上限まで残り 50 MB")).toBeVisible();
  const entry = accountPlan.getByRole("button", {name:"プランを選択"});
  await expect(accountPlan.getByRole("radio")).toHaveCount(0);
  // Account actions stay disabled until hydration. press() does not wait for enabled.
  await expect(entry).toBeEnabled();
  await entry.press("Enter");
  await expect(accountPlan.getByRole("button", { name: "プランを変更" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(entry).toBeFocused();
  await expect(accountPlan.getByRole("button", { name: "Pro プランにアップグレード" })).toHaveCount(0);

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

  // Open the account icon menu and verify the new "プラン" item under ボード管理.
  await page.getByRole("button", { name: "設定" }).click();
  const popup = page.locator("#settings-menu");
  await expect(popup.getByRole("link", { name: "プラン" })).toBeVisible();
  await capture(page, "plan-menu-1280");
  await popup.getByRole("link", { name: "プラン" }).click();

  await expect(page).toHaveURL(/#plan$/);
  const content = page.locator("#settings-content");
  await expect(content.getByRole("heading", { level: 1, name: "プラン" })).toBeVisible();
  await expect(content.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(content.getByText("3 体 / 3 体")).toBeVisible();
  await expect(content.getByText("上限到達（残り 0 体）")).toBeVisible();
  await expect(content.getByText("上限まであと 30 回")).toBeVisible();
  await expect(content.getByText("無料プランの上限に達した項目があります")).toBeVisible();
  const upgradeBtn = content.getByRole("button", { name: "Pro プランにアップグレード" });
  await expect(upgradeBtn).toBeVisible();
  await capture(page, "plan-limit-1280");

  const dialog = content.getByRole("dialog", { name:"プランを選択" });
  let writes = 0;
  page.on("request", req => {
    if (req.method() === "PATCH" && req.url().endsWith("/api/account/plan")) writes++;
  });
  await upgradeBtn.click();
  await expect(dialog.getByRole("radio", {name:/^Pro/})).toBeChecked();
  await capture(page,"chooser-1280");
  await dialog.getByRole("button",{name:"キャンセル"}).click();
  await expect(upgradeBtn).toBeFocused();
  await upgradeBtn.click();
  expect(writes).toBe(0);
  await dialog.getByRole("button",{name:"プランを変更"}).click();
  await expect(dialog).toBeHidden();
  expect(writes).toBe(1);
  await expect(content.getByRole("status")).toContainText("「Pro」プランに変更しました。");
  await expect(content.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await expect(content.getByText("3 体 / 20 体")).toBeVisible();
  await expect(content.getByText("上限まであと 17 体")).toBeVisible();
  await expect(content.getByRole("button", { name: "Pro プランにアップグレード" })).toHaveCount(0);
  await capture(page, "plan-pro-1280");

  // Reloading keeps Pro, and 4th agent creation now succeeds.
  await page.reload();
  await expect(content.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await registerAgent(page, "Review Bot");

  // Downgrade Pro -> Free while having 4 active agents shows over-limit warning,
  // preserves existing agents, and blocks creating a 5th.
  await page.reload();
  await expect(content.getByText("4 体 / 20 体")).toBeVisible();
  await content.getByRole("button",{name:"プランを選択"}).click();
  await content.getByRole("radio", { name: /^無料/ }).check();
  await expect(content.getByText(/既存データは削除されませんが/)).toBeVisible();
  await content.getByRole("button", { name: "プランを変更" }).click();
  await expect(content.getByRole("status")).toContainText("「無料」プランに変更しました。");
  await expect(content.getByText("4 体 / 3 体")).toBeVisible();
  await expect(content.getByText("1 体超過中")).toBeVisible();
  await expect(content.getByText("上限超過中")).toBeVisible();
  await expect(content.getByText("無料プランの上限を超えている項目があります")).toBeVisible();
  await page.evaluate(() => scrollTo(0, 0));
  await capture(page, "plan-overlimit-1280");

  const fifthOnFree = await page.request.post("/api/tasks/agents", {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "5体目" },
  });
  expect(fifthOnFree.status()).toBe(429);
  expect((await agentClient(page, a1.token)("")).tasks).toEqual([]);

  // Account settings inside the board also links smoothly to #plan with status summary.
  await page.locator('#page-settings aside a[href="#account"]').click();
  const planLink = page.locator('#account-controls a[href="#plan"]');
  await expect(planLink).toContainText("ボードのプラン");
  await expect(planLink).toContainText("無料・上限超過中");
  await planLink.click();
  await expect(page).toHaveURL(/#plan$/);
  await expect(content.getByRole("heading", { level: 1, name: "プラン" })).toBeVisible();
});

test("スマホ（390px・320px）でもアカウントアイコンの「プラン」から変更でき、通信失敗後に再試行できる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "plan-mobile@example.test");
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.evaluate(()=>localStorage.setItem("taka.display.v1",JSON.stringify({theme:"dark",textSize:"largest"})));
  await page.reload();
  await registerAgent(page, "Codex");
  await registerAgent(page, "Claude Code");
  await registerAgent(page, "Gemini CLI");

  await page.getByRole("button", { name: "設定" }).click();
  await page.locator('#settings-menu a[href="#plan"]').click();
  await expect(page).toHaveURL(/#plan$/);

  const content = page.locator("#settings-content");
  await expect(content.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(content.getByText("上限到達（残り 0 体）")).toBeVisible();
  await expect(content.getByRole("button", { name: "Pro プランにアップグレード" })).toBeVisible();
  await expect(page.locator(".settings-traveler")).toHaveCount(0);
  await capture(page, "plan-mobile-limit-390");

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

  const entry = content.getByRole("button",{name:"プランを選択"});
  await entry.click();
  const proRadio = content.getByRole("radio", { name: /^Pro/ });
  await proRadio.check();
  await capture(page,"chooser-390");
  await page.keyboard.press("Escape");
  await expect(entry).toBeFocused();
  expect(failedOnce).toBe(false);
  await entry.click();
  await expect(proRadio).not.toBeChecked();
  await proRadio.check();
  await content.getByRole("button", { name: "プランを変更" }).click();
  await expect(content.getByRole("alert")).toContainText("一時的なエラーです。");
  await expect(proRadio).toBeChecked();

  // Retry succeeds.
  await content.getByRole("button", { name: "プランを変更" }).click();
  await expect(content.getByRole("status")).toContainText("「Pro」プランに変更しました。");
  await expect(content.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await expect(content.getByText("上限まであと 17 体")).toBeVisible();
  await capture(page, "plan-mobile-pro-390");

  // Narrow 320px viewport has no horizontal overflow and preserves 44px+ controls.
  await page.setViewportSize({ width: 320, height: 640 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
  await entry.click();
  const chooser = content.getByRole("dialog",{name:"プランを選択"});
  await expect(chooser).toBeVisible();
  expect(await chooser.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page,"chooser-320");
  const buttonBox = await content.getByRole("button", { name: "プランを変更" }).boundingBox();
  expect(buttonBox!.height).toBeGreaterThanOrEqual(44);
});
