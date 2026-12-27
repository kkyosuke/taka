import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";

test.use({
  viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true,
  reducedMotion: "reduce",
});

test("スマホは短いTodoと長い一覧の上下端でメニューを固定し、通常スクロールを維持する", async ({ page }) => {
  const { api } = await setup(page, "board-vertical-overscroll");
  for (let n = 1; n <= 10; n++) {
    const { id } = await api("", { title: `表示確認用の依頼 ${n}` }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
  }
  await page.goto("/app?overscroll-check#todo");
  await expect(page.getByText("お疲れさま！", { exact: true })).toBeVisible();
  const root = page.locator("html");
  await expect(root).toHaveCSS("overscroll-behavior-y", "none");
  await expect(root).toHaveCSS("overscroll-behavior-x", "auto");

  const cdp = await page.context().newCDPSession(page);
  const drag = async (distance: number) => {
    const point = (y: number) => [{ x: 28, y }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(390) });
    for (let step = 1; step <= 8; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove", touchPoints: point(390 + distance * step / 8),
      });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const geometry = () => page.evaluate(() => {
    const header = document.querySelector("body > header")!.getBoundingClientRect();
    const nav = document.querySelector('nav[aria-label="メイン"]')!.getBoundingClientRect();
    const root = document.scrollingElement!;
    return { top: Math.round(header.top), bottom: Math.round(nav.bottom),
      height: innerHeight, scroll: Math.round(scrollY), max: root.scrollHeight - root.clientHeight };
  });
  const fixed = async () => {
    const box = await geometry();
    expect(box.top).toBe(0);
    expect(box.bottom).toBe(box.height);
    return box;
  };

  await drag(220);
  expect((await fixed()).scroll).toBe(0);
  await capture(page, "todo-no-overscroll");
  await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "タスク一覧" }).tap();
  await expect(page.getByRole("heading", { name: "タスク一覧" })).toBeVisible();
  await expect(page.getByRole("link", { name: "表示確認用の依頼 10", exact: true })).toBeVisible();
  const start = await fixed();
  expect(start.max).toBeGreaterThan(300);
  await drag(-210);
  await expect.poll(async () => (await geometry()).scroll).toBeGreaterThan(30);
  await fixed();
  await page.evaluate(() => scrollTo({ top: document.scrollingElement!.scrollHeight, behavior: "instant" }));
  await expect.poll(async () => { const p = await geometry(); return p.max - p.scroll; }).toBe(0);
  await drag(-180);
  const end = await fixed();
  expect(end.scroll).toBe(end.max);
  await capture(page, "task-list-no-overscroll");

  await page.setViewportSize({ width: 1366, height: 820 });
  await expect(root).toHaveCSS("overscroll-behavior-y", "auto");
});

