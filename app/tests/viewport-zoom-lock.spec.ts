import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.244" },
});

test("画面全体のピンチ・ダブルタップ・入力自動ズームは抑止され、1本指操作・ボタン連打・入力欄・カレンダーピンチ・画像赤入れエディタは維持される", async ({
  page,
}) => {
  await setup(page, "zoom-lock");
  await seedDisplay(page, { theme: "light", textSize: "tiny" });
  await page.addInitScript(() => {
    const state = { cls: 0 };
    (window as unknown as { __zoomLockCls?: { cls: number } }).__zoomLockCls = state;
    if (typeof PerformanceObserver === "function") {
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as Array<PerformanceEntry & { hadRecentInput?: boolean; value?: number }>) {
            if (!entry.hadRecentInput && typeof entry.value === "number") state.cls += entry.value;
          }
        }).observe({ type: "layout-shift", buffered: true });
      } catch {
        // WebKit does not support the layout-shift entry type.
      }
    }
  });
  await page.goto("/app#todo");
  await expect(page.locator("#page-todo")).toBeVisible();
  const todoCls = await page.evaluate(() => (window as unknown as { __zoomLockCls?: { cls: number } }).__zoomLockCls?.cls ?? 0);
  expect(todoCls).toBeLessThan(0.001);

  // 1. Viewport meta tag & computed touch-action forbid browser pinch and double-tap zoom (portrait & landscape).
  const viewportContent = await page.locator('meta[name="viewport"]').getAttribute("content");
  expect(viewportContent).toContain("minimum-scale=1");
  expect(viewportContent).toContain("maximum-scale=1");
  expect(viewportContent).toContain("user-scalable=no");

  const portraitTouchActions = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).touchAction,
    body: getComputedStyle(document.body).touchAction,
    nav: getComputedStyle(document.querySelector("body > header nav")!).touchAction,
    todo: getComputedStyle(document.getElementById("page-todo")!).touchAction,
  }));
  for (const val of Object.values(portraitTouchActions)) {
    expect(val).not.toContain("pinch-zoom");
    expect(val).not.toBe("manipulation");
    expect(val).not.toBe("auto");
  }

  // Landscape iPhone width (844x390 > 800px breakpoint) must STILL keep pan-x pan-y.
  await page.setViewportSize({ width: 844, height: 390 });
  const landscapeTouchActions = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).touchAction,
    body: getComputedStyle(document.body).touchAction,
    todo: getComputedStyle(document.getElementById("page-todo")!).touchAction,
  }));
  expect(landscapeTouchActions.html).toBe("pan-x pan-y");
  expect(landscapeTouchActions.body).toBe("pan-x pan-y");
  expect(landscapeTouchActions.todo).toBe("pan-x pan-y");
  await capture(page, "zoom-lock-landscape-844");
  await page.setViewportSize({ width: 390, height: 844 });

  // 2. Normal board area blocks multi-touch and Safari gesturestart/change/end (even if child calls stopPropagation),
  //    blocks double-tap zoom on plain areas, preserves rapid button clicks, and leaves 1-finger touch and textareas alone.
  const todoEvents = await page.evaluate(() => {
    const target = document.getElementById("page-todo")!;
    const mkTouch = (el: EventTarget, id: number, x: number, y: number) => {
      try {
        return new Touch({ identifier: id, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
      } catch {
        return { identifier: id, target: el, clientX: x, clientY: y, pageX: x, pageY: y } as unknown as Touch;
      }
    };
    const mkTouchEvent = (type: string, touches: Touch[], changedTouches: Touch[] = touches) => {
      try {
        return new TouchEvent(type, { bubbles: true, cancelable: true, touches, targetTouches: touches, changedTouches });
      } catch {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(ev, {
          touches: { value: touches },
          targetTouches: { value: touches },
          changedTouches: { value: changedTouches },
        });
        return ev;
      }
    };

    const single = mkTouchEvent("touchmove", [mkTouch(target, 1, 150, 300)]);
    target.dispatchEvent(single);

    const stopBubble = (e: Event) => e.stopPropagation();
    target.addEventListener("touchmove", stopBubble);
    target.addEventListener("gesturestart", stopBubble);
    target.addEventListener("gesturechange", stopBubble);
    target.addEventListener("gestureend", stopBubble);

    const multi = mkTouchEvent("touchmove", [mkTouch(target, 1, 120, 300), mkTouch(target, 2, 240, 300)]);
    target.dispatchEvent(multi);

    const gStart = new Event("gesturestart", { bubbles: true, cancelable: true });
    const gChange = new Event("gesturechange", { bubbles: true, cancelable: true });
    const gEnd = new Event("gestureend", { bubbles: true, cancelable: true });
    target.dispatchEvent(gStart);
    target.dispatchEvent(gChange);
    target.dispatchEvent(gEnd);

    target.removeEventListener("touchmove", stopBubble);
    target.removeEventListener("gesturestart", stopBubble);
    target.removeEventListener("gesturechange", stopBubble);
    target.removeEventListener("gestureend", stopBubble);

    const dispatchTap = (el: EventTarget, x: number, y: number) => {
      const t = mkTouch(el, 1, x, y);
      el.dispatchEvent(mkTouchEvent("touchstart", [t], [t]));
      const end = mkTouchEvent("touchend", [], [t]);
      el.dispatchEvent(end);
      return end.defaultPrevented;
    };

    (window as unknown as { takaZoomLock: { resetTapState: () => void } }).takaZoomLock.resetTapState();
    const firstPlainPrevented = dispatchTap(target, 160, 260);
    const secondPlainPrevented = dispatchTap(target, 165, 262);
    const distantPlainPrevented = dispatchTap(target, 260, 262);

    // Rapid double-tap on interactive button blocks zoom AND preserves the 2nd click
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "連打テスト";
    let btnClicks = 0;
    btn.addEventListener("click", () => {
      btnClicks++;
    });
    target.appendChild(btn);
    (window as unknown as { takaZoomLock: { resetTapState: () => void } }).takaZoomLock.resetTapState();
    const firstBtnPrevented = dispatchTap(btn, 100, 120);
    const secondBtnPrevented = dispatchTap(btn, 102, 121);
    btn.remove();

    // Double-tap inside textarea must NOT be prevented (preserves iOS word selection)
    const ta = document.createElement("textarea");
    target.appendChild(ta);
    (window as unknown as { takaZoomLock: { resetTapState: () => void } }).takaZoomLock.resetTapState();
    dispatchTap(ta, 100, 180);
    const secondTextareaPrevented = dispatchTap(ta, 100, 180);
    ta.remove();

    return {
      singlePrevented: single.defaultPrevented,
      multiPrevented: multi.defaultPrevented,
      gestureStartPrevented: gStart.defaultPrevented,
      gestureChangePrevented: gChange.defaultPrevented,
      gestureEndPrevented: gEnd.defaultPrevented,
      firstPlainPrevented,
      secondPlainPrevented,
      distantPlainPrevented,
      firstBtnPrevented,
      secondBtnPrevented,
      btnClicks,
      secondTextareaPrevented,
    };
  });
  expect(todoEvents).toEqual({
    singlePrevented: false,
    multiPrevented: true,
    gestureStartPrevented: true,
    gestureChangePrevented: true,
    gestureEndPrevented: true,
    firstPlainPrevented: false,
    secondPlainPrevented: true,
    distantPlainPrevented: false,
    firstBtnPrevented: false,
    secondBtnPrevented: true,
    btnClicks: 1,
    secondTextareaPrevented: false,
  });
  // Real Playwright touch tap() x2 on a button: prevents double-tap zoom while delivering exactly 2 clicks.
  const realTapResult = await page.evaluate(() => {
    const btn = document.createElement("button");
    btn.id = "zoom-lock-rapid-tap-probe";
    btn.type = "button";
    btn.textContent = "連打確認";
    btn.style.cssText = "position:fixed;top:120px;left:24px;z-index:9999;min-width:80px;min-height:48px;";
    const log = { clicks: 0, preventedEnds: [] as boolean[] };
    btn.addEventListener("click", () => {
      log.clicks++;
    });
    const onWindowTouchEnd = (e: TouchEvent) => {
      if (e.target === btn) log.preventedEnds.push(e.defaultPrevented);
    };
    window.addEventListener("touchend", onWindowTouchEnd);
    document.body.appendChild(btn);
    (window as unknown as { __zoomProbeCleanup?: () => void; __zoomProbeLog?: typeof log }).__zoomProbeLog = log;
    (window as unknown as { __zoomProbeCleanup?: () => void }).__zoomProbeCleanup = () => {
      window.removeEventListener("touchend", onWindowTouchEnd);
      btn.remove();
    };
    (window as unknown as { takaZoomLock: { resetTapState: () => void } }).takaZoomLock.resetTapState();
    return true;
  });
  expect(realTapResult).toBe(true);
  const probe = page.locator("#zoom-lock-rapid-tap-probe");
  await probe.tap();
  await probe.tap();
  const tapLog = await page.evaluate(() => {
    const w = window as unknown as {
      __zoomProbeLog: { clicks: number; preventedEnds: boolean[] };
      __zoomProbeCleanup: () => void;
    };
    const result = { ...w.__zoomProbeLog };
    w.__zoomProbeCleanup();
    return result;
  });
  expect(tapLog).toEqual({ clicks: 2, preventedEnds: [false, true] });
  await capture(page, "zoom-lock-todo-390");

  // 3. Task search input and AI instructions textarea stay >= 16px even at tiny text size (no iOS auto-zoom on focus).
  await page.goto("/app#tasks");
  const searchInput = page.locator(".task-filter-bar__query input");
  await expect(searchInput).toBeVisible();
  const searchFontSize = await searchInput.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(searchFontSize).toBeGreaterThanOrEqual(16);
  await capture(page, "zoom-lock-tasks-390");

  await page.goto("/app#instructions");
  const firstHookRow = page.locator("#board-instructions button[data-hook]").first();
  await expect(firstHookRow).toBeVisible();
  await firstHookRow.click();
  const ruleTextarea = page.locator("#board-instructions textarea");
  await expect(ruleTextarea).toBeVisible();
  const ruleFontSize = await ruleTextarea.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(ruleFontSize).toBeGreaterThanOrEqual(16);
  await capture(page, "zoom-lock-instructions-390");

  // 4. Calendar stage keeps 2-finger Month -> Week pinch zoom while still blocking Safari page gesture*.
  await page.goto("/app#schedules");
  await page.locator('.sched-view-toggle button[data-sched-view="calendar"]').click();
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "month");

  const calGesturesPrevented = await page.evaluate(() => {
    const stage = document.querySelector("[data-calendar-stage]")!;
    const gStart = new Event("gesturestart", { bubbles: true, cancelable: true });
    const gEnd = new Event("gestureend", { bubbles: true, cancelable: true });
    stage.dispatchEvent(gStart);
    stage.dispatchEvent(gEnd);

    const rect = stage.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + 80;
    const mkTouch = (id: number, x: number, y: number) => {
      try {
        return new Touch({ identifier: id, target: stage, clientX: x, clientY: y, pageX: x, pageY: y });
      } catch {
        return { identifier: id, target: stage, clientX: x, clientY: y, pageX: x, pageY: y } as unknown as Touch;
      }
    };
    const fire = (type: string, touches: Touch[]) => {
      let ev: Event;
      try {
        ev = new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches,
          targetTouches: touches,
          changedTouches: touches,
        });
      } catch {
        ev = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(ev, {
          touches: { value: touches },
          targetTouches: { value: touches },
          changedTouches: { value: touches },
        });
      }
      stage.dispatchEvent(ev);
    };
    fire("touchstart", [mkTouch(1, cx - 40, cy), mkTouch(2, cx + 40, cy)]);
    fire("touchmove", [mkTouch(1, cx - 64, cy), mkTouch(2, cx + 64, cy)]);
    fire("touchend", []);
    return { start: gStart.defaultPrevented, end: gEnd.defaultPrevented };
  });
  expect(calGesturesPrevented).toEqual({ start: true, end: true });
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "week");
  await capture(page, "zoom-lock-calendar-week-390");

  // 5. Image editor stage keeps touch, gesture, double-tap, and built-in 2x zoom button unblocked.
  await page.goto("/app#create");
  const cameraInput = page.locator("#create-editor form input[data-camera-capture]");
  await expect(cameraInput).toBeAttached();
  const samplePng = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = 320;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#eef4fc";
    ctx.fillRect(0, 0, 480, 320);
    ctx.fillStyle = "#1d4ed8";
    ctx.fillRect(28, 28, 424, 72);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText("SAMPLE IMAGE", 48, 72);
    return c.toDataURL("image/png").split(",")[1];
  });
  await cameraInput.setInputFiles({
    name: "sample.png",
    mimeType: "image/png",
    buffer: Buffer.from(samplePng, "base64"),
  });
  const editor = page.locator("dialog.image-editor[open]");
  await expect(editor).toBeVisible();

  const editorEvents = await page.evaluate(() => {
    const stage = document.querySelector(".image-editor .image-stage")!;
    const mkTouch = (id: number, x: number, y: number) => {
      try {
        return new Touch({ identifier: id, target: stage, clientX: x, clientY: y, pageX: x, pageY: y });
      } catch {
        return { identifier: id, target: stage, clientX: x, clientY: y, pageX: x, pageY: y } as unknown as Touch;
      }
    };
    const mkTouchEvent = (type: string, touches: Touch[], changedTouches: Touch[] = touches) => {
      try {
        return new TouchEvent(type, { bubbles: true, cancelable: true, touches, targetTouches: touches, changedTouches });
      } catch {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(ev, {
          touches: { value: touches },
          targetTouches: { value: touches },
          changedTouches: { value: changedTouches },
        });
        return ev;
      }
    };
    const multi = mkTouchEvent("touchmove", [mkTouch(1, 100, 200), mkTouch(2, 200, 200)]);
    stage.dispatchEvent(multi);
    const gesture = new Event("gesturestart", { bubbles: true, cancelable: true });
    stage.dispatchEvent(gesture);
    const gestureEnd = new Event("gestureend", { bubbles: true, cancelable: true });
    stage.dispatchEvent(gestureEnd);

    (window as unknown as { takaZoomLock: { resetTapState: () => void } }).takaZoomLock.resetTapState();
    const tap = () => {
      const t = mkTouch(1, 150, 220);
      stage.dispatchEvent(mkTouchEvent("touchstart", [t], [t]));
      const end = mkTouchEvent("touchend", [], [t]);
      stage.dispatchEvent(end);
      return end.defaultPrevented;
    };
    tap();
    const secondStageTapPrevented = tap();

    return {
      multiPrevented: multi.defaultPrevented,
      gesturePrevented: gesture.defaultPrevented,
      gestureEndPrevented: gestureEnd.defaultPrevented,
      secondStageTapPrevented,
    };
  });
  expect(editorEvents).toEqual({
    multiPrevented: false,
    gesturePrevented: false,
    gestureEndPrevented: false,
    secondStageTapPrevented: false,
  });

  // Image editor's built-in 2x zoom button still toggles cleanly.
  const zoomBtn = editor.getByRole("button", { name: "2倍に拡大" });
  await zoomBtn.click();
  await expect(editor.getByRole("button", { name: "全体を表示" })).toBeVisible();
  await capture(page, "zoom-lock-image-editor-390");
});
