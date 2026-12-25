import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { setDarkMode } from "./contrast";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";
import { capture, fetchUnconditional, setup } from "./workflow";

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

async function installClsObserver(page: Page) {
  await page.addInitScript(() => {
    const entries: Array<{
      startTime: number;
      value: number;
      hadRecentInput: boolean;
      sources: string[];
    }> = [];
    Object.defineProperty(window, "__takaClsEntries", {
      value: entries,
      configurable: true,
    });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as unknown as {
          startTime: number;
          value: number;
          hadRecentInput: boolean;
          sources?: Array<{ node?: Element | null }>;
        };
        const sources = (shift.sources ?? []).map((src) => {
          const el = src.node;
          if (!el) return "null";
          return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""}`;
        });
        entries.push({
          startTime: shift.startTime,
          value: shift.value,
          hadRecentInput: shift.hadRecentInput,
          sources,
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

async function measureClsSince(page: Page, startTime: number) {
  const result = await page.evaluate(async (since) => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const list =
      (window as unknown as {
        __takaClsEntries?: Array<{
          startTime: number;
          value: number;
          hadRecentInput: boolean;
          sources: string[];
        }>;
      }).__takaClsEntries ?? [];
    const matched = list.filter((item) => item.startTime >= since && !item.hadRecentInput);
    return {
      total: matched.reduce((sum, item) => sum + item.value, 0),
      matched,
    };
  }, startTime);
  if (result.total >= 0.001) {
    console.log("CLS shift details:", JSON.stringify(result.matched));
  }
  return result.total;
}

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return {
    x: Math.round(box!.x * 10) / 10,
    y: Math.round(box!.y * 10) / 10,
    width: Math.round(box!.width * 10) / 10,
    height: Math.round(box!.height * 10) / 10,
  };
}

for (const cfg of [
  { label: "PC 1280px", width: 1280, height: 860, dark: false },
  { label: "Mobile 390px Light", width: 390, height: 844, dark: false },
  { label: "Mobile 320px Night", width: 320, height: 740, dark: true },
]) {
  test(`タスク一覧は統一シマー付きスケルトンを表示し読込完了時の CLS がゼロ (${cfg.label})`, async ({
    page,
  }) => {
    await page.setExtraHTTPHeaders({
      "x-forwarded-for": cfg.width === 1280 ? "192.0.2.241" : cfg.width === 390 ? "192.0.2.242" : "192.0.2.243",
    });
    await page.setViewportSize({ width: cfg.width, height: cfg.height });
    const { api } = await setup(page, `cls-tasks-${cfg.width}`);
    await api("", { title: "CLS検証用タスクA" }, 201);
    await api("", { title: "CLS検証用タスクB" }, 201);
    if (cfg.dark) await setDarkMode(page);

    await installClsObserver(page);
    const hold = gate();
    await page.route(
      "**/api/tasks/board",
      async (route) => {
        await hold.wait;
        await route.continue();
      },
      { times: 1 },
    );

    const mobile = cfg.width <= 800;
    try {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.goto("/app?cls-tasks=1#tasks");
      const container = page.locator(mobile ? "#list" : "#board");
      const skeletonRoot = container.locator(mobile ? ".taka-sk-list" : ".taka-sk-board");
      await expect(skeletonRoot).toBeVisible();
      if (!mobile) {
        await expect(container.locator(".taka-sk-board-col")).toHaveCount(4);
      } else {
        await expect(container.locator(".taka-sk-list-item")).toHaveCount(3);
      }
      await expect(container.locator("button, a, input, textarea, [tabindex]")).toHaveCount(0);

      // Shimmer active under no-preference, static under reduce.
      const shimmerBar = container.locator(".taka-sk").first();
      expect(
        await shimmerBar.evaluate((el) => getComputedStyle(el, "::after").animationName),
      ).toBe("taka-skeleton-shimmer");

      // Zero horizontal overflow even at 320px.
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);

      await capture(
        page,
        `loading-tasks-${cfg.width}${cfg.dark ? "-night" : ""}`,
        "allow",
      );

      await page.emulateMedia({ reducedMotion: "reduce" });
      expect(
        await shimmerBar.evaluate((el) => getComputedStyle(el, "::after").animationName),
      ).toBe("none");

      const title = page.getByRole("heading", { name: "タスク一覧" });
      const search = page.getByRole("searchbox", { name: "タスクを検索" });
      const nav = page.getByRole("navigation", { name: "メイン" });
      const before = await Promise.all([rect(title), rect(search), rect(nav)]);

      await page.waitForTimeout(550);
      const start = await page.evaluate(() => performance.now());
      hold.release();

      await expect(container.getByText("CLS検証用タスクA")).toBeVisible();
      await expect(skeletonRoot).toHaveCount(0);
      expect(await Promise.all([rect(title), rect(search), rect(nav)])).toEqual(before);
      const cls = await measureClsSince(page, start);
      expect(cls).toBeLessThan(0.001);
    } finally {
      hold.release();
    }
  });
}

test("定期タスクは統一スケルトンを表示し、#day-timeline 出現でも見出し・サマリー・タブの CLS がゼロ", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.244" });
  await page.setViewportSize({ width: 1280, height: 860 });
  const { api } = await setup(page, "cls-schedules");
  const morning = await api("", { title: "朝の定例チェック" }, 201);

  await installClsObserver(page);
  const hold = gate();
  await page.route(
    "**/api/tasks/board",
    async (route) => {
      await hold.wait;
      const response = await fetchUnconditional(route);
      const data = await response.json();
      data.schedules = data.tasks.map((t: { id: string; title: string; scheduleId?: string; scheduledAt?: string }) => {
        t.scheduleId = t.id;
        t.scheduledAt = data.today + "T09:00:00+09:00";
        return {
          id: t.id,
          title: t.title,
          enabled: true,
          timeZone: "Asia/Tokyo",
          rule: { frequency: "daily", hour: 9, minute: 0 },
        };
      });
      await route.fulfill({ response, json: data });
    },
    { times: 1 },
  );

  try {
    await page.goto("/app?cls-schedules=1#schedules");
    const plans = page.locator("#plans");
    await expect(plans.locator(".taka-sk-schedules")).toBeVisible();
    await capture(page, "loading-schedules-1280", "allow");

    const title = page.getByRole("heading", { name: "定期タスク" });
    const overview = page.locator("#overview");
    const tabs = page.locator("#active");
    const before = await Promise.all([rect(title), rect(overview), rect(tabs)]);

    await page.waitForTimeout(550);
    const start = await page.evaluate(() => performance.now());
    hold.release();

    const timeline = page.locator("#day-timeline");
    await expect(timeline).toBeVisible();
    await expect(plans.locator("a.plan-summary").getByText(morning.id ? "朝の定例チェック" : "")).toBeVisible();
    // #day-timeline sits strictly below #active tabs.
    const tabsBox = await rect(tabs);
    const timelineBox = await rect(timeline);
    expect(timelineBox.y).toBeGreaterThanOrEqual(tabsBox.y + tabsBox.height);
    expect(await Promise.all([rect(title), rect(overview), rect(tabs)])).toEqual(before);

    const cls = await measureClsSince(page, start);
    expect(cls).toBeLessThan(0.001);
  } finally {
    hold.release();
  }
});

test("PC Todo はお知らせ出現時も #cards の上端が動かず CLS ゼロを保つ", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.245" });
  await page.setViewportSize({ width: 1280, height: 860 });
  await login(page, "cls-todo-notices@example.test");
  const agent = await registerAgent(page, "通知確認AI");
  const api = agentClient(page, agent.token);
  const replyTask = await api("", { title: "確認が必要な作業" }, 201);
  await api("/" + replyTask.id + "/claim", { assignedOnly: false });
  await api("/" + replyTask.id + "/questions", { version: 1, message: "進めてよいですか？" });

  // Seed a stalled task so #todo-notices is populated on load.
  const stalledId = randomUUID();
  const at = Date.now() - 2 * 3_600_000;
  const db = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    db.prepare(
      "INSERT INTO task(id,board_id,title,description,created_at,created_by) SELECT ?,board_id,'停滞中のお知らせ確認','',?,id FROM agent WHERE id=?",
    ).run(stalledId, at, agent.id);
    db.prepare(
      "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES(?,?,1,'claim',?,?)",
    ).run(randomUUID(), stalledId, at + 1, agent.id);
  } finally {
    db.close();
  }

  await installClsObserver(page);
  const hold = gate();
  await page.route(
    "**/api/tasks/board",
    async (route) => {
      await hold.wait;
      await route.continue();
    },
    { times: 1 },
  );

  try {
    await page.goto("/app?cls-todo-notices=1#todo");
    const inbox = page.locator("#inbox");
    const cards = page.locator("#cards");
    await expect(cards.locator(".todo-skeleton")).toHaveCount(2);
    await capture(page, "loading-todo-pc-1280", "allow");
    const beforeInbox = await rect(inbox);
    const beforeCardsY = (await rect(cards)).y;

    await page.waitForTimeout(550);
    const start = await page.evaluate(() => performance.now());
    hold.release();

    const notices = page.locator("#todo-notices");
    await expect(cards.getByText("確認が必要な作業")).toBeVisible();
    await expect(notices).toBeVisible();
    expect(await rect(inbox)).toEqual(beforeInbox);
    expect((await rect(cards)).y).toBe(beforeCardsY);
    expect((await rect(notices)).y).toBeGreaterThanOrEqual(
      (await rect(cards)).y + (await rect(cards)).height,
    );

    const cls = await measureClsSince(page, start);
    expect(cls).toBeLessThan(0.001);
  } finally {
    hold.release();
  }
});

test("設定（プロジェクト管理・AIへの指示）は読込前から高さを予約し、完了時の CLS がゼロ", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.246" });
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page, "cls-settings");

  await installClsObserver(page);
  const boardGate = gate();
  await page.route(
    "**/api/tasks/board",
    async (route) => {
      await boardGate.wait;
      await route.continue();
    },
    { times: 1 },
  );

  try {
    await page.goto("/app?cls-settings=1#projects");
    const content = page.locator("#settings-content");
    const heading = content.getByRole("heading", { name: "プロジェクト管理", exact: true });
    const noteSkeleton = content.locator(".s-note-skeleton");
    const placeholder = content.locator(".settings-placeholder");
    await expect(heading).toBeVisible();
    await expect(noteSkeleton).toBeVisible();
    await expect(placeholder.locator(".taka-sk")).toHaveCount(6);
    await capture(page, "loading-settings-projects-390", "allow");
    const beforeHeading = await rect(heading);
    const beforeNote = await rect(noteSkeleton);

    await page.waitForTimeout(550);
    const start = await page.evaluate(() => performance.now());
    boardGate.release();

    await expect(content.getByText("プロジェクトはまだありません。")).toBeVisible();
    expect(await rect(heading)).toEqual(beforeHeading);
    const afterNote = await rect(content.locator(".s-note"));
    expect(Math.abs(afterNote.y - beforeNote.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(afterNote.height - beforeNote.height)).toBeLessThanOrEqual(2);
    expect(await measureClsSince(page, start)).toBeLessThan(0.001);
  } finally {
    boardGate.release();
  }

  // Instructions: initial board wait and summary fetch share the same 6-hook skeleton.
  const summaryGate = gate();
  await page.route(
    "**/api/tasks/instructions/summary*",
    async (route) => {
      await summaryGate.wait;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await page.goto("/app?cls-inst=1#instructions");
    const rules = page.locator("#board-instructions");
    const consult = rules.locator("[data-consult-overview]");
    await expect(rules.locator(".taka-sk-inst-row")).toHaveCount(6);
    await capture(page, "loading-instructions-390", "allow");
    const beforeConsult = await rect(consult);

    await page.waitForTimeout(550);
    const start = await page.evaluate(() => performance.now());
    summaryGate.release();

    await expect(rules.locator('button[data-hook="on_claim"]')).toBeVisible();
    expect(await rect(consult)).toEqual(beforeConsult);
    expect(await measureClsSince(page, start)).toBeLessThan(0.001);
  } finally {
    summaryGate.release();
  }
});

test("サポート送信の BusyButton は送信中も幅・高さが不変で CLS を起こさない", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.247" });
  await page.setViewportSize({ width: 390, height: 844 });
  await loginByAPI(page.request, "cls-busy-button@example.test");
  await installClsObserver(page);

  await page.goto("/account/support");
  await page.getByLabel("件名").fill("幅固定ボタンの確認");
  await page.getByLabel("お問い合わせ内容").fill("送信中にボタンサイズが変化しないことを確認します。");
  const submit = page.locator('button.taka-busy-btn[type="submit"]');
  await expect(submit).toBeEnabled();
  const before = await rect(submit);

  const sendGate = gate();
  await page.route(
    "**/api/support",
    async (route) => {
      await sendGate.wait;
      await route.continue();
    },
    { times: 1 },
  );

  try {
    await page.waitForTimeout(550);
    const start = await page.evaluate(() => performance.now());
    await submit.click();
    await expect(submit).toHaveAttribute("data-busy", "true");
    await expect(submit).toBeDisabled();
    expect(await rect(submit)).toEqual(before);
    sendGate.release();
    await expect(page.getByRole("status")).toContainText("お問い合わせを受け付けました");
    expect(await rect(submit)).toEqual(before);
    expect(await measureClsSince(page, start)).toBeLessThan(0.001);
  } finally {
    sendGate.release();
  }
});

test("運営管理ダッシュボードは監視枠・グラフ・表を統一スケルトンで予約し CLS ゼロを保つ", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.248" });
  await page.setViewportSize({ width: 1366, height: 930 });
  await loginByAPI(page.request, "operator@example.test");
  await page.request.get("/_admin");

  await installClsObserver(page);
  const dashGate = gate();
  const alertsGate = gate();
  await page.route("**/api/admin?*", async (route) => {
    const section = new URL(route.request().url()).searchParams.get("section");
    if (section === "dashboard") {
      await dashGate.wait;
    } else if (section === "alerts") {
      await alertsGate.wait;
    }
    await route.continue();
  });

  try {
    await page.goto("/_admin");
    await expect(page.locator(".taka-sk-admin-chart")).toBeVisible();
    await expect(page.locator(".taka-sk-admin-monitor")).toBeVisible();
    await expect(page.locator(".recent-results .taka-sk-admin-row")).toHaveCount(4);
    await capture(page, "loading-admin-dashboard-1366", "allow");

    const stats = page.locator(".stats");
    const graphs = page.locator(".graphs");
    const beforeStats = await rect(stats);
    const beforeGraphsY = (await rect(graphs)).y;

    await page.waitForTimeout(550);
    const start = await page.evaluate(() => performance.now());
    dashGate.release();
    await expect(page.getByRole("img", { name: /ユーザー数の推移/ })).toBeVisible();
    alertsGate.release();
    await expect(page.locator(".service-alerts .checked")).toContainText("監視の最終確認");

    expect((await rect(stats)).y).toBe(beforeStats.y);
    expect((await rect(graphs)).y).toBe(beforeGraphsY);
    expect(await measureClsSince(page, start)).toBeLessThan(0.001);
  } finally {
    dashGate.release();
    alertsGate.release();
  }
});

test("卓上モニターは初回取得中に統一スケルトンを表示し完了時の KPI・一覧の CLS がゼロ", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.249" });
  await page.setViewportSize({ width: 844, height: 390 });
  const { api } = await setup(page, "cls-desk-monitor");
  const running = await api("", { title: "卓上モニター検証タスク" }, 201);
  await api("/" + running.id + "/claim", { assignedOnly: false });

  await installClsObserver(page);
  const hold = gate();
  await page.route(
    "**/api/tasks/board",
    async (route) => {
      await hold.wait;
      await route.continue();
    },
    { times: 1 },
  );

  try {
    await page.goto("/app?cls-desk=1#todo");
    const fab = page.locator(".desk-monitor-fab");
    await expect(fab).toBeVisible();
    await fab.click();

    const dialog = page.locator("dialog.desk-monitor-dialog[open]");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("data-desk-loading", "true");
    await expect(dialog.locator(".desk-monitor__kpi .taka-sk")).toHaveCount(3);
    await expect(dialog.locator(".desk-monitor__list .desk-monitor__sk-row")).toHaveCount(2);
    await capture(page, "loading-desk-monitor-844x390", "allow");

    const kpis = dialog.locator(".desk-monitor__kpis");
    const list = dialog.locator(".desk-monitor__list");
    const beforeKpis = await rect(kpis);
    const beforeListY = (await rect(list)).y;

    await page.waitForTimeout(550);
    const start = await page.evaluate(() => performance.now());
    hold.release();

    await expect(dialog.locator("[data-desk-running]")).toHaveText("1");
    await expect(dialog).not.toHaveAttribute("data-desk-loading", "true");
    await expect(dialog).toContainText("卓上モニター検証タスク");
    expect(await rect(kpis)).toEqual(beforeKpis);
    expect((await rect(list)).y).toBe(beforeListY);
    expect(await measureClsSince(page, start)).toBeLessThan(0.001);
  } finally {
    hold.release();
  }
});

test("表示設定の声試聴は幅・行高予約で CLS ゼロ、Outbox 再送ボタンは幅固定ビジー表示になる", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.250" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    class MockUtterance {
      text: string;
      lang = "";
      pitch = 1;
      rate = 1;
      onend: null | (() => void) = null;
      onerror: null | (() => void) = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = MockUtterance;
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: { speak() {}, cancel() {} },
    });
  });

  await setup(page, "cls-voice-outbox");
  await installClsObserver(page);

  // 1) Companion voice preview: button width and below-card form controls stay fixed.
  await page.goto("/app#display");
  const previewBtn = page.locator("[data-voice-preview]");
  const landscapeLabel = page.locator('#display-settings label:has(select[name="landscape"])');
  await expect(previewBtn).toBeVisible();
  const beforeBtn = await rect(previewBtn);
  const beforeLandscapeY = (await rect(landscapeLabel)).y;

  await page.waitForTimeout(550);
  const startVoice = await page.evaluate(() => performance.now());
  await previewBtn.click();
  await expect(previewBtn).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-voice-status]")).toContainText("イメージを試聴中");
  expect(await rect(previewBtn)).toEqual(beforeBtn);
  expect((await rect(landscapeLabel)).y).toBe(beforeLandscapeY);
  expect(await measureClsSince(page, startVoice)).toBeLessThan(0.001);

  // 2) Outbox retry button uses fixed-width Pattern B .taka-busy-btn during flush.
  const retryGate = gate();
  await page.route(
    "**/api/tasks/requests",
    async (route) => {
      await retryGate.wait;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    const requestId = randomUUID();
    await page.evaluate((id) => {
      const ob = (window as unknown as {
        takaOutbox: { enqueue: (item: unknown) => void };
      }).takaOutbox;
      ob.enqueue({
        kind: "request",
        label: "再送ビジー検証タスク",
        path: "requests",
        method: "POST",
        payload: { title: "再送ビジー検証タスク", description: "", requestId: id },
      });
    }, requestId);
    const retryBtn = page.locator(".outbox-banner [data-outbox-retry]");
    await expect(retryBtn).toBeVisible();
    const beforeRetry = await rect(retryBtn);

    await retryBtn.click();
    await expect(retryBtn).toHaveAttribute("data-busy", "true");
    await expect(retryBtn).toBeDisabled();
    expect(await rect(retryBtn)).toEqual(beforeRetry);

    retryGate.release();
    await expect(page.locator(".outbox-banner")).toHaveCount(0);
  } finally {
    retryGate.release();
  }
});

test("定期カレンダーは初回取得中に統一月グリッド＆アジェンダスケルトンを表示し完了時の CLS がゼロ", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.251" });
  await page.setViewportSize({ width: 1280, height: 860 });
  const { agent, origin } = await setup(page, "cls-sched-calendar");
  const res = await page.request.post(origin + "/api/tasks/schedules", {
    headers: { origin },
    data: {
      title: "定期カレンダーCLS確認",
      agentId: agent.id,
      brief: { goal: "確認", work: "定期実行", done: "記録" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
    },
  });
  expect(res.ok()).toBe(true);

  await installClsObserver(page);
  await page.goto("/app#schedules");
  const calBtn = page.locator('.sched-view-toggle button[data-sched-view="calendar"]');
  await expect(calBtn).toBeVisible();

  const calGate = gate();
  await page.route(
    "**/api/tasks/schedules/calendar?*",
    async (route) => {
      await calGate.wait;
      await route.continue();
    },
    { times: 1 },
  );

  try {
    await calBtn.click();
    const cal = page.locator("#schedule-calendar");
    await expect(cal.locator(".taka-sk-cal-month")).toBeVisible();
    await expect(cal.locator(".taka-sk-cal-agenda")).toBeVisible();

    const stage = cal.locator(".sched-cal-stage");
    const agenda = cal.locator(".sched-cal-agenda");
    const hint = cal.locator(".sched-cal-hint");
    const beforeStage = await rect(stage);
    const beforeAgendaY = (await rect(agenda)).y;
    const beforeHintY = (await rect(hint)).y;

    await page.waitForTimeout(550);
    await capture(page, "loading-schedule-calendar-1280", "allow");
    const start = await page.evaluate(() => performance.now());
    calGate.release();

    await expect(cal.locator(".sched-cal-grid .sched-cal-cell").first()).toBeVisible();
    await expect(cal.locator(".taka-sk-cal-month")).toHaveCount(0);
    expect(await rect(stage)).toEqual(beforeStage);
    expect((await rect(agenda)).y).toBe(beforeAgendaY);
    expect((await rect(hint)).y).toBe(beforeHintY);
    expect(await measureClsSince(page, start)).toBeLessThan(0.001);
  } finally {
    calGate.release();
  }
});
