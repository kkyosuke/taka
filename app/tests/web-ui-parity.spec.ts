import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { readable, seedDisplay } from "./contrast";
import { setup } from "./workflow";

test.use({ reducedMotion: "reduce", hasTouch: true });

const evidenceDir = process.env.TAKA_EVIDENCE_DIR || "../docs/pr-evidence/web-ui-schedules-todo-docs";
const captureEvidence = process.env.CAPTURE_PR_EVIDENCE === "1" || Boolean(process.env.TAKA_EVIDENCE_DIR);

async function saveEvidence(page: Page, name: string) {
  if (!captureEvidence) return;
  mkdirSync(evidenceDir, { recursive: true });
  await page.screenshot({ path: `${evidenceDir}/${name}` });
}

async function installClsObserver(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __cls: number }).__cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
        if (!shift.hadRecentInput) {
          (window as unknown as { __cls: number }).__cls += shift.value ?? 0;
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

async function expectZeroCls(page: Page) {
  const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls ?? 0);
  expect(cls).toBeLessThan(0.001);
}

test("PC 夜間時のカレンダー・ドロップダウン配色分離、取得エラー再試行、共有状態表示、モバイル44pxタップ領域とCLSゼロ", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { origin, agent } = await setup(page, "web-ui-cal");

  const schedRes = await page.request.post("/api/tasks/schedules", {
    headers: { origin },
    data: {
      title: "夜間チェック定期フロー",
      agentId: agent.id,
      time_zone: "Asia/Tokyo",
      brief: { goal: "定時確認", work: "点検と翌朝確認", done: "記録完了" },
      rule: { frequency: "daily", hour: 23, minute: 50 },
      workflow: {
        overlap: "parallel",
        depends_on: [],
        steps: ["夜間点検", "翌朝報告"],
        step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
      },
    },
  });
  expect(schedRes.ok(), await schedRes.text()).toBe(true);
  const createdSchedule = (await schedRes.json()) as { id: string };

  const todayJst = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  let failCalendar = true;
  await page.route("**/api/tasks/schedules/calendar*", async (route) => {
    if (failCalendar) {
      failCalendar = false;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "一時障害" }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        today: todayJst,
        days: {
          [todayJst]: [
            {
              kind: "task",
              scheduleId: createdSchedule.id,
              taskId: null,
              title: "夜間チェック定期フロー",
              time: "23:50",
              status: "in_progress",
              frequency: "daily",
              agentName: "CodexWorker",
              sharedProject: false,
              canEdit: true,
            },
            {
              kind: "task",
              scheduleId: "shared-sched-1",
              taskId: null,
              title: "共有チーム定例準備",
              time: "10:00",
              status: "in_progress",
              frequency: "daily",
              agentName: "SharedAgent",
              sharedProject: true,
              canEdit: false,
            },
          ],
        },
      }),
    });
  });

  // Enable dark/night theme so #mobile-sky has data-light="night" even on desktop 1280px!
  await seedDisplay(page, { theme: "dark" });
  await page.goto("/app#schedules");
  await installClsObserver(page);

  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");

  // Switch to Calendar view -> first request fails -> explicit role="alert" error + retry button
  await page.locator('button[data-sched-view="calendar"]').click();
  const errorAlert = page.locator("#schedule-calendar .sched-cal-error[role='alert']");
  await expect(errorAlert).toBeVisible();
  const retryBtn = errorAlert.getByRole("button", { name: "再読み込み" });
  await expect(retryBtn).toBeVisible();
  await saveEvidence(page, "calendar-error-retry-1280.png");

  // Click Retry -> recovers and shows workflow summary + real shared status ("共有・進行中")
  await retryBtn.click();
  const calEvents = page.locator("#schedule-calendar .sched-cal-event");
  await expect(calEvents).toHaveCount(2);
  await expect(calEvents.filter({ hasText: "夜間チェック定期フロー" })).toContainText("全2工程・開始指定あり");
  await expect(calEvents.filter({ hasText: "共有チーム定例準備" }).locator(".sched-cal-event__badge")).toHaveText("共有・進行中");

  // Verify desktop night-mode isolation: week view cells & view toggle stay light (NOT dark navy #1d3257 / #142542)
  await page.locator('button[data-cal-zoom="week"]').click();
  const desktopBg = await page.evaluate(() => {
    const weekDay = document.querySelector<HTMLElement>('.sched-cal-week-day:not([aria-pressed="true"])');
    const toggle = document.querySelector<HTMLElement>(".sched-view-toggle");
    const zoomPills = document.querySelector<HTMLElement>(".sched-cal-zoom-pills");
    return {
      weekDayBg: weekDay ? getComputedStyle(weekDay).backgroundColor : "",
      toggleBg: toggle ? getComputedStyle(toggle).backgroundColor : "",
      zoomPillsBg: zoomPills ? getComputedStyle(zoomPills).backgroundColor : "",
    };
  });
  expect(desktopBg.weekDayBg).not.toBe("rgb(29, 50, 87)");
  expect(desktopBg.toggleBg).not.toBe("rgb(20, 37, 66)");
  expect(desktopBg.zoomPillsBg).not.toBe("rgb(19, 34, 60)");
  await readable(page.locator('#schedule-calendar .sched-cal-week-day:not([aria-pressed="true"]) .sched-cal-week-day__num').first());
  await readable(page.locator("#schedule-calendar .sched-cal-event__title").first());
  await saveEvidence(page, "calendar-desktop-night-contrast-1280.png");

  // Verify keyboard focus preservation across calendar date click re-render (pick a non-today cell so today stays unselected on Mondays)
  const firstDay = page.locator('#schedule-calendar .sched-cal-week-day:not([data-today="true"])').first();
  const targetDate = await firstDay.getAttribute("data-date");
  await firstDay.focus();
  await firstDay.click();
  const activeDate = await page.evaluate(() => document.activeElement?.getAttribute("data-date"));
  expect(activeDate).toBe(targetDate);

  await expectZeroCls(page);

  // Switch to Mobile 390px night mode -> dark styling applies AND touch targets >= 44px
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileMetrics = await page.evaluate(() => {
    const toggle = document.querySelector<HTMLElement>(".sched-view-toggle");
    const weekDay = document.querySelector<HTMLElement>(
      '.sched-cal-week-day:not([aria-pressed="true"]):not([data-today="true"])',
    );
    const todayCell = document.querySelector<HTMLElement>('.sched-cal-week-day[data-today="true"]');
    const prev = document.querySelector<HTMLElement>('[data-cal-shift="-1"]');
    const monthPill = document.querySelector<HTMLElement>('[data-cal-zoom="month"]');
    const addDay = document.querySelector<HTMLElement>(".sched-cal-add-day");
    return {
      toggleBg: toggle ? getComputedStyle(toggle).backgroundColor : "",
      weekDayBg: weekDay ? getComputedStyle(weekDay).backgroundColor : "",
      todayBorder: todayCell ? getComputedStyle(todayCell).borderTopColor : "",
      prevRect: prev?.getBoundingClientRect().toJSON(),
      monthRect: monthPill?.getBoundingClientRect().toJSON(),
      addDayRect: addDay?.getBoundingClientRect().toJSON(),
    };
  });
  expect(mobileMetrics.toggleBg).toBe("rgb(20, 37, 66)");
  expect(mobileMetrics.weekDayBg).toBe("rgb(29, 50, 87)");
  expect(mobileMetrics.todayBorder).toBe("rgb(59, 130, 246)");
  await readable(
    page
      .locator('#schedule-calendar .sched-cal-week-day:not([aria-pressed="true"]):not([data-today="true"]) .sched-cal-week-day__num')
      .first(),
  );
  await readable(page.locator('#schedule-calendar .sched-cal-week-day[data-today="true"] .sched-cal-week-day__num'));
  expect((mobileMetrics.prevRect as { height: number; width: number }).height).toBeGreaterThanOrEqual(44);
  expect((mobileMetrics.prevRect as { height: number; width: number }).width).toBeGreaterThanOrEqual(44);
  expect((mobileMetrics.monthRect as { height: number; width: number }).height).toBeGreaterThanOrEqual(44);
  expect((mobileMetrics.addDayRect as { height: number }).height).toBeGreaterThanOrEqual(44);
  await saveEvidence(page, "calendar-mobile-night-390.png");
});

