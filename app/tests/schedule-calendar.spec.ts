import { expect, test } from "@playwright/test";
import { readable, seedDisplay } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.243" },
});

async function dispatchPinch(
  page: import("@playwright/test").Page,
  startDist: number,
  endDist: number,
  yRatio = 0.72,
) {
  await page.evaluate(
    ({ d0, d1, ratio }) => {
      const stage = document.querySelector("[data-calendar-stage]");
      if (!stage) throw new Error("missing calendar stage");
      const rect = stage.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height * ratio;
      const hit = document.elementFromPoint(cx, cy);
      if (!hit || !hit.closest("[data-calendar-stage]")) {
        throw new Error(`pinch point (${cx.toFixed(1)}, ${cy.toFixed(1)}) is outside [data-calendar-stage]`);
      }
      const mkTouch = (id: number, x: number, y: number) => {
        try {
          return new Touch({ identifier: id, target: hit, clientX: x, clientY: y, pageX: x, pageY: y });
        } catch {
          return { identifier: id, target: hit, clientX: x, clientY: y, pageX: x, pageY: y } as unknown as Touch;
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
        hit.dispatchEvent(ev);
      };
      const tStart = [mkTouch(1, cx - d0 / 2, cy), mkTouch(2, cx + d0 / 2, cy)];
      const tMove = [mkTouch(1, cx - d1 / 2, cy), mkTouch(2, cx + d1 / 2, cy)];
      fire("touchstart", tStart);
      fire("touchmove", tMove);
      fire("touchend", []);
    },
    { d0: startDist, d1: endDist, ratio: yRatio },
  );
}

test("定期タブでリスト／カレンダー切替と 2 本指ピンチ拡大縮小（月⇄週⇄日タイムライン）・統一カードサイズ・毎時まとめ・選択日からの予定追加・PC 2 カラム表示が動作する", async ({
  page,
}) => {
  const { agent, origin } = await setup(page, "schedule-calendar");
  const brief = { goal: "運用確認", work: "定期点検を実施する", done: "結果を記録する" };
  const project = async (name: string) => {
    const res = await page.request.post("/api/tasks/projects", {
      headers: { origin }, data: { name, color: "#2758ca" },
    });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json()).id;
  };
  const postSchedule = async (body: Record<string, unknown>) => {
    const res = await page.request.post(origin + "/api/tasks/schedules", {
      headers: { origin },
      data: body,
    });
    expect(res.ok(), await res.text()).toBe(true);
  };

  await postSchedule({
    title: "毎朝ブリーフィング準備",
    project_id: await project("店舗運営"),
    agentId: agent.id,
    brief,
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
  });
  await postSchedule({
    title: "夕方の進捗まとめ",
    assignee: "owner",
    brief,
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 17, minute: 30 },
  });
  await postSchedule({
    title: "毎時システム監視",
    project_id: await project("システム管理"),
    agentId: agent.id,
    brief,
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 0 },
  });

  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#schedules");

  // Default view is "リスト" (preserving existing behavior), with compact top-right icon toggle inside .title.
  const titleBar = page.locator("#page-schedules > .title");
  const toggle = titleBar.locator(".sched-view-toggle");
  const listBtn = toggle.locator('button[data-sched-view="list"]');
  const calBtn = toggle.locator('button[data-sched-view="calendar"]');
  await expect(toggle).toBeVisible();
  await expect(listBtn).toHaveAttribute("aria-pressed", "true");
  await expect(listBtn.locator("svg")).toBeVisible();
  await expect(calBtn.locator("svg")).toBeVisible();
  const titleHeadingBox = await titleBar.locator("h1").boundingBox();
  const toggleBox = await toggle.boundingBox();
  expect(titleHeadingBox && toggleBox).toBeTruthy();
  expect(toggleBox!.width).toBeLessThanOrEqual(96);
  expect(toggleBox!.x).toBeGreaterThanOrEqual(titleHeadingBox!.x + titleHeadingBox!.width - 1);
  await expect(page.locator("#plans")).toBeVisible();
  await expect(page.locator("#schedule-calendar")).toBeHidden();
  await capture(page, "schedule-list-toggle-390");

  const tomorrowJst = new Date(Date.now() + (9 + 24) * 3600000).toISOString().slice(0, 10);
  const selectDay = async (ymd: string) => {
    const cell = page.locator(`.sched-cal-cell[data-date="${ymd}"]`);
    if ((await cell.count()) === 0) {
      await page.locator('[data-cal-shift="1"]').click();
    }
    await expect(cell).toBeVisible();
    await cell.click();
  };
  const stageBox = async () => {
    const box = await page.locator("[data-calendar-stage]").boundingBox();
    expect(box).toBeTruthy();
    return box!;
  };

  // Switch to "カレンダー" -> Month grid loads, and choice persists across reload.
  await calBtn.click();
  await expect(calBtn).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#schedule-calendar")).toBeVisible();
  await expect(page.locator("#plans")).toBeHidden();
  await expect(page.locator(".sched-cal-grid .sched-cal-cell")).not.toHaveCount(0);

  // A saved calendar view may load before the board's project list.
  const board = Promise.withResolvers<void>();
  await page.route("**/api/tasks/board", async route => {
    await board.promise;
    await route.continue();
  }, { times: 1 });
  const monthEvent = page.locator(".sched-cal-event", { hasText: "毎朝ブリーフィング準備" });
  const projectLabel = monthEvent.locator(".project-label");
  const hourly = page.locator(".sched-cal-hourly-pill", { hasText: "毎時システム監視" });
  try {
    await page.reload();
    await expect(page.locator("#schedule-calendar")).toBeVisible();
    await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "month");
    await selectDay(tomorrowJst);
    await expect(monthEvent).toBeVisible();
    await expect(projectLabel).toHaveCount(0);
  } finally {
    board.resolve();
  }
  await expect(projectLabel).toHaveText("店舗運営");
  await expect(monthEvent).toContainText("Codex");
  await expect(monthEvent).toHaveCSS("border-left-width", "0px");
  await expect(monthEvent).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const untagged = page.locator(".sched-cal-event", { hasText: "夕方の進捗まとめ" });
  await expect(untagged).toBeVisible();
  await expect(untagged.locator(".project-label")).toHaveCount(0);
  await expect(hourly.locator(".project-label")).toHaveText("システム管理");
  expect(await hourly.locator(".project-label").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await hourly.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const monthCellBox = await page.locator(".sched-cal-grid .sched-cal-cell").first().boundingBox();
  expect(monthCellBox).toBeTruthy();
  expect(monthCellBox!.height).toBeCloseTo(54, 0);
  const mobileMonthStage = await stageBox();
  expect(mobileMonthStage.height).toBeCloseTo(404, 0);
  const lastMonthCellBox = await page.locator(".sched-cal-grid .sched-cal-cell").last().boundingBox();
  expect(lastMonthCellBox).toBeTruthy();
  expect(lastMonthCellBox!.y + lastMonthCellBox!.height).toBeLessThanOrEqual(mobileMonthStage.y + mobileMonthStage.height + 1);
  await page.locator(".sched-cal-stage").scrollIntoViewIfNeeded();
  await capture(page, "schedule-calendar-month-390");

  // Two-finger pinch-out from the lower half of the card smoothly transitions Month -> Week with identical stage dimensions.
  await dispatchPinch(page, 80, 120, 0.72);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "week");
  await expect(page.locator("#schedule-calendar")).not.toHaveAttribute("data-zoom-transition", /.+/);
  const mobileWeekStage = await stageBox();
  expect(Math.abs(mobileWeekStage.width - mobileMonthStage.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(mobileWeekStage.height - mobileMonthStage.height)).toBeLessThanOrEqual(1);
  const weekCells = page.locator(".sched-cal-week-strip .sched-cal-week-day");
  await expect(weekCells).toHaveCount(7);
  const weekCellBox = await weekCells.first().boundingBox();
  expect(weekCellBox).toBeTruthy();
  expect(Math.abs(weekCellBox!.height - monthCellBox!.height)).toBeLessThanOrEqual(1);
  const weekRows = page.locator(".sched-cal-week-overview .sched-cal-week-row");
  await expect(weekRows).toHaveCount(7);
  await expect(page.locator(`.sched-cal-week-row[data-week-row-date="${tomorrowJst}"]`)).toHaveAttribute("aria-current", "date");
  // Clicking another row in the week overview selects that day, then click back to tomorrow.
  const otherWeekRow = page.locator(`.sched-cal-week-row:not([data-week-row-date="${tomorrowJst}"])`).first();
  const otherDate = await otherWeekRow.getAttribute("data-week-row-date");
  expect(otherDate).toBeTruthy();
  // A week can span two months. The old data can already show the selected
  // date and events while the pending month response will replace the stage.
  const readyWeek = page.locator('#schedule-calendar[data-zoom="week"]:not([aria-busy="true"])');
  await otherWeekRow.click();
  await expect(readyWeek.locator(`.sched-cal-week-row[data-week-row-date="${otherDate}"]`)).toHaveAttribute("aria-current", "date");
  await page.locator(`.sched-cal-week-row[data-week-row-date="${tomorrowJst}"]`).click();
  await expect(readyWeek.locator(`.sched-cal-week-row[data-week-row-date="${tomorrowJst}"]`)).toHaveAttribute("aria-current", "date");
  await expect(page.locator(".sched-cal-event", { hasText: "毎朝ブリーフィング準備" })).toHaveCSS("border-left-width", "0px");
  await expect(projectLabel).toHaveText("店舗運営");
  await capture(page, "schedule-calendar-week-390");

  // Two-finger pinch-out from the SAME lower-half region transitions Week -> Day Timeline with identical stage dimensions.
  await readyWeek.locator(".sched-cal-stage").scrollIntoViewIfNeeded();
  await dispatchPinch(page, 80, 120, 0.72);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "day");
  await expect(page.locator("#schedule-calendar")).not.toHaveAttribute("data-zoom-transition", /.+/);
  const mobileDayStage = await stageBox();
  expect(Math.abs(mobileDayStage.width - mobileMonthStage.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(mobileDayStage.height - mobileMonthStage.height)).toBeLessThanOrEqual(1);
  await expect(page.locator(".sched-cal-timeline")).toBeVisible();
  await expect(page.locator(".sched-cal-day-summary")).toBeHidden();
  const addDayBtnBox = await page.locator(".sched-cal-add-day").boundingBox();
  expect(addDayBtnBox).toBeTruthy();
  expect(addDayBtnBox!.y + addDayBtnBox!.height).toBeLessThanOrEqual(mobileDayStage.y + mobileDayStage.height + 1);
  const dayCells = page.locator(".sched-cal-day-strip .sched-cal-week-day");
  await expect(dayCells).toHaveCount(7);
  const dayCellBox = await dayCells.first().boundingBox();
  expect(dayCellBox).toBeTruthy();
  expect(Math.abs(dayCellBox!.height - monthCellBox!.height)).toBeLessThanOrEqual(1);
  await expect(page.locator(".sched-cal-timeline .sched-cal-event").first()).toHaveCSS("border-left-width", "0px");
  await expect(projectLabel).toHaveText("店舗運営");
  await expect(hourly.locator(".project-label")).toHaveText("システム管理");

  // Toggle "毎時をまとめる" off -> expands hourly rows in timeline, then re-collapse.
  const hourlyToggle = page.locator(".sched-cal-hourly-toggle input");
  await hourlyToggle.uncheck();
  await expect(page.locator(".sched-cal-hourly-pill")).toHaveCount(0);
  const expanded = page.locator(".sched-cal-event", { hasText: "毎時システム監視" });
  await expect(expanded.first()).toBeVisible();
  await expect(expanded.locator(".project-label")).toHaveText(Array(24).fill("システム管理"));
  // Stage height stays locked even when 24 hourly rows expand inside the scrollable timeline.
  const expandedDayStage = await stageBox();
  expect(Math.abs(expandedDayStage.height - mobileMonthStage.height)).toBeLessThanOrEqual(1);
  await hourlyToggle.check();
  await expect(page.locator(".sched-cal-hourly-pill")).toHaveCount(1);

  // Pinch back out smoothly from the same lower-half region: Day -> Week -> Month.
  await page.locator(".sched-cal-stage").scrollIntoViewIfNeeded();
  await dispatchPinch(page, 120, 80, 0.72);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "week");
  await dispatchPinch(page, 120, 80, 0.72);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "month");
  await page.locator('button[data-cal-zoom="day"]').click();

  // Tap "+ この日に予定を追加" -> opens editPlan pre-seeded with weekly rule.
  await page.locator(".sched-cal-add-day").click();
  const planDialog = page.locator("dialog.work-dialog[open]");
  await expect(planDialog).toBeVisible();
  await expect(planDialog.locator('select[name="frequency"]')).toHaveValue("weekly");
  await planDialog.locator("header button").click();
  await expect(planDialog).toHaveCount(0);

  // Narrow 320px mobile check: no horizontal overflow and unified card height across Month/Week/Day.
  await page.setViewportSize({ width: 320, height: 680 });
  const narrowHeights: number[] = [];
  for (const mode of ["month", "week", "day"] as const) {
    await page.locator(`button[data-cal-zoom="${mode}"]`).click();
    await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", mode);
    await expect(page.locator("#schedule-calendar")).not.toHaveAttribute("data-zoom-transition", /.+/);
    const box = await stageBox();
    narrowHeights.push(box.height);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `320px ${mode} should not overflow horizontally`).toBeLessThanOrEqual(1);
  }
  expect(Math.abs(narrowHeights[0] - narrowHeights[1])).toBeLessThanOrEqual(1);
  expect(Math.abs(narrowHeights[0] - narrowHeights[2])).toBeLessThanOrEqual(1);

  // Dark mode mobile Day Timeline screenshot at 390px.
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "dark" });
  await page.goto("/app?dark#schedules");
  await expect(page.locator("#schedule-calendar")).toBeVisible();
  await selectDay(tomorrowJst);
  await page.locator('button[data-cal-zoom="day"]').click();
  await expect(page.locator("#schedule-calendar")).not.toHaveAttribute("data-zoom-transition", /.+/);
  await expect(page.locator(".sched-cal-timeline")).toBeVisible();
  await expect(page.locator(`.sched-cal-day-strip .sched-cal-week-day[data-date="${tomorrowJst}"]`)).toHaveAttribute("aria-pressed", "true");
  await readable(projectLabel);
  await capture(page, "schedule-calendar-day-dark-390");

  // Desktop 1280px 2-column Month/Week/Day view with unified card dimensions & Ctrl+Wheel pinch zoom.
  await seedDisplay(page, { theme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app#schedules");
  await expect(page.locator("#schedule-calendar")).toBeVisible();
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "month");
  await selectDay(tomorrowJst);
  await expect(page.locator(".sched-cal-agenda")).toBeVisible();
  await expect(page.locator(".sched-cal-event").first()).toHaveCSS("border-left-width", "0px");
  await expect(projectLabel).toHaveText("店舗運営");
  const pcMonthStage = await stageBox();
  expect(pcMonthStage.height).toBeCloseTo(404, 0);
  await capture(page, "schedule-calendar-pc-1280");

  // Ctrl+Wheel zooms smoothly on desktop across all 3 levels (Month -> Week -> Day -> Week -> Month) with identical card width & height.
  const wheelZoom = async (deltaY: number) => {
    await page.evaluate((dy) => {
      const stage = document.querySelector("[data-calendar-stage]")!;
      stage.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: dy, bubbles: true, cancelable: true }));
    }, deltaY);
  };
  await wheelZoom(-80);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "week");
  await expect(page.locator("#schedule-calendar")).not.toHaveAttribute("data-zoom-transition", /.+/);
  const pcWeekStage = await stageBox();
  expect(Math.abs(pcWeekStage.width - pcMonthStage.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(pcWeekStage.height - pcMonthStage.height)).toBeLessThanOrEqual(1);
  await capture(page, "schedule-calendar-pc-week-1280");

  await page.waitForTimeout(280);
  await wheelZoom(-80);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "day");
  await expect(page.locator("#schedule-calendar")).not.toHaveAttribute("data-zoom-transition", /.+/);
  const pcDayStage = await stageBox();
  expect(Math.abs(pcDayStage.width - pcMonthStage.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(pcDayStage.height - pcMonthStage.height)).toBeLessThanOrEqual(1);
  await expect(page.locator(".sched-cal-day-summary")).toBeVisible();
  await expect(page.locator(".sched-cal-day-stats")).toContainText("2件");
  await capture(page, "schedule-calendar-pc-day-1280");

  await page.waitForTimeout(280);
  await wheelZoom(80);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "week");
  await page.waitForTimeout(280);
  await wheelZoom(80);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "month");
});
