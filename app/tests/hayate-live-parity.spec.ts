import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { openHayate } from "./hayate-quick";
import { call, stubHayate } from "./hayate-provider";
import { setup } from "./workflow";

test.use({ reducedMotion: "reduce", hasTouch: true });

const evidenceDir = process.env.TAKA_EVIDENCE_DIR || "../docs/pr-evidence/hayate-live-schedule-parity";
const captureEvidence = process.env.CAPTURE_PR_EVIDENCE === "1" || Boolean(process.env.TAKA_EVIDENCE_DIR);

async function saveEvidence(page: Page, name: string) {
  if (!captureEvidence) return;
  mkdirSync(evidenceDir, { recursive: true });
  await page.screenshot({ path: `${evidenceDir}/${name}` });
}

for (const width of [1280, 390]) {
  test(`ハヤテ検索・詳細インスペクター（開始時刻待ち・一時停止履歴・5件添付時開放）とCLS確認 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { origin, api, agent } = await setup(page, "hayate-parity-" + width);

    // 1. Create a real recurring workflow schedule at 23:59 JST with a next-day 09:00 step_start (9h1m < 24h)
    const schedRes = await page.request.post("/api/tasks/schedules", {
      headers: { origin },
      data: {
        title: "日次レポート配信",
        agentId: agent.id,
        time_zone: "Asia/Tokyo",
        brief: { goal: "翌朝までに配信", work: "集計と送信", done: "送信完了" },
        rule: { frequency: "daily", hour: 23, minute: 59 },
        workflow: {
          overlap: "parallel",
          depends_on: [],
          steps: ["下書き作成", "翌朝配信"],
          step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
        },
      },
    });
    expect(schedRes.ok(), await schedRes.text()).toBe(true);

    // 2. Create a paused in-progress task with control history
    const pausedTask = await api("", { title: "資料のレビュー作業" }, 201);
    await api("/" + pausedTask.id + "/claim", { assignedOnly: false });
    const pauseRes = await page.request.post(`/api/tasks/${pausedTask.id}/work`, {
      headers: { origin },
      data: { kind: "pause", version: 1 },
    });
    expect(pauseRes.ok()).toBe(true);

    // 3. Create a task representing tomorrow's delayed workflow child for calendar display
    const delayedChild = await api("", { title: "翌朝配信" }, 201);

    // 4. Create 5 extra tasks so user can attach 5 unpinned @ contexts and still open a result card
    for (let i = 1; i <= 5; i++) {
      await api("", { title: `添付テスト案件${i}` }, 201);
    }

    const tomorrowJst = new Date(Date.now() + 9 * 3600000 + 24 * 3600000).toISOString().slice(0, 10);
    const delayedIso = `${tomorrowJst}T09:00:00+09:00`;

    await stubHayate(page, (q) => {
      if (q.includes("カレンダー")) return call("show_calendar", { date: tomorrowJst });
      if (q.includes("一時停止")) return call("search_tasks", { keyword: "資料のレビュー作業" });
      return call("search_tasks", { date: "scheduled" });
    });

    // Register after stubHayate (LIFO) so both hayateUsesGemini and delayedChild stepStartAt apply
    await page.route("**/api/tasks/board", async (route) => {
      const headers = { ...route.request().headers() };
      delete headers["if-none-match"];
      const resp = await route.fetch({ headers });
      const json = await resp.json();
      json.hayateUsesGemini = true;
      const child = json.tasks?.find((t: { id: string }) => t.id === delayedChild.id);
      if (child) {
        child.stepStartAt = delayedIso;
        child.flowStep = 1;
      }
      await route.fulfill({ response: resp, json });
    });

    await page.goto("/app");
    const chat = await openHayate(page, false);
    const field = chat.locator(".ask-message textarea");

    // Measure CLS across search + inspector open
    await page.evaluate(() => {
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput: boolean; value: number })[]) {
          if (!entry.hadRecentInput) (window as unknown as { __cls: number }).__cls += entry.value;
        }
      }).observe({ type: "layout-shift" });
    });

    // Search scheduled tasks -> verify "開始時刻待ち" & "開始予定"
    await field.fill("開始予定のタスクを見せて");
    await field.press("Control+Enter");
    const waitingCard = chat.locator(".hayate-result").filter({ hasText: "日次レポート配信" }).first();
    await expect(waitingCard).toContainText("開始時刻待ち");
    await expect(waitingCard).toContainText("開始予定");

    // Open waiting task inspector -> verify 実行予定, waiting copy, and NO "サブタスクを追加"
    await waitingCard.click();
    const panel = chat.locator(".hayate-workspace[open]");
    await expect(panel).toContainText("実行予定:");
    await expect(panel).toContainText("になると着手できます。");
    await expect(panel.getByRole("button", { name: "サブタスクを追加" })).toHaveCount(0);
    await saveEvidence(page, width === 1280 ? "hayate-waiting-inspector-desktop.png" : "hayate-waiting-inspector-mobile.png");

    // Close inspector
    await panel.locator(".hayate-ctx-modal-close").click();
    await expect(panel).toHaveCount(0);

    // Search paused task -> verify "一時停止中" and controls history rendered in inspector
    await field.fill("一時停止のタスクを見せて");
    await field.press("Control+Enter");
    const pausedCard = chat.locator(".hayate-result").filter({ hasText: "資料のレビュー作業" }).first();
    await expect(pausedCard).toContainText("一時停止中");

    // Attach 5 unpinned @ contexts first via context picker
    const ctxBtn = chat.locator(".hayate-context-button");
    for (let i = 1; i <= 5; i++) {
      await ctxBtn.click();
      const picker = chat.locator(".hayate-context-picker");
      await expect(picker).toBeVisible();
      const search = picker.locator(".hayate-ctx-picker-search");
      const before = await search.boundingBox();
      if (i === 1 && width === 390) await saveEvidence(page, "picker-before-390.png");
      await search.fill(`添付テスト案件${i}`);
      await expect(picker.locator("[role=option]")).toHaveCount(1);
      expect(await search.boundingBox()).toEqual(before);
      if (i === 1 && width === 390) await saveEvidence(page, "picker-after-390.png");
      await picker.locator("[role=option]").click();
    }
    await expect(chat.locator(".hayate-context-inline .hayate-ctx-chip")).toHaveCount(5);

    // Even with 5 unpinned contexts attached, clicking pausedCard MUST still open inspector!
    await pausedCard.click();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("一時停止");
    await expect(panel).toContainText("TAKAへの報告を一時停止しました。");
    await expect(panel.getByRole("button", { name: "作業を再開" })).toBeVisible();

    if (width === 1280) {
      await panel.locator(".hayate-ctx-modal-close").click();
      await expect(panel).toHaveCount(0);

      // Remove one context and open calendar for tomorrow -> verify workflow badge & delayed child entry
      await chat.locator(".hayate-context-inline .hayate-ctx-remove").first().click();
      await field.fill("明日のカレンダーを見せて");
      await field.press("Control+Enter");
      const cal = chat.locator(".hayate-calendar");
      await expect(cal).toContainText("全2工程・開始指定あり");
      await expect(cal).toContainText("09:00　翌朝配信");
      await expect(cal).toContainText("ワークフロー工程 ・ 開始時刻待ち");
      await saveEvidence(page, "hayate-calendar-delayed-step-desktop.png");
    }

    const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls || 0);
    expect(cls).toBeLessThan(0.001);
  });
}

test("Live Voice: サーバーの closed 通知で ended 状態カードと終了理由を表示し、再接続・文字入力復帰できる", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const state = { sockets: [] as Array<{ emit(msg: unknown): void; emitClose(): void }> };
    (window as unknown as Record<string, unknown>).__liveEndedTest = state;
    class MockWS extends EventTarget {
      static OPEN = 1;
      readyState = 1;
      constructor() {
        super();
        state.sockets.push({
          emit: (msg: unknown) => {
            this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(msg) }));
          },
          emitClose: () => {
            this.readyState = 3;
            this.dispatchEvent(new Event("close"));
          },
        });
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }
      send() {}
      close() {
        this.readyState = 3;
      }
    }
    class MockAudioContext {
      sampleRate = 16000;
      currentTime = 0;
      state = "running";
      destination = {};
      resume() {
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        return { connect() {}, disconnect() {}, onaudioprocess: null };
      }
      createBuffer(_channels: number, length: number, sampleRate: number) {
        return { duration: length / sampleRate, copyToChannel() {} };
      }
      createBufferSource() {
        return { buffer: null, connect() {}, start() {}, stop() {}, disconnect() {} };
      }
    }
    (window as unknown as Record<string, unknown>).WebSocket = MockWS;
    (window as unknown as Record<string, unknown>).AudioContext = MockAudioContext;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        async getUserMedia() {
          return { getTracks: () => [{ stop() {} }] };
        },
      },
    });
  });

  await setup(page, "hayate-live-ended-390");
  await page.route("**/api/tasks/board", async (route) => {
    const headers = { ...route.request().headers() };
    delete headers["if-none-match"];
    const resp = await route.fetch({ headers });
    const json = await resp.json();
    json.hayateUsesLiveVoice = true;
    json.liveVoicePolicy = { maxDurationSec: 180, monthlyLimitSec: 180, remainingSec: 180 };
    await route.fulfill({ response: resp, json });
  });
  await page.route("**/api/tasks/live/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sessionId: "live-ended-1",
        ticket: "signed.test-ticket",
        wsPath: "/api/tasks/live",
        maxDurationSec: 180,
        idleTimeoutSec: 30,
        companion: { id: "hayate", name: "ハヤテ", voicePreset: "Puck", voiceLabel: "ハヤテ" },
      }),
    }),
  );

  await page.goto("/app");
  const chat = await openHayate(page, false);
  const liveBtn = chat.locator(".hayate-live-trigger");
  await expect(liveBtn).toBeVisible();
  await liveBtn.click();
  await chat.locator("[data-live-start]").click();

  await page.waitForFunction(
    () => ((window as unknown as { __liveEndedTest?: { sockets: unknown[] } }).__liveEndedTest?.sockets.length ?? 0) > 0,
  );
  await page.evaluate(() => {
    const ws = (window as unknown as { __liveEndedTest: { sockets: Array<{ emit(m: unknown): void; emitClose(): void }> } })
      .__liveEndedTest.sockets[0]!;
    ws.emit({ type: "ready", workspace: true, maxDurationSec: 180 });
  });
  await expect(chat.locator(".hayate-live-stage")).toHaveAttribute("data-live-state", "listening");

  // Server sends closed notice + immediately closes WebSocket
  await page.evaluate(() => {
    const ws = (window as unknown as { __liveEndedTest: { sockets: Array<{ emit(m: unknown): void; emitClose(): void }> } })
      .__liveEndedTest.sockets[0]!;
    ws.emit({
      type: "closed",
      reason: "idle_timeout",
      message: "しばらく発話がなかったため音声会話を終了しました。",
    });
    ws.emitClose();
  });

  const stage = chat.locator(".hayate-live-stage");
  await expect(stage).toHaveAttribute("data-live-state", "ended");
  await expect(stage).toContainText("しばらく発話がなかったため音声会話を終了しました。");
  await expect(stage.getByRole("button", { name: "もう一度接続" })).toBeVisible();
  await expect(stage.getByRole("button", { name: "文字入力に戻る" })).toBeVisible();
  await saveEvidence(page, "hayate-live-ended-mobile.png");

  await stage.getByRole("button", { name: "文字入力に戻る" }).click();
  await expect(stage).toBeHidden();
});