test("開始時刻境界の自動再描画・詳細画面の整合性・タイムラインの中止伝播と日付跨ぎ表示", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { origin, api, agent } = await setup(page, "web-ui-boundary");

  const delayedTask = await api("", { title: "境界テスト工程" }, 201);
  // Schedule parent & workflow for timeline testing
  const schedRes = await page.request.post("/api/tasks/schedules", {
    headers: { origin },
    data: {
      title: "跨ぎタイムライン確認",
      agentId: agent.id,
      time_zone: "Asia/Tokyo",
      brief: { goal: "検証", work: "工程確認", done: "確認完了" },
      rule: { frequency: "daily", hour: 19, minute: 0 },
      workflow: {
        overlap: "parallel",
        depends_on: [],
        steps: ["前日工程", "本日遅延工程"],
        step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
      },
    },
  });
  expect(schedRes.ok(), await schedRes.text()).toBe(true);
  const sched = (await schedRes.json()) as { id: string };

  const boundaryIso = new Date(Date.now() + 1800).toISOString();
  const todayJst = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const yesterdayJst = new Date(Date.now() + 9 * 3600000 - 24 * 3600000).toISOString().slice(0, 10);
  const tomorrowJst = new Date(Date.now() + 9 * 3600000 + 24 * 3600000).toISOString().slice(0, 10);

  await page.route("**/api/tasks/board", async (route) => {
    const headers = { ...route.request().headers() };
    delete headers["if-none-match"];
    const resp = await route.fetch({ headers });
    const json = await resp.json();
    const target = json.tasks?.find((t: { id: string }) => t.id === delayedTask.id);
    if (target) {
      target.stepStartAt = boundaryIso;
      target.flowStep = 1;
    }
    // Inject synthetic cross-day active run + cancelled-step run for Today's Timeline
    const baseTime = new Date().toISOString();
    json.tasks.push(
      {
        id: "tl-cross-parent",
        number: 901,
        title: "前日開始の跨ぎワークフロー",
        description: "",
        status: "in_progress",
        priority: "normal",
        version: 2,
        assignmentVersion: 0,
        agentId: agent.id,
        assignedAgentId: agent.id,
        agentName: "CodexWorker",
        assignedAgentName: "CodexWorker",
        assignedToOwner: false,
        assignedToMe: false,
        scheduleId: sched.id,
        scheduledAt: `${yesterdayJst}T19:00:00+09:00`,
        stepStartAt: null,
        parentId: null,
        flowStep: null,
        dependencyIds: [],
        blockedBy: [],
        childIds: ["tl-cross-c0", "tl-cross-c1"],
        createdAt: baseTime,
        updatedAt: baseTime,
        runWorkflow: {
          overlap: "parallel",
          depends_on: [],
          steps: ["前日抽出", "翌朝配信"],
          step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
        },
      },
      {
        id: "tl-cross-c0",
        number: 902,
        title: "前日抽出",
        description: "",
        status: "completed",
        priority: "normal",
        version: 2,
        assignmentVersion: 0,
        agentId: agent.id,
        assignedAgentId: agent.id,
        agentName: "CodexWorker",
        assignedToOwner: false,
        assignedToMe: false,
        scheduleId: null,
        scheduledAt: null,
        stepStartAt: null,
        parentId: "tl-cross-parent",
        flowStep: 0,
        dependencyIds: [],
        blockedBy: [],
        childIds: [],
        createdAt: baseTime,
        updatedAt: baseTime,
      },
      {
        id: "tl-cross-c1",
        number: 903,
        title: "翌朝配信",
        description: "",
        status: "pending",
        priority: "normal",
        version: 0,
        assignmentVersion: 0,
        agentId: null,
        assignedAgentId: agent.id,
        assignedAgentName: "CodexWorker",
        assignedToOwner: false,
        assignedToMe: false,
        scheduleId: null,
        scheduledAt: null,
        stepStartAt: `${todayJst}T23:55:00+09:00`,
        parentId: "tl-cross-parent",
        flowStep: 1,
        dependencyIds: [],
        blockedBy: [],
        childIds: [],
        createdAt: baseTime,
        updatedAt: baseTime,
      },
      {
        id: "tl-cancel-parent",
        number: 904,
        title: "途中中止の定期ワークフロー",
        description: "",
        status: "in_progress",
        priority: "normal",
        version: 1,
        assignmentVersion: 0,
        agentId: agent.id,
        assignedAgentId: agent.id,
        agentName: "CodexWorker",
        assignedToOwner: false,
        assignedToMe: false,
        scheduleId: sched.id,
        scheduledAt: `${todayJst}T08:00:00+09:00`,
        stepStartAt: null,
        parentId: null,
        flowStep: null,
        dependencyIds: [],
        blockedBy: [],
        childIds: ["tl-cancel-c0"],
        createdAt: baseTime,
        updatedAt: baseTime,
        runWorkflow: {
          overlap: "parallel",
          depends_on: [],
          steps: ["第1工程", "第2工程"],
          step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
        },
      },
      {
        id: "tl-cancel-c0",
        number: 905,
        title: "第1工程",
        description: "",
        status: "cancelled",
        priority: "normal",
        version: 1,
        assignmentVersion: 0,
        agentId: agent.id,
        assignedAgentId: agent.id,
        agentName: "CodexWorker",
        assignedToOwner: false,
        assignedToMe: false,
        scheduleId: null,
        scheduledAt: null,
        stepStartAt: null,
        parentId: "tl-cancel-parent",
        flowStep: 0,
        dependencyIds: [],
        blockedBy: [],
        childIds: [],
        createdAt: baseTime,
        updatedAt: baseTime,
        cancelledAt: baseTime,
      },
    );
    // Keep tomorrowJst referenced cleanly
    void tomorrowJst;
    await route.fulfill({ response: resp, json });
  });

  await page.route(`**/api/tasks/${delayedTask.id}`, async (route) => {
    const resp = await route.fetch();
    const json = await resp.json();
    json.stepStartAt = boundaryIso;
    json.flowStep = 1;
    await route.fulfill({ response: resp, json });
  });

  await seedDisplay(page, { theme: "light" });
  await page.goto(`/app#tasks/${delayedTask.id}`);
  await installClsObserver(page);

  // Before boundary: waiting message, JST label on 実行予定, and subtask creation hidden
  await expect(page.locator("#w02")).toContainText("開始時刻になると着手できます");
  await expect(page.locator("#w02")).toContainText("（日本時間）");
  await expect(page.locator('#w02 button[data-command="child"]')).toHaveCount(0);

  // Wait for nextStartBoundaryAt timer to fire WITHOUT manual reload -> detail auto-refreshes!
  await expect(page.locator('#w02 button[data-command="child"]')).toBeVisible({ timeout: 6000 });
  await expectZeroCls(page);

  // Navigate to #schedules -> open Today's Timeline -> verify cross-day run + cancelled downstream propagation
  await page.goto("/app#schedules");
  const timeline = page.locator("#day-timeline");
  await expect(timeline).toBeVisible();
  await timeline.locator("summary").click();
  await expect(timeline).toContainText("前日開始の跨ぎワークフロー");
  await expect(timeline).toContainText("翌朝配信");
  await expect(timeline).toContainText("開始時刻待ち");
  await expect(timeline).toContainText("途中中止の定期ワークフロー");
  await expect(timeline).toContainText("第2工程 · 翌日 09:00〜 · 中止");
  await saveEvidence(page, "timeline-crossday-cancelled-1280.png");
});

