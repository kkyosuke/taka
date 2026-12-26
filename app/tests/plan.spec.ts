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
  "プラン API は未認証・別オリジン・AI キー・別ボード・不正入力を拒否し、無料・Pro・Premium の変更を保存する",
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
      expect(initialBody.plan.activeAgentLimit).toBe(2);
      expect(initialBody.plan.monthlyScheduledTasksLimit).toBe(10);
      expect(initialBody.plan.monthlyAiCallsLimit).toBe(30);
      expect(initialBody.plan.monthlyLiveSecondsLimit).toBe(180);
      expect(initialBody.plan.liveSessionMaxSeconds).toBe(180);
      expect(initialBody.plan.sharedProjectsLimit).toBe(1);
      expect(initialBody.plan.projectMembersLimit).toBe(2);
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

      // Owner upgrades Free -> Pro -> Premium -> Apex and verifies other user stays on Free.
      const upgraded = await request.patch("/api/account/plan", {
        headers: { origin: baseURL! },
        data: { planId: "pro" },
      });
      expect(upgraded.status()).toBe(200);
      const proBody = await upgraded.json();
      expect(proBody.plan.id).toBe("pro");
      expect(proBody.plan.activeAgentLimit).toBe(5);
      expect(proBody.plan.monthlyScheduledTasksLimit).toBe(30);
      expect(proBody.plan.monthlyAiCallsLimit).toBe(300);
      expect(proBody.plan.monthlyLiveSecondsLimit).toBe(900);
      expect(proBody.plan.liveSessionMaxSeconds).toBe(180);
      expect(proBody.plan.sharedProjectsLimit).toBe(5);
      expect(proBody.plan.projectMembersLimit).toBe(5);
      expect(proBody.plan.attachmentStorageLimitBytes).toBe(1 * 1024 * 1024 * 1024);

      const premiumRes = await request.patch("/api/account/plan", {
        headers: { origin: baseURL! },
        data: { planId: "premium" },
      });
      expect(premiumRes.status()).toBe(200);
      const premiumBody = await premiumRes.json();
      expect(premiumBody.plan.id).toBe("premium");
      expect(premiumBody.plan.activeAgentLimit).toBe(10);
      expect(premiumBody.plan.monthlyScheduledTasksLimit).toBeNull();
      expect(premiumBody.plan.monthlyAiCallsLimit).toBe(1000);
      expect(premiumBody.plan.monthlyLiveSecondsLimit).toBe(2700);
      expect(premiumBody.plan.liveSessionMaxSeconds).toBe(300);
      expect(premiumBody.plan.sharedProjectsLimit).toBe(15);
      expect(premiumBody.plan.projectMembersLimit).toBe(15);
      expect(premiumBody.plan.attachmentStorageLimitBytes).toBe(5 * 1024 * 1024 * 1024);

      const apexRes = await request.patch("/api/account/plan", {
        headers: { origin: baseURL! },
        data: { planId: "apex" },
      });
      expect(apexRes.status()).toBe(200);
      const apexBody = await apexRes.json();
      expect(apexBody.plan.id).toBe("apex");
      expect(apexBody.plan.activeAgentLimit).toBe(25);
      expect(apexBody.plan.monthlyScheduledTasksLimit).toBeNull();
      expect(apexBody.plan.monthlyAiCallsLimit).toBe(3000);
      expect(apexBody.plan.monthlyLiveSecondsLimit).toBe(7200);
      expect(apexBody.plan.liveSessionMaxSeconds).toBe(600);
      expect(apexBody.plan.sharedProjectsLimit).toBeNull();
      expect(apexBody.plan.projectMembersLimit).toBe(50);
      expect(apexBody.plan.attachmentStorageLimitBytes).toBe(20 * 1024 * 1024 * 1024);

      expect((await (await otherContext.get("/api/account/plan")).json()).plan.id).toBe("free");

      // Owner downgrades Apex -> Free.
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