test.describe("タスク一覧のスクロール時に下部フッターが消えない回帰・シナリオ検証", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "no-preference",
  });

  test("長いタスク一覧の上下スクロール・ビューポート高さ変化・ダークモード・320px幅で下部フッターが常に最前面固定され操作できる", async ({ page }) => {
    const { api } = await setup(page, "task-list-footer-scroll");
    const titles = [
      "顧客向けリリースノートの最終確認",
      "週次バックアップ手順の見直し",
      "請求書PDFの余白とフォント確認",
      "夜間通知の配信間隔チューニング",
      "新規オンボーディング案内の文面整理",
      "APIレート制限の監視しきい値調整",
      "問い合わせフォームのバリデーション改善",
      "デザインシステムのトークン棚卸し",
      "モバイル表示の余白バランス点検",
      "定期タスク実行ログの保持期間確認",
      "検索フィルターの応答速度測定",
      "エラー画面の誘導リンク見直し",
      "権限チェックの監査レポート作成",
      "テストデータの生成スクリプト整理",
      "ドキュメント目次と用語統一の確認",
      "キャッシュ失効タイミングの検証",
    ];
    for (let i = 0; i < titles.length; i++) {
      const { id } = await api("", { title: titles[i] }, 201);
      if (i % 3 === 0) {
        await api("/" + id + "/claim", { assignedOnly: false });
        await api("/" + id + "/questions", {
          version: 1,
          message: "この内容で進めてよいでしょうか？",
          replyOptions: ["進める", "修正する"],
        });
      } else if (i % 3 === 1) {
        await api("/" + id + "/claim", { assignedOnly: false });
        await api("/" + id + "/progress", {
          version: 1,
          message: "手順と対象範囲を確認しています。",
        });
      }
    }

    await page.addInitScript(() => {
      (window as unknown as { __cls?: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
          if (!shift.hadRecentInput) {
            (window as unknown as { __cls: number }).__cls += shift.value ?? 0;
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    });

    await page.goto("/app#tasks");
    await expect(page.getByRole("heading", { name: "タスク一覧" })).toBeVisible();
    await expect(page.getByRole("link", { name: titles[0], exact: true })).toBeVisible();

    const assertFooterVisibleAndClickable = async (label: string) => {
      const state = await page.evaluate(() => {
        const header = document.querySelector("body > header") as HTMLElement;
        const nav = document.querySelector('nav[aria-label="メイン"]') as HTMLElement;
        const headerStyle = getComputedStyle(header);
        const navStyle = getComputedStyle(nav);
        const headerRect = header.getBoundingClientRect();
        const navRect = nav.getBoundingClientRect();
        const items = [...nav.querySelectorAll<HTMLElement>(":scope > a")].filter((el) => !el.hidden);
        const hits = items.map((el) => {
          const r = el.getBoundingClientRect();
          const cx = Math.round(r.left + r.width / 2);
          const cy = Math.round(r.top + r.height / 2);
          const hit = document.elementFromPoint(cx, cy);
          return {
            href: el.getAttribute("href"),
            width: Math.round(r.width),
            height: Math.round(r.height),
            inNav: Boolean(hit && nav.contains(hit)),
          };
        });
        const root = document.scrollingElement!;
        return {
          headerPosition: headerStyle.position,
          headerZIndex: headerStyle.zIndex,
          headerTop: Math.round(headerRect.top),
          navPosition: navStyle.position,
          navTransform: navStyle.transform,
          navWillChange: navStyle.willChange,
          navVisibility: navStyle.visibility,
          navOpacity: navStyle.opacity,
          navTop: Math.round(navRect.top),
          navBottom: Math.round(navRect.bottom),
          navHeight: Math.round(navRect.height),
          innerHeight,
          innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          scrollY: Math.round(scrollY),
          maxScroll: Math.max(0, root.scrollHeight - root.clientHeight),
          bodyOverflowX: getComputedStyle(document.body).overflowX,
          tabCount: items.length,
          hits,
        };
      });

      expect(state.headerPosition, `${label}: header position`).toBe("sticky");
      expect(state.headerZIndex, `${label}: header z-index`).toBe("3");
      expect(state.headerTop, `${label}: header pinned top`).toBe(0);
      expect(state.navPosition, `${label}: nav fixed`).toBe("fixed");
      expect(state.navTransform, `${label}: nav own GPU layer`).not.toBe("none");
      expect(state.navWillChange, `${label}: nav will-change`).toContain("transform");
      expect(state.navVisibility, `${label}: nav visibility`).toBe("visible");
      expect(state.navOpacity, `${label}: nav opacity`).toBe("1");
      expect(state.navBottom, `${label}: nav bottom === viewport height`).toBe(state.innerHeight);
      expect(state.navHeight, `${label}: nav height`).toBeGreaterThanOrEqual(70);
      expect(state.bodyOverflowX, `${label}: body overflow-x clip`).toBe("clip");
      expect(state.scrollWidth, `${label}: no horizontal overflow`).toBeLessThanOrEqual(state.innerWidth);
      expect(state.tabCount, `${label}: 5 mobile tabs`).toBe(5);
      for (const hit of state.hits) {
        expect(hit.inNav, `${label}: tab ${hit.href} clickable on top of list`).toBe(true);
      }
      return state;
    };

    const initial = await assertFooterVisibleAndClickable("top");
    expect(initial.maxScroll).toBeGreaterThan(500);

    // Touch drag down through the list
    const cdp = await page.context().newCDPSession(page);
    const touchSwipeVertical = async (startY: number, endY: number) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 195, y: startY }] });
      for (let s = 1; s <= 10; s++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: 195, y: startY + ((endY - startY) * s) / 10 }],
        });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };

    const waitForScrollSettled = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            let last = scrollY;
            let stable = 0;
            const check = () => {
              if (scrollY === last) stable++;
              else {
                stable = 0;
                last = scrollY;
              }
              if (stable >= 4) resolve();
              else requestAnimationFrame(check);
            };
            requestAnimationFrame(check);
          }),
      );

    await touchSwipeVertical(620, 220);
    await expect.poll(async () => page.evaluate(() => Math.round(scrollY))).toBeGreaterThan(120);
    await waitForScrollSettled();
    await assertFooterVisibleAndClickable("after-touch-scroll");

    // Mid-scroll position (screenshot in light mode regardless of wall-clock hour)
    const midY = Math.round(initial.maxScroll * 0.45);
    await page.evaluate((y) => {
      const sky = document.getElementById("mobile-sky");
      if (sky) sky.dataset.light = "day";
      scrollTo({ top: y, behavior: "instant" });
    }, midY);
    await expect.poll(async () => page.evaluate(() => Math.round(scrollY))).toBeGreaterThanOrEqual(midY - 2);
    await assertFooterVisibleAndClickable("mid-scroll-light");

    const evidenceDir = process.env.TAKA_EVIDENCE_DIR;
    if (evidenceDir) {
      await page.screenshot({ path: `${evidenceDir}/task-list-scrolled-light-390.png` });
    }

    // Scroll to absolute bottom and verify footer stays above bottom rows
    await page.evaluate(() => scrollTo({ top: document.scrollingElement!.scrollHeight, behavior: "instant" }));
    await expect.poll(async () => {
      return page.evaluate(() => document.scrollingElement!.scrollHeight - document.scrollingElement!.clientHeight - Math.round(scrollY));
    }).toBeLessThanOrEqual(1);
    await assertFooterVisibleAndClickable("bottom-scroll");

    // Simulate mobile browser address bar hiding/showing (viewport height resize mid-scroll)
    await page.setViewportSize({ width: 390, height: 740 });
    await assertFooterVisibleAndClickable("resized-shorter-viewport");
    await page.setViewportSize({ width: 390, height: 844 });
    await assertFooterVisibleAndClickable("resized-taller-viewport");

    // Dark/night mode scrolled verification
    await page.evaluate(() => {
      const sky = document.getElementById("mobile-sky");
      if (sky) sky.dataset.light = "night";
      scrollTo({ top: Math.round((document.scrollingElement!.scrollHeight - document.scrollingElement!.clientHeight) * 0.5), behavior: "instant" });
    });
    await assertFooterVisibleAndClickable("mid-scroll-dark");
    if (evidenceDir) {
      await page.screenshot({ path: `${evidenceDir}/task-list-scrolled-dark-390.png` });
    }

    // 320px narrow mobile verification
    await page.evaluate(() => {
      const sky = document.getElementById("mobile-sky");
      if (sky) sky.dataset.light = "day";
    });
    await page.setViewportSize({ width: 320, height: 760 });
    await page.evaluate(() => {
      scrollTo({ top: Math.round((document.scrollingElement!.scrollHeight - document.scrollingElement!.clientHeight) * 0.4), behavior: "instant" });
    });
    await assertFooterVisibleAndClickable("mid-scroll-320");
    if (evidenceDir) {
      await page.screenshot({ path: `${evidenceDir}/task-list-scrolled-320.png` });
    }

    // Scenario check: tapping another tab from scrolled task list works immediately and returning preserves footer
    await page.setViewportSize({ width: 390, height: 844 });
    // Wait for both layout and visual viewports, any active fling scroll, and the fixed footer
    // to finish settling before sending a single touch at the new screen coordinates.
    await page.waitForFunction(
      () =>
        innerWidth === 390 &&
        innerHeight === 844 &&
        visualViewport?.width === 390 &&
        visualViewport.height === 844,
    );
    await waitForScrollSettled();
    await assertFooterVisibleAndClickable("restored-390");
    await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "Todo" }).tap();
    await expect(page.locator("#page-todo")).toBeVisible();
    await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "タスク一覧" }).tap();
    await expect(page.getByRole("heading", { name: "タスク一覧" })).toBeVisible();
    await assertFooterVisibleAndClickable("returned-from-todo");

    const cls = await page.evaluate(() => (window as unknown as { __cls?: number }).__cls ?? 0);
    expect(cls, "CLS must remain < 0.001").toBeLessThan(0.001);
  });
});

