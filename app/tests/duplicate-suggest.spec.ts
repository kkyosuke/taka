import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { localOrigin, loginByAPI } from "./task-client";

const evidenceDir = resolve(process.cwd(), "../docs/pr-evidence/auto-duplicate-suggest");
const captureEvidence = process.env.CAPTURE_EVIDENCE === "1";

async function saveShot(page: Page, name: string) {
  if (!captureEvidence) return;
  const target = resolve(evidenceDir, name);
  mkdirSync(dirname(target), { recursive: true });
  await page.screenshot({ path: target, fullPage: false });
}

async function installClsObserver(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __cls?: number }).__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
          if (!shift.hadRecentInput) {
            (window as unknown as { __cls: number }).__cls += shift.value || 0;
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      /* ignore unsupported browsers */
    }
  });
}

async function readCls(page: Page): Promise<number> {
  return page.evaluate(() => Number((window as unknown as { __cls?: number }).__cls ?? 0));
}

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.96" } });

test("新規作成フォームのリアルタイム重複サジェスト・詳細のワンタップ統合・ピッカー優先表示（PC/スマホ昼夜・CLSゼロ）", async ({
  browser,
}) => {
  const origin = localOrigin();
  const headers = { origin };
  const ctx = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1280, height: 860 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.96" },
  });

  try {
    await loginByAPI(ctx.request, "dup-suggest-e2e@example.test");

    const projRes = await ctx.request.post("/api/tasks/projects", {
      headers,
      data: { name: "請求システム改善", color: "#205bda" },
    });
    expect(projRes.status()).toBe(200);
    const proj = (await projRes.json()) as { id: string };

    const seedTasks = [
      {
        title: "月次請求書PDFのレイアウト崩れを修正",
        description: "合計金額の行が2ページ目にまたがった際の罫線ズレを修正する",
        projectId: proj.id,
      },
      {
        title: "月次請求書PDFの消費税端数計算を確認",
        description: "インボイス対応の端数丸めルールを再確認する",
        projectId: proj.id,
      },
      {
        title: "社内ランチ会の店舗予約",
        description: "来週金曜日の懇親会メンバーを集計する",
      },
    ];
    for (const item of seedTasks) {
      const res = await ctx.request.post("/api/tasks/requests", {
        headers,
        data: { requestId: crypto.randomUUID(), ...item },
      });
      expect(res.status()).toBe(201);
    }

    // 1. PC 1280x860: create form live suggestion, dismiss, non-blocking submit, and detail 1-tap merge
    const pcPage = await ctx.newPage();
    await installClsObserver(pcPage);
    await pcPage.goto("/app#tasks");
    await expect(pcPage.getByText("月次請求書PDFのレイアウト崩れを修正")).toBeVisible();
    expect(await readCls(pcPage)).toBeLessThan(0.001);

    await pcPage.getByRole("button", { name: "依頼する" }).click();
    const dialog = pcPage.locator("#request-editor[open]");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".dup-suggest-box")).toBeHidden();

    // Typing <4 chars keeps box hidden
    await dialog.locator('input[name="title"]').fill("請求書");
    await pcPage.waitForTimeout(380);
    await expect(dialog.locator(".dup-suggest-box")).toBeHidden();

    // Typing similar title triggers live suggestion
    await dialog.locator('input[name="title"]').fill("月次請求書PDFのレイアウト崩れ対応");
    const suggestBox = dialog.locator(".dup-suggest-box");
    await expect(suggestBox).toBeVisible();
    await expect(suggestBox).toContainText("似ている既存タスクがあります");
    await expect(suggestBox).toContainText("月次請求書PDFのレイアウト崩れを修正");
    await expect(suggestBox).not.toContainText("社内ランチ会の店舗予約");
    const detailLink = suggestBox.locator(".dup-suggest-link").first();
    await expect(detailLink).toHaveAttribute("target", "_blank");
    await saveShot(pcPage, "create-suggest-pc-1280.png");

    // Dismiss hides suggestions without clearing draft
    await suggestBox.locator("[data-dup-dismiss]").click();
    await expect(suggestBox).toBeHidden();
    await expect(dialog.locator('input[name="title"]')).toHaveValue("月次請求書PDFのレイアウト崩れ対応");

    // Submit is never blocked by suggestions
    await dialog.getByRole("button", { name: "依頼を登録" }).click();
    await expect(dialog).toBeHidden();

    // W02 detail opens automatically for the newly created task
    const w02 = pcPage.locator("#w02");
    await expect(w02).toBeVisible();
    await expect(w02.locator("#w-title")).toContainText("月次請求書PDFのレイアウト崩れ対応");
    const inlineSuggest = w02.locator(".dup-suggest-inline");
    await expect(inlineSuggest).toBeVisible();
    await expect(inlineSuggest).toContainText("月次請求書PDFのレイアウト崩れを修正");
    await expect(w02.locator(".task-attachments .detail-utility-count")).not.toHaveText("—");
    await saveShot(pcPage, "detail-suggest-pc-1280.png");

    // Duplicate picker lists auto-suggested candidate at top with "★ 候補 · "
    await w02.locator("[data-duplicate-select]").click();
    const picker = pcPage.locator("dialog.duplicate-picker[open]");
    await expect(picker).toBeVisible();
    const firstOptionText = await picker.locator("#duplicate-target option").nth(1).textContent();
    expect(firstOptionText).toContain("★ 候補 · ");
    expect(firstOptionText).toContain("月次請求書PDFのレイアウト崩れを修正");
    await picker.locator("[data-duplicate-cancel]").click();
    await expect(picker).toBeHidden();

    // 1-tap merge from inline suggestion
    await inlineSuggest.locator("[data-duplicate-quick-link]").first().click();
    await expect(w02.locator(".task-duplicates .detail-utility-count")).toHaveText("1件");
    await expect(w02.locator(".task-duplicates .detail-utility-list")).toContainText("月次請求書PDFのレイアウト崩れを修正");
    await expect(w02.locator(".dup-suggest-inline")).toHaveCount(0);
    await pcPage.close();

    // Create another unmerged similar task for mobile detail night screenshot
    const mobileDetailTaskRes = await ctx.request.post("/api/tasks/requests", {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        title: "月次請求書PDFのレイアウト見直し",
        description: "改ページ時のレイアウトを確認する",
        projectId: proj.id,
      },
    });
    expect(mobileDetailTaskRes.status()).toBe(201);
    const mobileDetailTask = (await mobileDetailTaskRes.json()) as { id: string };

    // 2. Mobile 390x780 Day: #create form live suggestion, zero CLS, unobstructed 担当, >=44px tap targets, no horizontal overflow
    const mobCtx = await browser.newContext({
      baseURL: origin,
      viewport: { width: 390, height: 780 },
      hasTouch: true,
      isMobile: true,
      extraHTTPHeaders: { "x-forwarded-for": "192.0.2.96" },
    });
    try {
      await loginByAPI(mobCtx.request, "dup-suggest-e2e@example.test");
      const mobPage = await mobCtx.newPage();
      await installClsObserver(mobPage);
      await seedDisplay(mobPage, { theme: "light" });
      await mobPage.goto("/app#create");
      const createForm = mobPage.locator("#create-editor form");
      await expect(createForm).toBeVisible();
      await expect(createForm.locator(".dup-suggest-box")).toBeHidden();
      expect(await readCls(mobPage)).toBeLessThan(0.001);

      await createForm.locator('input[name="title"]').fill("月次請求書PDFのレイアウト修正案");
      const mobSuggest = createForm.locator(".dup-suggest-box");
      await expect(mobSuggest).toBeVisible();
      await expect(mobSuggest).toContainText("月次請求書PDFのレイアウト崩れを修正");
      await mobSuggest.scrollIntoViewIfNeeded();

      const mobMetrics = await mobPage.evaluate(() => {
        const dismiss = document.querySelector("#create-editor .dup-suggest-dismiss")?.getBoundingClientRect();
        const link = document.querySelector("#create-editor .dup-suggest-link")?.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          dismissH: dismiss?.height ?? 0,
          linkH: link?.height ?? 0,
        };
      });
      expect(mobMetrics.overflow).toBe(false);
      expect(mobMetrics.dismissH).toBeGreaterThanOrEqual(44);
      expect(mobMetrics.linkH).toBeGreaterThanOrEqual(44);
      await saveShot(mobPage, "suggest-mobile-day-390.png");

      // 3. Mobile 390x780 Night: #w02 detail inline duplicate suggestion (already-merged child is excluded)
      await setDarkMode(mobPage);
      await mobPage.goto(`/app#tasks/${mobileDetailTask.id}`);
      await mobPage.reload();
      const mobW02 = mobPage.locator("#w02");
      await expect(mobW02).toBeVisible();
      const mobInline = mobW02.locator(".dup-suggest-inline");
      await expect(mobInline).toBeVisible();
      await mobInline.scrollIntoViewIfNeeded();
      await expect(mobInline).toContainText("月次請求書PDFのレイアウト崩れを修正");
      await expect(mobInline).not.toContainText("月次請求書PDFのレイアウト崩れ対応");

      const nightMetrics = await mobPage.evaluate(() => {
        const btn = document.querySelector("#w02 .dup-suggest-quick-btn")?.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          btnH: btn?.height ?? 0,
          skyLight: document.getElementById("mobile-sky")?.dataset.light ?? "",
        };
      });
      expect(nightMetrics.overflow).toBe(false);
      expect(nightMetrics.btnH).toBeGreaterThanOrEqual(44);
      expect(nightMetrics.skyLight).toBe("night");
      await saveShot(mobPage, "suggest-mobile-night-390.png");

      // 4. 320px narrow mobile overflow check
      await mobPage.setViewportSize({ width: 320, height: 640 });
      await mobInline.scrollIntoViewIfNeeded();
      const narrowOverflow = await mobPage.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      expect(narrowOverflow).toBe(false);
      await mobPage.close();
    } finally {
      await mobCtx.close();
    }
  } finally {
    await ctx.close();
  }
});