test("定期予定エディタのライブ SSOT 検証・削除済み工程AI警告・重複起動防止・高さの異なる工程のドラッグ並べ替え", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { origin, agent } = await setup(page, "web-ui-plan-editor");

  // Create a schedule whose step 1 points to a deleted AI ID (injected via board response)
  const schedRes = await page.request.post("/api/tasks/schedules", {
    headers: { origin },
    data: {
      title: "工程編集検証フロー",
      agentId: agent.id,
      time_zone: "Asia/Tokyo",
      brief: { goal: "手順確認", work: "複数工程の検証", done: "検証完了" },
      rule: { frequency: "daily", hour: 19, minute: 0 },
      workflow: {
        overlap: "parallel",
        depends_on: [],
        steps: ["開始指定あり工程", "即時工程"],
        step_starts: [{ day_offset: 1, hour: 9, minute: 0 }, { day_offset: 1, hour: 10, minute: 0 }],
      },
    },
  });
  expect(schedRes.ok(), await schedRes.text()).toBe(true);
  const sched = (await schedRes.json()) as { id: string };

  await page.route("**/api/tasks/board", async (route) => {
    const headers = { ...route.request().headers() };
    delete headers["if-none-match"];
    const resp = await route.fetch({ headers });
    const json = await resp.json();
    const target = json.schedules?.find((s: { id: string }) => s.id === sched.id);
    if (target?.workflow) {
      target.workflow.step_agent_ids = ["deleted-agent-id", null];
      target.workflow.step_starts = [{ day_offset: 1, hour: 9, minute: 0 }, null];
    }
    await route.fulfill({ response: resp, json });
  });

  await seedDisplay(page, { theme: "light" });
  await page.goto(`/app#schedules/plan/${encodeURIComponent(sched.id)}`);
  await installClsObserver(page);

  await page.locator("[data-edit-plan]").click();
  const dialog = page.locator("dialog.work-dialog[open]");
  await expect(dialog).toBeVisible();

  // Duplicate-open guard: calling editPlan() again must not create a second dialog
  await page.evaluate(() => {
    const fn = (window as unknown as { editPlan?: () => void }).editPlan;
    fn?.();
  });
  await expect(page.locator("dialog.work-dialog[open]")).toHaveCount(1);

  // Deleted stepAgent displays visible warning
  const firstStep = dialog.locator(".plan-steps li").nth(0);
  await expect(firstStep).toHaveAttribute("data-deleted-step-agent", "");
  await expect(firstStep.locator(".step-agent-warning")).toBeVisible();

  // Live SSOT validation: change step 1 to 当日 18:00 (< parent 19:00) -> alert appears immediately BEFORE submit
  await firstStep.locator('[name="stepDay"] + .taka-select [role="combobox"]').click();
  await page.getByRole("option", { name: "当日" }).click();
  await firstStep.locator('[name="stepClock"]').fill("18:00");
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("親の予定時刻以降");
  await saveEvidence(page, "plan-editor-validation-mobile-390.png");

  // Fix to 20:00 -> alert clears immediately
  await firstStep.locator('[name="stepClock"]').fill("20:00");
  await expect(page.locator(".taka-toast[role=alert]")).toBeHidden();

  // Variable-height DnD: step 0 (tall: deleted warning + stepClock) dragged down past step 1 (short: no clock)
  const boxes = await page.evaluate(() => {
    const items = [...document.querySelectorAll<HTMLLIElement>(".plan-steps li")];
    return items.map((li) => {
      const r = li.getBoundingClientRect();
      const h = li.querySelector<HTMLElement>(".step-handle")!.getBoundingClientRect();
      return { top: r.top, height: r.height, hx: h.left + h.width / 2, hy: h.top + h.height / 2 };
    });
  });
  expect(boxes[0].height).toBeGreaterThan(boxes[1].height);

  const dragTargetY = boxes[0].hy + boxes[1].height;
  await page.mouse.move(boxes[0].hx, boxes[0].hy);
  await page.mouse.down();
  await page.mouse.move(boxes[0].hx, dragTargetY, { steps: 6 });
  await page.mouse.up();
  await expect(dialog.locator('.plan-steps li:first-child [name="step"]')).toHaveValue("即時工程");
  await expect(dialog.locator('.plan-steps li:nth-child(2) [name="step"]')).toHaveValue("開始指定あり工程");
  await expectZeroCls(page);
});