test("未ログイン時は表示せず、アカウントアイコンの「プラン」で6項目の実カウント・上限残り・Pro/Premium/Apexアップグレードを確認できる（PC）", async ({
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

  // Standalone /account shows Free limits and remaining counts for all 6 metrics with no upgrade callout yet.
  const accountPlan = page.getByRole("region", { name: "ボードのプラン" });
  await expect(accountPlan.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(accountPlan.getByText("上限まであと 30 回")).toBeVisible();
  await expect(accountPlan.getByText("上限まで残り 3 分")).toBeVisible();
  await expect(accountPlan.getByText("上限まであと 2 体")).toBeVisible();
  await expect(accountPlan.getByText("上限まであと 1 件")).toBeVisible();
  await expect(accountPlan.getByText("上限まであと 10 件")).toBeVisible();
  await expect(accountPlan.getByText("上限まで残り 50 MB")).toBeVisible();
  const entry = accountPlan.getByRole("button", {name:"プランを選択"});
  await expect(accountPlan.getByRole("radio")).toHaveCount(0);
  // Account actions stay disabled until hydration. press() does not wait for enabled.
  await expect(entry).toBeEnabled();
  await entry.press("Enter");
  await expect(accountPlan.getByRole("button", { name: "プランを変更" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(entry).toBeFocused();
  await expect(accountPlan.getByRole("button", { name: /アップグレード/ })).toHaveCount(0);

  await page.getByRole("link", { name: "Todo を開く" }).click();
  const origin = new URL(page.url()).origin;

  // Counter 1: Active AI agents (Free max 2 -> 3rd rejected with 429).
  const a1 = await registerAgent(page, "Codex");
  const a2 = await registerAgent(page, "Claude Code");
  const ai = agentClient(page, a1.token);
  expect((await ai("")).tasks).toEqual([]);
  const thirdOnFree = await page.request.post("/api/tasks/agents", {
    headers: { origin },
    data: { name: "3体目" },
  });
  expect(thirdOnFree.status()).toBe(429);

  // Counter 2: Attachment storage (upload increases exact byte count, delete restores 0).
  const task = await ai("", { title: "カウント確認タスク" }, 201);
  const uploadRes = await page.request.post(`/api/tasks/${task.id}/attachments`, {
    headers: {
      origin,
      "x-attachment-name": encodeURIComponent("sample.html"),
      "content-type": "text/html",
    },
    data: "<p>storage counter check</p>",
  });
  expect(uploadRes.status()).toBe(201);
  const uploaded = await uploadRes.json();
  expect(uploaded.size).toBeGreaterThan(0);

  const planAfterUpload = await (await page.request.get("/api/account/plan")).json();
  expect(planAfterUpload.usage.attachmentStorageBytes).toBe(uploaded.size);
  expect(planAfterUpload.usage.activeAgents).toBe(2);

  // Counter 3: Monthly scheduled task generation (hourly schedule generates tasks capped by Free 10/month).
  const schedRes = await page.request.post("/api/tasks/schedules", {
    headers: { origin },
    data: {
      agentId: a1.id,
      title: "カウント確認の定期タスク",
      brief: { goal: "確認", work: "状況を確認する", done: "報告する" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "hourly", minute: 59 },
    },
  });
  expect(schedRes.status()).toBe(200);
  const planAfterSchedule = await (await page.request.get("/api/account/plan")).json();
  expect(planAfterSchedule.usage.monthlyScheduledTasks).toBeLessThanOrEqual(10);

  // Open the account icon menu and verify both "使用量" and "プラン・お支払い" under ボード管理.
  await page.getByRole("button", { name: "設定" }).click();
  const popup = page.locator("#settings-menu");
  await expect(popup.getByRole("link", { name: "使用量" })).toBeVisible();
  await expect(popup.getByRole("link", { name: "プラン・お支払い" })).toBeVisible();
  await capture(page, "plan-menu-1280");
  await popup.getByRole("link", { name: "使用量" }).click();

  await expect(page).toHaveURL(/#usage$/);
  const content = page.locator("#settings-content");
  await expect(content.getByRole("heading", { level: 1, name: "使用量" })).toBeVisible();
  await expect(content.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(content.getByText("2 体 / 2 体")).toBeVisible();
  await expect(content.getByText("上限到達（残り 0 体）")).toBeVisible();
  await expect(content.getByText(`${planAfterSchedule.usage.monthlyScheduledTasks} 件 / 10 件`)).toBeVisible();
  await expect(content.getByText(`${uploaded.size} バイト / 50 MB`)).toBeVisible();
  await expect(content.getByText("無料プランの上限に達した項目があります")).toBeVisible();
  const upgradeToPro = content.getByRole("button", { name: "Pro プランにアップグレード" });
  await expect(upgradeToPro).toBeVisible();
  await capture(page, "plan-limit-1280");

  // Delete attachment and confirm live storage counter drops back to 0.
  const delAtt = await page.request.delete(`/api/tasks/${task.id}/attachments/${uploaded.id}`, {
    headers: { origin },
  });
  expect(delAtt.status()).toBe(204);
  const planAfterDelete = await (await page.request.get("/api/account/plan")).json();
  expect(planAfterDelete.usage.attachmentStorageBytes).toBe(0);

  // Upgrade Free -> Pro via the modal chooser directly from #usage; no PATCH fires until confirmed.
  const dialog = content.getByRole("dialog", { name: "プランを選択" });
  let writes = 0;
  page.on("request", (req) => {
    if (req.method() === "PATCH" && req.url().endsWith("/api/account/plan")) writes++;
  });
  await upgradeToPro.click();
  await expect(dialog.getByRole("radio", { name: /^Pro/ })).toBeChecked();
  await capture(page, "chooser-1280");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(upgradeToPro).toBeFocused();
  await upgradeToPro.click();
  expect(writes).toBe(0);
  await dialog.getByRole("button", { name: "プランを変更" }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toBe(1);
  const statusNotice = content.getByRole("status");
  await expect(statusNotice).toContainText("「Pro」プランに変更しました。");
  await expect(statusNotice).toBeInViewport();
  await expect(content.getByText("現在のプラン：Pro", { exact: true })).toBeVisible();
  await expect(content.getByText("2 体 / 5 体")).toBeVisible();
  await expect(content.getByText("上限まであと 3 体")).toBeVisible();
  await expect(content.getByText("上限まであと 300 回")).toBeVisible();
  await expect(content.getByText("上限まで残り 1 GB")).toBeVisible();
  await expect(content.getByRole("button", { name: /アップグレード/ })).toHaveCount(0);
  await capture(page, "plan-pro-1280");

  // Fill Pro's 5-agent limit (6th rejected with 429) -> Premium upgrade prompt opens chooser with Premium selected.
  await registerAgent(page, "Gemini CLI");
  await registerAgent(page, "Review Bot");
  await registerAgent(page, "Docs Bot");
  const sixthOnPro = await page.request.post("/api/tasks/agents", {
    headers: { origin },
    data: { name: "6体目" },
  });
  expect(sixthOnPro.status()).toBe(429);

  await page.reload();
  await expect(content.getByText("5 体 / 5 体")).toBeVisible();
  await expect(content.getByText("Proプランの上限に達した項目があります")).toBeVisible();
  const upgradeToPremium = content.getByRole("button", { name: "Premium プランにアップグレード" });
  await expect(upgradeToPremium).toBeVisible();
  await upgradeToPremium.click();
  await expect(dialog.getByRole("radio", { name: /^Premium/ })).toBeChecked();
  await dialog.getByRole("button", { name: "プランを変更" }).click();
  await expect(dialog).toBeHidden();
  await expect(content.getByRole("status")).toContainText("「Premium」プランに変更しました。");
  await expect(content.getByText("現在のプラン：Premium", { exact: true })).toBeVisible();
  await expect(content.getByText("5 体 / 10 体")).toBeVisible();
  await expect(content.getByText("上限まであと 5 体")).toBeVisible();
  await expect(content.getByText("上限なし")).toBeVisible();
  await capture(page, "plan-premium-1280");

  // Register 6th agent on Premium, then switch to #plan, upgrade to Apex, and downgrade Apex -> Free while over limit.
  await registerAgent(page, "QA Bot");
  await content.getByRole("link", { name: "プラン・お支払いを見る" }).click();
  await expect(page).toHaveURL(/#plan$/);
  await expect(
    content.getByRole("heading", { level: 1, name: "プラン・お支払い" }),
  ).toBeVisible();
  await content.getByRole("button", { name: "プランを選択" }).click();
  await dialog.getByRole("radio", { name: /^Apex/ }).check();
  await dialog.getByRole("button", { name: "プランを変更" }).click();
  await expect(dialog).toBeHidden();
  await expect(content.getByRole("status")).toContainText("「Apex」プランに変更しました。");
  await expect(content.getByText("現在のプラン：Apex", { exact: true })).toBeVisible();
  await expect(content.getByText("通常 ¥6,000／月")).toBeVisible();
  await expect(content.getByText("¥4,200／月（税込）")).toBeVisible();
  await capture(page, "plan-apex-1280");

  await content.getByRole("button", { name: "プランを選択" }).click();
  await dialog.getByRole("radio", { name: /^無料/ }).check();
  await expect(dialog.getByText(/既存データは削除されませんが/)).toBeVisible();
  await dialog.getByRole("button", { name: "プランを変更" }).click();
  await expect(dialog).toBeHidden();
  await expect(content.getByRole("status")).toContainText("「無料」プランに変更しました。");
  await expect(content.getByText("上限超過中", { exact: true })).toBeVisible();
  await content.getByRole("link", { name: /今月の使用量/ }).click();
  await expect(page).toHaveURL(/#usage$/);
  await expect(content.getByText("6 体 / 2 体")).toBeVisible();
  await expect(content.getByText("4 体超過中")).toBeVisible();
  await expect(content.getByText("無料プランの上限を超えている項目があります")).toBeVisible();
  await page.evaluate(() => scrollTo(0, 0));
  await capture(page, "plan-overlimit-1280");

  // Adding a 7th agent on Free is rejected, while existing agents continue working.
  const seventhOnFree = await page.request.post("/api/tasks/agents", {
    headers: { origin },
    data: { name: "7体目" },
  });
  expect(seventhOnFree.status()).toBe(429);
  expect((await ai("")).tasks.length).toBeGreaterThanOrEqual(1);

  // Deleting an agent decrements the live counter (6 -> 5).
  const delAgent = await page.request.delete(`/api/tasks/agents/${a2.id}`, {
    headers: { origin },
  });
  expect(delAgent.status()).toBe(200);
  const planAfterAgentDelete = await (await page.request.get("/api/account/plan")).json();
  expect(planAfterAgentDelete.usage.activeAgents).toBe(5);

  // Account settings inside the board links smoothly to #plan with status summary.
  await page.locator('#page-settings aside a[href="#account"]').click();
  const planLink = page.locator('#account-controls a[href="#plan"]');
  await expect(planLink).toContainText("ボードのプラン");
  await expect(planLink).toContainText("無料・上限超過中");
  await planLink.click();
  await expect(page).toHaveURL(/#plan$/);
  await expect(
    content.getByRole("heading", { level: 1, name: "プラン・お支払い" }),
  ).toBeVisible();
});

test("スマホ（390px・320px）でもアカウントアイコンの「使用量」「プラン・お支払い」から変更でき、通信失敗後に再試行できる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "plan-mobile@example.test");
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.evaluate(()=>localStorage.setItem("taka.display.v1",JSON.stringify({theme:"dark",textSize:"largest"})));
  await page.reload();
  await registerAgent(page, "Codex");
  await registerAgent(page, "Claude Code");

  await page.getByRole("button", { name: "設定" }).click();
  await page.locator('#settings-menu a[href="#usage"]').click();
  await expect(page).toHaveURL(/#usage$/);

  const content = page.locator("#settings-content");
  await expect(content.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(content.getByText("上限到達（残り 0 体）")).toBeVisible();
  await expect(content.getByRole("button", { name: "Pro プランにアップグレード" })).toBeVisible();
  await expect(page.locator(".settings-traveler")).toHaveCount(0);
  await capture(page, "plan-mobile-limit-390");

  // Navigate to #plan from #usage link.
  await content.getByRole("link", { name: "プラン・お支払いを見る" }).click();
  await expect(page).toHaveURL(/#plan$/);

  // Simulate one transient 500 error and verify error alert and radio selection are preserved.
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
  await page.evaluate(() => scrollTo(0, 0));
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
