import { expect, test, type Page } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { catalog } from "../src/shared/companions.ts";
import { login } from "./task-client";
import { DatabaseSync } from "node:sqlite";
import { localDatabase } from "../src/server/db/local.ts";
import { bridgeLiveSession } from "../src/server/live/relay.ts";
import type { LiveSocket } from "../src/server/live/gateway.ts";
import { liveGatewayModel } from "../src/server/ai-usage.ts";
import { boardTools, selectHayateTools, withLiveWorkspace } from "../src/server/tasks/hayate-tools.ts";
import { capture, setup } from "./workflow";
import { openHayate, openProposal } from "./hayate-quick";

const evidenceDir = process.env.TAKA_EVIDENCE_DIR || "../docs/pr-evidence/live-voice";
const captureEvidence = process.env.CAPTURE_PR_EVIDENCE === "1" || Boolean(process.env.TAKA_EVIDENCE_DIR);

async function installLiveVoiceMocks(page: Page) {
  await page.addInitScript(() => {
    const state = {
      sockets: [] as Array<{
        url: string;
        protocols: string[];
        sent: string[];
        closed: boolean;
        emit(msg: unknown): void;
      }>,
      micStopped: 0,
      audioStopped: 0,
      spokenUtterances: [] as Array<{ text: string; lang: string; pitch: number; rate: number }>,
    };
    (window as unknown as Record<string, unknown>).__liveTest = state;

    class MockWebSocket extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      CONNECTING = 0;
      OPEN = 1;
      CLOSING = 2;
      CLOSED = 3;
      readyState = 1;
      url: string;
      protocol = "";
      record: (typeof state.sockets)[number];

      constructor(url: string, protocols?: string | string[]) {
        super();
        this.url = url;
        const normalizedProtocols = Array.isArray(protocols)
          ? protocols.map(String)
          : protocols
            ? [String(protocols)]
            : [];
        this.protocol = normalizedProtocols[0] ?? "";
        this.record = {
          url,
          protocols: normalizedProtocols,
          sent: [],
          closed: false,
          emit: (msg: unknown) => {
            this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(msg) }));
          },
        };
        state.sockets.push(this.record);
        queueMicrotask(() => {
          this.dispatchEvent(new Event("open"));
        });
      }
      send(data: string) {
        this.record.sent.push(String(data));
      }
      close() {
        this.readyState = 3;
        this.record.closed = true;
      }
    }
    (window as unknown as Record<string, unknown>).WebSocket = MockWebSocket;

    const fakeMediaDevices = {
      async getUserMedia() {
        return {
          getTracks() {
            return [
              {
                stop() {
                  state.micStopped += 1;
                },
              },
            ];
          },
        };
      },
    };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: fakeMediaDevices,
    });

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
        return {
          duration: length / sampleRate,
          copyToChannel() {},
        };
      }
      createBufferSource() {
        return {
          buffer: null,
          onended: null as null | (() => void),
          connect() {},
          disconnect() {},
          start() {},
          stop() {
            state.audioStopped += 1;
          },
        };
      }
    }
    (window as unknown as Record<string, unknown>).AudioContext = MockAudioContext;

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
      value: {
        speak(u: MockUtterance) {
          state.spokenUtterances.push({ text: u.text, lang: u.lang, pitch: u.pitch, rate: u.rate });
        },
        cancel() {},
      },
    });
  });
}

function sessionCompanion(value: unknown) {
  const {id, name, voice} = catalog.resolve(String(value));
  return {id, name, voicePreset: voice.preset, voiceLabel: voice.label};
}

async function enableLiveVoiceRoutes(
  page: Page,
  options: {
    liveVoicePolicy?: {
      maxDurationSec: number;
      monthlyLimitSec: number | null;
      usedSec: number;
      remainingSec: number | null;
    };
    sessionHandler?: (body: Record<string, unknown>) => { status: number; json: Record<string, unknown> };
  } = {},
) {
  await page.route("**/api/tasks/board", async (route) => {
    const response = await route.fetch();
    if (response.status() !== 200) {
      await route.fulfill({ response });
      return;
    }
    const json = (await response.json()) as Record<string, unknown>;
    json.hayateUsesGemini = true;
    json.hayateUsesLiveVoice = true;
    if (options.liveVoicePolicy) {
      json.liveVoicePolicy = options.liveVoicePolicy;
    }
    await route.fulfill({
      response,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(json),
    });
  });

  await page.route("**/api/tasks/live/session", async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (options.sessionHandler) {
      const custom = options.sessionHandler(body);
      await route.fulfill({
        status: custom.status,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify(custom.json),
      });
      return;
    }
    const maxDurationSec = options.liveVoicePolicy?.maxDurationSec ?? 180;
    const monthlyLimitSec =
      options.liveVoicePolicy !== undefined ? options.liveVoicePolicy.monthlyLimitSec : 180;
    const remainingSec =
      options.liveVoicePolicy !== undefined ? options.liveVoicePolicy.remainingSec : 180;
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        sessionId: "live-session-e2e",
        ticket: "e2e-ticket-token",
        wsPath: "/api/tasks/live",
        companion: sessionCompanion(body.companion),
        maxDurationSec,
        idleTimeoutSec: 30,
        monthlyLimitSec,
        remainingSec,
      }),
    });
  });
}

test("スマホのオーブ 2 段階長押しでリアルタイム音声会話に入り、ツールカード・割り込み・ミュート・終了後の履歴保持が動く", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.241" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installLiveVoiceMocks(page);
  await enableLiveVoiceRoutes(page);
  await page.clock.install();
  await login(page, `live-voice-mobile-${test.info().repeatEachIndex}@example.test`);
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.removeItem("taka.liveVoiceConsent.v1");
  });

  const orb = page.locator("nav .home-icon");
  await expect(orb).toBeVisible();
  await expect(orb).toHaveCSS("touch-action", "none");
  const box = (await orb.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;

  await page.evaluate(() => {
    const win = window as unknown as { __orbPointerId?: number };
    document.addEventListener(
      "pointerdown",
      (ev) => {
        if (ev.pointerType === "touch") win.__orbPointerId = ev.pointerId;
      },
      { capture: true },
    );
  });

  // Stage 1 (460ms) -> dialog opens with Live charge badge -> Android contextmenu & modal pointercancel -> Stage 2 (+420ms) -> hands-free Live confirm.
  const cdp = await page.context().newCDPSession(page);
  // Keep the short-lived badge on screen while Playwright inspects it, even on busy runners.
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
  });
  await page.clock.runFor(460);

  const dialog = page.locator(".hayate-ask[open]");
  await expect(dialog).toBeVisible({ timeout: 3000 });
  const chargeBadge = dialog.locator(".ask-voice-hold");
  await expect(chargeBadge).toContainText("押し続けてハヤテと音声会話");

  // Simulate Android Chrome long-press contextmenu on the modal dialog + spurious pointercancel
  // while the user's finger is still physically touching the screen.
  const androidGuard = await page.evaluate(() => {
    const dlg = document.querySelector(".hayate-ask[open]");
    const cm = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    dlg?.dispatchEvent(cm);
    const pid = (window as unknown as { __orbPointerId?: number }).__orbPointerId ?? 1;
    window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: pid, pointerType: "touch" }));
    return { contextmenuPrevented: cm.defaultPrevented };
  });
  expect(androidGuard.contextmenuPrevented).toBe(true);

  const stage = dialog.locator(".hayate-live-stage");
  await page.clock.runFor(419);
  await expect(chargeBadge).toBeVisible();
  await page.clock.runFor(1);
  await expect(stage).toBeVisible({ timeout: 3000 });
  await expect(stage).toHaveAttribute("data-live-state", "confirm");
  await page.clock.resume();
  await expect(stage.locator(".hayate-live-disclosure")).toContainText("1回あたり最大3分（今月の残り 3分 / 3分）");
  await expect(stage.locator(".hayate-live-disclosure")).not.toContainText(/Gemini|Cloudflare/i);
  if (captureEvidence) {
    await page.screenshot({ path: `${evidenceDir}/live-confirm-free-mobile-390.png` });
  }

  // Finger can now be lifted hands-free!
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

  await stage.getByRole("button", { name: "音声会話を開始" }).click();
  await page.waitForFunction(() => {
    const st = (window as unknown as { __liveTest?: { sockets: unknown[] } }).__liveTest;
    return Boolean(st && st.sockets.length === 1);
  });
  const firstSocketInfo = await page.evaluate(() => {
    const ws = (window as unknown as { __liveTest: { sockets: Array<{ url: string; protocols: string[] }> } })
      .__liveTest.sockets[0];
    return { url: ws.url, protocols: ws.protocols };
  });
  expect(firstSocketInfo.url).toMatch(/\/api\/tasks\/live$/);
  expect(firstSocketInfo.url).not.toContain("ticket=");
  expect(firstSocketInfo.url).not.toContain("e2e-ticket-token");
  expect(firstSocketInfo.protocols).toEqual(["taka-live.v1", "taka-ticket.e2e-ticket-token"]);

  // Emit ready -> transcripts -> proposal card -> audio (speaking).
  await page.evaluate(() => {
    const ws = (window as unknown as { __liveTest: { sockets: Array<{ emit(m: unknown): void }> } }).__liveTest
      .sockets[0];
    ws.emit({
      type: "ready",
      sessionId: "live-session-e2e",
      companion: { id: "hayate", name: "ハヤテ", voicePreset: "Puck", voiceLabel: "爽やかでハキハキ" },
      outputSampleRate: 24000,
      maxDurationSec: 180,
      idleTimeoutSec: 30,
    });
    ws.emit({ type: "inputTranscript", text: "ログイン画面の案内文を見直すタスク案を作って" });
    ws.emit({ type: "toolActivity", tool: "propose_task" });
    ws.emit({
      type: "result",
      result: {
        tool: "propose_task",
        title: "ログイン画面の案内文を見直す",
        description: "初回利用者向けにエラー文言と入力例を分かりやすく整える。",
        quickText: "ログイン画面の案内文を見直す\n初回利用者向けにエラー文言と入力例を分かりやすく整える。",
      },
    });
    ws.emit({ type: "outputTranscript", text: "ログイン画面の案内文を見直す確認カードを出したよ。内容を見て登録してね。" });
    ws.emit({ type: "audio", data: "AAAAAA==" });
  });

  await expect(stage).toHaveAttribute("data-live-state", "speaking");
  await expect(stage.locator(".hayate-live-voice-pill")).toContainText("ハヤテ · 爽やかでハキハキ (Puck)");
  await expect(stage.locator("[data-live-status]")).toHaveText("ハヤテが話しています");
  await expect(stage.locator("[data-live-input]")).toContainText("ログイン画面の案内文を見直すタスク案を作って");
  await expect(dialog.locator(".hayate-answer")).toContainText("ログイン画面の案内文を見直す");

  if (captureEvidence) {
    await page.screenshot({ path: `${evidenceDir}/live-voice-mobile-light-390.png` });
  }

  // Barge-in interrupts playback immediately and returns to listening.
  await page.evaluate(() => {
    const ws = (window as unknown as { __liveTest: { sockets: Array<{ emit(m: unknown): void }> } }).__liveTest
      .sockets[0];
    ws.emit({ type: "interrupted" });
  });
  await expect(stage).toHaveAttribute("data-live-state", "listening");
  const stoppedAudio = await page.evaluate(
    () => (window as unknown as { __liveTest: { audioStopped: number } }).__liveTest.audioStopped,
  );
  expect(stoppedAudio).toBeGreaterThanOrEqual(1);

  // Mute toggle + dark/night preview capture.
  const muteBtn = stage.locator("[data-live-mute]");
  await muteBtn.click();
  await expect(muteBtn).toHaveAttribute("aria-pressed", "true");
  await expect(stage.locator("[data-live-status]")).toHaveText("マイクをミュート中");

  if (captureEvidence) {
    await page.evaluate(() => {
      const sky = document.querySelector("#mobile-sky");
      if (sky) sky.setAttribute("data-light", "night");
    });
    await page.screenshot({ path: `${evidenceDir}/live-voice-mobile-dark-390.png` });
    await page.evaluate(() => {
      const sky = document.querySelector("#mobile-sky");
      if (sky) sky.setAttribute("data-light", "day");
    });
  }

  // End live session -> closes WS, stops mic track, keeps proposal/transcript visible.
  await stage.locator("[data-live-end]").click();
  await expect(stage).toBeHidden();
  await expect(dialog.locator(".hayate-answer")).toContainText("ログイン画面の案内文を見直す");
  const cleaned = await page.evaluate(() => {
    const st = (window as unknown as { __liveTest: { sockets: Array<{ closed: boolean }>; micStopped: number } })
      .__liveTest;
    return { wsClosed: st.sockets[0].closed, micStopped: st.micStopped };
  });
  expect(cleaned).toEqual({ wsClosed: true, micStopped: 1 });
});

test("PC のヘッダーボタン起動、エラー時のフォールバック、表示設定のキャラ声切替と試聴が動く", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.242" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installLiveVoiceMocks(page);

  let failMode: "none" | "plan_limit" | "conflict" = "none";
  await enableLiveVoiceRoutes(page, {
    liveVoicePolicy: { maxDurationSec: 180, monthlyLimitSec: 900, usedSec: 180, remainingSec: 720 },
    sessionHandler: (body) => {
      if (failMode === "plan_limit") {
        return {
          status: 429,
          json: {
            error: "今月のリアルタイム音声会話の利用上限に達しました。プラン画面からプランを変更すると利用時間を増やせます。",
            code: "LIVE_PLAN_LIMIT",
          },
        };
      }
      if (failMode === "conflict") {
        return {
          status: 409,
          json: {
            error: "すでに別の音声会話が接続中です。終了してからもう一度お試しください。",
          },
        };
      }
      return {
        status: 200,
        json: {
          sessionId: "live-pc-e2e",
          ticket: "e2e-pc-ticket",
          wsPath: "/api/tasks/live",
          companion: sessionCompanion(body.companion),
          maxDurationSec: 180,
          idleTimeoutSec: 30,
          monthlyLimitSec: 900,
          remainingSec: 720,
        },
      };
    },
  });
  await login(page, "live-voice-desktop@example.test");
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.removeItem("taka.liveVoiceConsent.v1");
  });

  // 1) Desktop launch from header live voice button.
  await page.locator("#ask-hayate").click();
  const dialog = page.locator(".hayate-ask[open]");
  await expect(dialog).toBeVisible();
  const trigger = dialog.locator(".hayate-live-trigger");
  await expect(trigger).toBeVisible();
  await trigger.click();

  const stage = dialog.locator(".hayate-live-stage");
  await expect(stage).toHaveAttribute("data-live-state", "confirm");
  await expect(stage.locator(".hayate-live-disclosure")).toContainText("1回あたり最大3分（今月の残り 12分 / 15分）");
  await expect(stage.locator(".hayate-live-disclosure")).not.toContainText(/Gemini|Cloudflare/i);
  if (captureEvidence) {
    await page.screenshot({ path: `${evidenceDir}/live-confirm-pro-desktop-1280.png` });
  }
  await stage.getByRole("button", { name: "音声会話を開始" }).click();
  await page.waitForFunction(() => {
    const st = (window as unknown as { __liveTest?: { sockets: unknown[] } }).__liveTest;
    return Boolean(st && st.sockets.length === 1);
  });
  const pcSocketInfo = await page.evaluate(() => {
    const ws = (window as unknown as { __liveTest: { sockets: Array<{ url: string; protocols: string[] }> } })
      .__liveTest.sockets[0];
    return { url: ws.url, protocols: ws.protocols };
  });
  expect(pcSocketInfo.url).toMatch(/\/api\/tasks\/live$/);
  expect(pcSocketInfo.protocols).toEqual(["taka-live.v1", "taka-ticket.e2e-pc-ticket"]);
  await page.evaluate(() => {
    const ws = (window as unknown as { __liveTest: { sockets: Array<{ emit(m: unknown): void }> } }).__liveTest
      .sockets[0];
    ws.emit({
      type: "ready",
      sessionId: "live-pc-e2e",
      companion: { id: "hayate", name: "ハヤテ", voicePreset: "Puck", voiceLabel: "爽やかでハキハキ" },
      outputSampleRate: 24000,
      maxDurationSec: 180,
      idleTimeoutSec: 30,
    });
    ws.emit({ type: "inputTranscript", text: "今日の期限タスクを教えて" });
    ws.emit({ type: "outputTranscript", text: "今日が期限のタスクはありません。順調です！" });
  });
  await expect(stage.locator("[data-live-output]")).toContainText("今日が期限のタスクはありません");
  if (captureEvidence) {
    await page.screenshot({ path: `${evidenceDir}/live-voice-desktop-1280.png` });
  }
  await stage.locator("[data-live-end]").click();
  await expect(stage).toBeHidden();

  // 2) Error scenario (409 concurrent session conflict) -> shows conflict message without plan link.
  failMode = "conflict";
  await trigger.click();
  await expect(stage).toHaveAttribute("data-live-state", "error");
  await expect(stage).toContainText("すでに別の音声会話が接続中です");
  await expect(stage.locator('a[href="#plan"]')).toHaveCount(0);
  await stage.getByRole("button", { name: "文字入力に戻る" }).click();
  await expect(stage).toBeHidden();

  // 3) Error scenario (429 plan limit) -> shows plan link and allows returning to text input.
  failMode = "plan_limit";
  await trigger.click();
  await expect(stage).toHaveAttribute("data-live-state", "error");
  await expect(stage).toContainText("利用上限に達しました");
  await expect(stage.locator('a[href="#plan"]')).toBeVisible();
  await stage.getByRole("button", { name: "文字入力に戻る" }).click();
  await expect(stage).toBeHidden();
  await dialog.locator('header button[aria-label="閉じる"]').click();
  await expect(dialog).toBeHidden();

  // 3) Companion voice switching & preview in Display settings (mobile width).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "設定を開く" }).click();
  await page.locator("[data-display]:visible").click();
  await expect(page).toHaveURL(/#display$/);

  const voiceCard = page.locator("[data-companion-voice]");
  await expect(voiceCard).toBeVisible();
  await expect(voiceCard.locator("[data-voice-title]")).toHaveText("ハヤテの声");
  await expect(voiceCard.locator("[data-voice-preset]")).toContainText("爽やかでハキハキ · Puck");

  const preview = voiceCard.locator("[data-voice-preview]");
  const latestSample = () => page.evaluate(() =>
    (window as unknown as { __liveTest: { spokenUtterances: object[] } }).__liveTest.spokenUtterances.at(-1));
  // Preview speech synthesis for Hayate.
  await voiceCard.locator("[data-voice-preview]").click();
  await expect(voiceCard.locator("[data-voice-status]")).toContainText("ハヤテ（爽やかでハキハキ）のイメージを試聴中");
  const spoken = await page.evaluate(
    () => (window as unknown as { __liveTest: { spokenUtterances: Array<{ lang: string; text: string }> } }).__liveTest
      .spokenUtterances,
  );
  expect(spoken.at(-1)?.lang).toBe("ja-JP");
  expect(spoken.at(-1)?.text).toContain("ハヤテです");

  expect(await latestSample()).toMatchObject({pitch:1.06, rate:1.06});
  // Switch to Nagi -> voice card updates to Achernar.
  const nextCompanion = page.getByRole("group", { name: "相棒キャラクター" }).getByRole("button", { name: "次のキャラクター" });
  await nextCompanion.click();
  await expect(voiceCard.locator("[data-voice-title]")).toHaveText("ナギの声");
  await expect(voiceCard.locator("[data-voice-preset]")).toContainText("穏やかで柔らかい声 · Achernar");
  if (captureEvidence) {
    await page.screenshot({ path: `${evidenceDir}/companion-voice-settings-390.png` });
  }

  await preview.scrollIntoViewIfNeeded();
  await capture(page,"voice-settings-nagi-390");
  await expect(preview).toHaveAttribute("aria-pressed", "false");
  await preview.click();
  expect(await latestSample()).toMatchObject({text:"ナギです。ひと休みしよう。", lang:"ja-JP", pitch:1.1, rate:0.94});
  // Switch to Akane -> voice card updates to Zephyr.
  await nextCompanion.click();
  await expect(voiceCard.locator("[data-voice-title]")).toHaveText("アカネの声");
  await expect(voiceCard.locator("[data-voice-preset]")).toContainText("明るく親しみやすい声 · Zephyr");
  await preview.scrollIntoViewIfNeeded();
  await capture(page,"voice-settings-akane-390");
  await expect(preview).toHaveAttribute("aria-pressed", "false");
  await preview.click();
  expect(await latestSample()).toMatchObject({text:"アカネです。ひと息つこう！", lang:"ja-JP", pitch:1.22, rate:1.04});
  await preview.click();
  await page.evaluate(() => Object.defineProperty(window, "speechSynthesis", {value:undefined}));
  await preview.click();
  await expect(voiceCard.locator("[data-voice-status]")).toContainText("試聴に未対応");
  await expect(preview).toHaveAttribute("aria-pressed", "false");
});

test("通話中にタブが非表示（visibilitychange）になると自動で音声会話を停止しマイクと WebSocket を解放する", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.243" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installLiveVoiceMocks(page);
  await enableLiveVoiceRoutes(page);
  await login(page, "live-voice-bg@example.test");
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.removeItem("taka.liveVoiceConsent.v1");
    (window as unknown as { openHayate(): void }).openHayate();
  });
  const dialog = page.locator(".hayate-ask[open]");
  await expect(dialog).toBeVisible();
  await dialog.locator(".hayate-live-trigger").click();
  const stage = dialog.locator(".hayate-live-stage");
  await expect(stage).toHaveAttribute("data-live-state", "confirm");
  await stage.getByRole("button", { name: "音声会話を開始" }).click();

  await page.waitForFunction(() => {
    const st = (window as unknown as { __liveTest?: { sockets: unknown[] } }).__liveTest;
    return Boolean(st && st.sockets.length === 1);
  });

  await page.evaluate(() => {
    const ws = (window as unknown as { __liveTest: { sockets: Array<{ emit(m: unknown): void }> } }).__liveTest
      .sockets[0];
    ws.emit({
      type: "ready",
      sessionId: "live-session-e2e",
      companion: { id: "hayate", name: "ハヤテ", voicePreset: "Puck", voiceLabel: "爽やかでハキハキ" },
      outputSampleRate: 24000,
      maxDurationSec: 180,
      idleTimeoutSec: 30,
    });
    ws.emit({ type: "inputTranscript", text: "移動中のメモを残したい" });
    ws.emit({ type: "outputTranscript", text: "承知しました。内容を教えてください。" });
  });
  await expect(stage).toHaveAttribute("data-live-state", "listening");

  // Simulate locking phone / switching apps (document.hidden -> true + visibilitychange).
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(stage).toBeHidden();
  await expect(dialog.locator(".hayate-answer")).toContainText("承知しました");
  const bgState = await page.evaluate(() => {
    const st = (window as unknown as {
      __liveTest: { sockets: Array<{ closed: boolean; sent: string[] }>; micStopped: number };
    }).__liveTest;
    return {
      wsClosed: st.sockets[0].closed,
      sentClose: st.sockets[0].sent.some((s) => s.includes('"close"')),
      micStopped: st.micStopped,
    };
  });
  expect(bgState).toEqual({ wsClosed: true, sentClose: true, micStopped: 1 });
});

// Wire the actual browser controller to the production relay and board tools. Only audio
// hardware, the Upgrade transport and the provider's sequence of calls are simulated.
interface TestLiveWindow {
  __liveTest: { audioStopped: number; sockets: { sent: string[]; emit(frame: unknown): void }[] };
}

for (const [id, name, preset, width] of [
  ["nagi","ナギ","Achernar",320],
  ["akane","アカネ","Zephyr",390],
  ["nagi","ナギ","Achernar",1280],
] as const) {
  test("相棒の声を再接続でも維持する " + width, async ({page}) => {
    await page.setViewportSize({width,height:844});
    await page.emulateMedia({reducedMotion:"reduce"});
    await seedDisplay(page,{companion:id,theme:width===320?"dark":"light",textSize:width===320?"largest":"standard"});
    await installLiveVoiceMocks(page);
    await enableLiveVoiceRoutes(page);
    const grants: Record<string,unknown>[]=[];
    page.on("request",r=>{if(r.url().endsWith("/api/tasks/live/session")) grants.push(r.postDataJSON());});
    await login(page, "voice-choice-"+width+"@example.test");
    const chat = await openHayate(page,false,name);
    await chat.locator(".hayate-live-trigger").click();
    const stage=chat.locator(".hayate-live-stage");
    const pill=stage.locator(".hayate-live-voice-pill");
    await expect(pill).toContainText(preset);
    await expect(pill).toContainText(name);
    expect(grants).toHaveLength(0);
    expect(await stage.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    const start=stage.locator("[data-live-start]");
    await expect(start).toBeInViewport();
    const bounds = (await start.boundingBox())!;
    expect(Math.min(bounds.width, bounds.height)).toBeGreaterThanOrEqual(44);
    if (process.env.TAKA_SCREENSHOTS) console.log("live-start",width,bounds.width,bounds.height);
    await capture(page,"voice-"+id+"-"+width);
    for (const attempt of [0,1]) {
      await (attempt===0?start:stage.locator("[data-live-retry]")).click();
      await page.waitForFunction(i=>(window as unknown as TestLiveWindow).__liveTest.sockets.length>i,attempt);
      expect(grants).toHaveLength(attempt+1);
      expect(grants[attempt]).toMatchObject({companion:id,consent:true});
      expect(grants[attempt]).not.toHaveProperty("voicePreset");
      await page.evaluate(i=>(window as unknown as TestLiveWindow).__liveTest.sockets[i].emit({type:"ready",workspace:true,maxDurationSec:180}),attempt);
      await expect(stage).toHaveAttribute("data-live-state","listening");
      await expect(pill).toContainText(preset);
      if (!attempt) {
        await page.evaluate(()=>(window as unknown as TestLiveWindow).__liveTest.sockets[0].emit({type:"closed",reason:"idle_timeout"}));
        await expect(stage).toHaveAttribute("data-live-state","ended");
      }
    }
    await stage.locator("[data-live-end]").click();
    await expect(stage).toBeHidden();
  });
}

async function workspaceSession(page: Page, name: string, width: number, draft = false) {
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installLiveVoiceMocks(page);
  await enableLiveVoiceRoutes(page);
  const fixture = await setup(page, name);
  const textPosts: unknown[] = [];
  await page.route("**/api/tasks/ask", async route => {
    textPosts.push(route.request().postDataJSON());
    await route.fulfill({ json: { answer: "履歴を確認しました" } });
  });
  await page.goto("/app");
  const chat = await openHayate(page, false);
  if (draft) {
    const file = await page.evaluate(() => document.createElement("canvas").toDataURL("image/png"));
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"), chat.getByRole("button", { name: "ファイルを添付", exact: true }).click(),
    ]);
    await chooser.setFiles({ name: "別件.png", mimeType: "image/png", buffer: Buffer.from(file.split(",")[1], "base64") });
    await expect(chat.locator(".hayate-attach-list")).toContainText("別件.png");
    await chat.locator(".ask-message textarea").fill("未送信の依頼");
  }
  await chat.locator(".hayate-live-trigger").click();
  const sessionRequest = page.waitForRequest(req => req.url().endsWith("/api/tasks/live/session"));
  await chat.locator("[data-live-start]").click();
  const body = (await sessionRequest).postDataJSON();
  expect(body.workspace).toBe(true);
  await page.waitForFunction(() => (window as unknown as TestLiveWindow).__liveTest.sockets.length === 1);
  const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite", { timeout: 5000 });
  const db = localDatabase(sqlite);
  const boardId = body.boardId;
  const userId = String(sqlite.prepare("SELECT owner_id FROM board WHERE id=?").get(boardId)!.owner_id);
  function peer() {
    const events = new EventTarget();
    const frames: Record<string, unknown>[] = [];
    const socket = Object.assign(events, {
      send(data: string) { frames.push(JSON.parse(data)); },
      close() {},
    });
    return {
      socket: socket as unknown as LiveSocket, frames,
      emit(frame: unknown) { events.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) })); },
    };
  }
  const client = peer(), upstream = peer();
  const bridge = bridgeLiveSession({
    client: client.socket, upstream: upstream.socket, model: liveGatewayModel,
    ticket: { bid: boardId, uid: userId, sid: "voice", cid: "hayate", vp: "Puck",
      workspace: true, gh: false, dur: 120, exp: Date.now() + 20000 },
    toolsProfile: withLiveWorkspace(selectHayateTools()),
    executeTool: (call, selection) => boardTools(db, { boardId, userId }, new Date(), "voice")(call, selection),
  });
  const drain = async () => {
    const outgoing = await page.evaluate(frames => {
      const ws = (window as unknown as TestLiveWindow).__liveTest.sockets[0];
      for (const frame of frames) ws.emit(frame);
      return ws.sent.splice(0);
    }, client.frames.splice(0));
    for (const text of outgoing) client.emit(JSON.parse(text));
    return outgoing.map(text => JSON.parse(text));
  };
  upstream.emit({ setupComplete: {} });
  await drain();
  const stage = chat.locator(".hayate-live-stage");
  await expect(stage).toHaveAttribute("data-live-state", "listening");
  let calls = 0;
  const call = async (question: string, name: string, args: object, spoken: string) => {
    await drain();
    upstream.emit({ serverContent: { inputTranscription: { text: question } } });
    const id = "call-" + ++calls;
    upstream.emit({ toolCall: { functionCalls: [{ name, args, id }] } });
    await expect.poll(() => upstream.frames.filter(f => f.toolResponse).length).toBe(calls);
    const frame = upstream.frames.at(-1)?.toolResponse as { functionResponses: { id: string; name: string; response: unknown }[] };
    expect(frame.functionResponses).toMatchObject([{ id, name }]);
    await drain();
    upstream.emit({ serverContent: { outputTranscription: { text: spoken }, turnComplete: true } });
    await drain();
    return frame.functionResponses[0].response;
  };
  return { ...fixture, chat, stage, drain, call, textPosts, upstream, async close() {
    bridge.close();
    sqlite.close();
    await page.unrouteAll({ behavior: "wait" });
  } };
}

test("新しい会話に切り替えると音声接続・マイクを止め添付を再送しない",async({page})=>{
  const session=await workspaceSession(page,"live-fresh-chat",320,true);
  const {chat,textPosts}=session;
  try {
    let message="";
    page.once("dialog",prompt=>{message=prompt.message();return prompt.accept();});
    await chat.getByRole("button",{name:"新しい会話を始める"}).click();
    expect(message).toContain("音声を停止");
    expect(message).toContain("下書き");
    const field=chat.locator(".ask-message textarea");
    await expect(field).toHaveValue("");
    await expect(field).not.toBeFocused();
    await expect(chat.locator(".hayate-attach-list")).toBeEmpty();
    expect(await page.evaluate(()=>{
      const state=(window as unknown as {__liveTest:{sockets:{closed:boolean}[];micStopped:number}}).__liveTest;
      return [state.sockets[0].closed,state.micStopped];
    })).toEqual([true,1]);
    expect(textPosts).toEqual([]);
    await field.fill("次の相談");
    await field.press("Control+Enter");
    await expect(chat.locator(".hayate-answer")).toContainText("履歴を確認しました");
    expect(textPosts).toHaveLength(1);
    expect(textPosts[0]).not.toHaveProperty("images");
    expect(textPosts[0]).not.toHaveProperty("history");
  } finally {await session.close();}
});

for (const width of [390, 1280]) {
  test("Liveの検索、選択、返信案、本人の保存、再検索と文字への引き継ぎ " + width, async ({ page }) => {
    const session = await workspaceSession(page, "workspace-live-" + width, width);
    const { api, chat, stage, drain, call, textPosts } = session;
    try {
      const id = await session.ask("公開前の内容を確認");
      const answer = chat.locator(".hayate-answer");
      const summary = await call("判断待ちを見せて", "aggregate_tasks", { group: "判断待ち" }, "確認が必要な仕事は1件です。");
      expect(summary).toMatchObject({ total: 1 });
      expect(JSON.stringify(summary)).not.toContain(id);
      await expect(answer).toContainText("確認が必要な仕事は1件です。");
      await answer.locator(".hayate-result").click();
      const panel = chat.locator(".hayate-workspace[open]");
      await expect(panel).toContainText("この内容で公開してもよいですか？");
      await panel.getByText("チャットに戻る").click();
      await expect(chat.locator(".hayate-context-dock")).toContainText("公開前の内容を確認");
      expect(await drain()).toContainEqual({ type: "selection", taskIds: [id] });
      const detail = await call("これはどんな質問？", "get_task", { number: 1 }, "公開してよいか聞いています。");
      expect(JSON.stringify(detail)).toContain("この内容で公開してもよいですか？");
      await expect(answer.locator(".hayate-result")).toHaveCount(1);
      await capture(page, "live-detail-" + width);
      const ack = await call("公開は明日と伝えて", "propose_action", { action: "reply", message: "明日公開してください" }, "返信案を確認してください。");
      expect(ack).toEqual({ displayed: true, requiresUserConfirmation: true, numbers: [1] });
      await expect(answer.locator(".hayate-action-proposal")).toBeVisible();
      await capture(page, "live-proposal-" + width);
      await answer.locator(".hayate-action-proposal").click();
      const form = page.locator(".hayate-action-dialog[open]");
      await expect(form.locator("textarea")).toHaveValue("明日公開してください");
      expect((await api("/" + id)).latestKind).toBe("question");
      await form.locator("textarea").fill("あす午前に公開してください");
      await form.getByText("この内容で返信").click();
      await expect(answer).toContainText("保存済み");
      const messages = await drain();
      expect(messages).toContainEqual({ type: "text", text: "画面での操作結果：#1 質問に返信・保存済み" });
      expect(JSON.stringify(messages)).not.toContain("あす午前");
      expect((await api("/" + id)).events.at(-1)).toMatchObject({ kind: "reply", body: "あす午前に公開してください" });
      expect(await call("残っている？", "search_tasks", { group: "判断待ち" }, "残りは0件です。")).toMatchObject({ total: 0 });
      await chat.locator(".hayate-context-dock .hayate-ctx-remove").click();
      expect(await drain()).toContainEqual({ type: "selection", taskIds: [] });
      await stage.locator("[data-live-end]").click();
      expect(textPosts).toHaveLength(0);
      const field = chat.locator(".ask-message textarea");
      await field.fill("直前のやりとりを教えて");
      await field.press("Control+Enter");
      await expect(answer).toHaveText("履歴を確認しました");
      expect(textPosts[0]).toMatchObject({ history: [
        { question: "判断待ちを見せて", answer: expect.stringContaining("確認が必要な仕事は1件です。") },
        { question: "これはどんな質問？" }, { question: "公開は明日と伝えて", answer: expect.stringContaining("保存済み") },
        { question: "残っている？", answer: expect.stringContaining("残りは0件です。") },
      ] });
    } finally { await session.close(); }
  });
}

test("Liveの選択肢を同じ通話へ返し、予定表と作成案を表示して本人の確定後だけ登録する", async ({ page }) => {
  const session = await workspaceSession(page, "live-followup", 390, true);
  const { chat, stage, call, drain, textPosts, api, upstream } = session;
  const uploads: string[] = [];
  page.on("request", r => { if (r.method() === "POST" && r.url().endsWith("/attachments")) uploads.push(r.url()); });
  try {
    await call("どちらを見よう", "ask_user", { question: "何を確認しますか？", options: ["予定表", "成果物"] }, "どちらにしますか？");
    await chat.locator(".hayate-options").getByText("予定表").click();
    expect(await drain()).toContainEqual({ type: "text", text: "予定表" });
    expect(upstream.frames.at(-1)).toEqual({ realtimeInput: { text: "予定表" } });
    await call("", "show_calendar", { date: "2027-02-02" }, "2月2日の予定表を出しました。");
    await expect(chat.locator(".hayate-calendar")).toContainText("2027/02/02");
    await capture(page, "live-calendar");
    await call("会場の確保をお願い", "propose_task", { title: "会場の確保", description: "空きを調べる" }, "確認をお願いします。");
    await openProposal(chat);
    expect((await api("")).tasks).toHaveLength(0);
    await chat.getByRole("button", { name: "タスクを作成", exact: true }).click();
    await expect(chat.locator("[data-outcome=created]")).toBeVisible();
    expect((await api("")).tasks).toHaveLength(1);
    expect(JSON.stringify(await drain())).toContain("タスクを作成しました");
    expect(textPosts).toHaveLength(0);
    expect(uploads).toHaveLength(0);
    expect(JSON.stringify(upstream.frames)).not.toContain("未送信の依頼");
    await stage.locator("[data-live-end]").click();
    await expect(chat.locator(".ask-message textarea")).toHaveValue("未送信の依頼");
    await expect(chat.locator(".hayate-attach-list")).toContainText("別件.png");
  } finally { await session.close(); }
});

test("Liveで2件作成後、日付の照会から指定した1件だけ編集案を確認して確定できる", async ({ page }) => {
  const session = await workspaceSession(page, "live-edit-plan", 390);
  const { chat, call, drain, api } = session;
  try {
    for (const title of ["会場に連絡", "受付に連絡"]) {
      await call(title, "propose_task", { title, description: "開場時刻を伝える。",
        ...(title === "会場に連絡" && { startAt: "2030-01-01", dueOn: "2030-01-01" }) }, "作成案を出しました。");
      await openProposal(chat);
      await chat.getByRole("button", { name: "タスクを作成", exact: true }).click();
      await expect(chat.locator(".hayate-answer [data-outcome=created]")).toBeVisible();
    }
    const answer = chat.locator(".hayate-answer");
    const tasks = (await api("")).tasks;
    const first = tasks.find((t: { title: string }) => t.title === "会場に連絡");
    const second = tasks.find((t: { title: string }) => t.title === "受付に連絡");
    await call("受付のタスクは日付が入ってない？", "get_task", { number: 2 }, "開始と期限が未設定です。");
    await expect(answer.locator(".hayate-result")).toContainText("開始 未設定 ・ 期限 未設定");
    await capture(page, "live-plan-status-390");
    await answer.getByRole("button", { name: "日付・依頼を編集" }).click();
    const editor = page.locator("#request-editor[open]");
    await expect(editor.locator("[name=title]")).toHaveValue(second.title);
    await editor.getByText("キャンセル").click();
    const ack = await call("受付の方だけ開始と期限を1月2日にして", "propose_action",
      { action: "edit", number: 2, startAt: "2030-01-02", dueOn: "2030-01-02" }, "編集案を確認してください。");
    expect(ack).toEqual({ displayed: true, requiresUserConfirmation: true, numbers: [2] });
    await expect(answer).toContainText("#2 受付に連絡");
    await capture(page, "live-plan-proposal-390");
    await answer.getByRole("button", { name: "編集案を確認" }).click();
    await expect(editor.locator("[name=startTime]")).toHaveValue("00:00");
    await expect(editor.locator("[name=dueOn]")).toHaveValue("2030-01-02");
    expect((await api("/" + second.id)).dueOn).toBeNull();
    await capture(page, "live-plan-confirm-390");
    await editor.getByRole("button", { name: "変更を確定" }).click();
    await expect(answer).toContainText("変更を保存しました");
    expect(await drain()).toContainEqual({ type: "text", text: "画面での操作結果：#2 の変更を保存しました" });
    expect(await api("/" + second.id)).toMatchObject({ startAt: "2030-01-01T15:00:00.000Z", dueOn: "2030-01-02" });
    expect(await api("/" + first.id)).toMatchObject({ startAt: "2029-12-31T15:00:00.000Z", dueOn: "2030-01-01" });
    expect((await api("")).tasks).toHaveLength(2);
  } finally { await session.close(); }
});

test("Liveの確定案内が分割されても提案なしなら音声を止め、次の発話では再生を戻す", async ({ page }) => {
  const session = await workspaceSession(page, "live-confirmation-guard", 390);
  const { chat, stage } = session;
  try {
    const stopped = await page.evaluate(() => {
      const state = (window as unknown as TestLiveWindow).__liveTest;
      const ws = state.sockets[0];
      ws.emit({ type:"inputTranscript", text:"期限を変更して" });
      ws.emit({ type:"audio", data:"AAAAAA==" });
      ws.emit({ type:"outputTranscript", text:"画面から確" });
      ws.emit({ type:"outputTranscript", text:"定をお願いします。" });
      return state.audioStopped;
    });
    expect(stopped).toBeGreaterThan(0);
    await expect(stage.locator("[data-live-output]")).toContainText("変更案はありません");
    await page.evaluate(() => (window as unknown as TestLiveWindow).__liveTest.sockets[0].emit({ type:"turnComplete" }));
    await expect(chat.locator(".hayate-answer")).toContainText("対象と変更内容を指定");
    await page.evaluate(() => (window as unknown as TestLiveWindow).__liveTest.sockets[0].emit({ type:"audio", data:"AAAAAA==" }));
    await expect(stage).toHaveAttribute("data-live-state", "speaking");
  } finally { await session.close(); }
});

test("Liveで2件の照会だけなら確定案内を出さず各タスクの日付から編集できる", async ({ page }) => {
  const session = await workspaceSession(page, "live-lookup-only", 390);
  const { chat, call, api } = session;
  try {
    for (const title of ["会場に連絡", "受付に連絡"]) {
      await call(title, "propose_task", { title, description:"開場時刻を伝える。",
        ...(title === "会場に連絡" && { startAt:"2030-01-01", dueOn:"2030-01-01" }) }, "作成案です。");
      await openProposal(chat);
      await chat.getByRole("button", { name:"タスクを作成", exact:true }).click();
      await expect(chat.locator(".hayate-answer [data-outcome=created]")).toBeVisible();
    }
    const answer = chat.locator(".hayate-answer");
    await call("受付のほうも日付入ってない？", "get_selected_tasks", {}, "1月1日に調整します。画面から確定をお願いします。");
    await expect(answer.locator(".hayate-result-dates")).toHaveCount(2);
    await expect(answer).toContainText("開始 2030/01/01 00:00 ・ 期限 2030/01/01");
    await expect(answer).toContainText("開始 未設定 ・ 期限 未設定");
    await expect(answer).not.toContainText("画面から確定");
    await expect(answer).toContainText("変更案はありません");
    await expect(answer.locator(".hayate-edit-lookup")).toHaveCount(2);
    await expect(answer.locator(".hayate-no-proposal")).toBeInViewport({ ratio:1 });
    await expect(answer.locator(".hayate-edit-lookup").last()).toBeInViewport({ ratio:1 });
    await capture(page, "live-lookup-only-390");
    await answer.getByRole("button", { name:"#2 日付・依頼を編集" }).click();
    const editor = page.locator("#request-editor[open]");
    await expect(editor.locator("[name=title]")).toHaveValue("受付に連絡");
    await editor.getByText("キャンセル").click();
    const manual = await call("受付を編集", "propose_action", { action:"edit", number:2 }, "確定してください。");
    expect(manual).toMatchObject({ displayed:true, requiresUserConfirmation:false });
    await expect(answer).not.toContainText("確定してください");
    await answer.getByRole("button", { name:"日付・依頼を編集" }).click();
    await editor.locator("[name=dueOn]").fill("2030-01-04");
    await editor.getByRole("button", { name:"変更を確定" }).click();
    await expect(answer).toContainText("変更を保存しました");
    const { tasks } = await api("");
    expect(tasks).toContainEqual(expect.objectContaining({ title:"受付に連絡", dueOn:"2030-01-04" }));
    expect(tasks).toContainEqual(expect.objectContaining({ title:"会場に連絡", dueOn:"2030-01-01" }));
  } finally { await session.close(); }
});

test("Liveで長文を編集してもAIに見えていない末尾を残し、確定前に原文と比較できる", async ({ page }) => {
  const session = await workspaceSession(page, "live-long-description", 1280);
  const { chat, call, api } = session;
  try {
    const tail = "最終条件を必ず維持する";
    const original = "来場者に開場時刻と受付場所を案内する。\n\n" +
      "当日の準備\n・案内表示を正面入口に設置する。\n・受付で配布する資料をそろえる。\n\n".repeat(40) + tail;
    await call("受付に連絡", "propose_task", { title:"受付に連絡", description:original }, "作成案です。");
    await openProposal(chat);
    await chat.getByRole("button", { name:"タスクを作成", exact:true }).click();
    await expect(chat.locator(".hayate-answer [data-outcome=created]")).toBeVisible();
    const [task] = (await api("")).tasks;
    const detail = await call("作業内容を教えて", "get_task", { number:1 }, "確認しました。") as { task: { description:string } };
    expect(detail.task.description).toHaveLength(1600);
    await call("冒頭に要確認と追加", "propose_action", { action:"edit", description:"要確認。" + detail.task.description }, "編集案を確認してください。");
    const answer = chat.locator(".hayate-answer");
    await expect(answer).toContainText("編集案を確認してください。");
    await answer.getByRole("button", { name:"編集案を確認" }).click();
    const editor = page.locator("#request-editor[open]");
    await expect(editor.locator("[name=description]")).toHaveValue("要確認。" + original);
    await editor.getByText("変更前の作業内容", { exact:false }).click();
    await expect(editor.locator(".request-original-description")).toContainText(tail);
    await capture(page, "long-edit-1280");
    expect((await api("/" + task.id)).description).toBe(original);
    await editor.getByRole("button", { name:"変更を確定" }).click();
    await expect(answer).toContainText("変更を保存しました");
    expect((await api("/" + task.id)).description).toBe("要確認。" + original);
  } finally { await session.close(); }
});

test("Liveで質問候補を確認して送信し、選択確認と一括操作案を同じ発話にまとめて表示する", async ({ page }) => {
  const session = await workspaceSession(page, "live-bulk", 390);
  const { chat, stage, api, agent, drain, call, upstream } = session;
  try {
    const tasks = [await api("", { title: "原稿を確認" }, 201), await api("", { title: "図版を用意" }, 201)];
    await call("一覧を見せて", "search_tasks", {}, "仕事は2件です。");
    const answer = chat.locator(".hayate-answer");
    const suggest = answer.getByText("担当を相談", { exact: true });
    await suggest.click();
    const draft = stage.locator("[data-live-draft]");
    await expect(draft).toContainText("割り振り");
    await draft.locator("[data-live-cancel]").click();
    await expect(draft).toBeHidden();
    expect(await drain()).toHaveLength(0);
    await suggest.click();
    await draft.locator("[data-live-send]").click();
    expect(await drain()).toEqual([{ type: "text", text: expect.stringContaining("割り振り") }]);
    upstream.emit({ serverContent: { outputTranscription: { text: "対象を選んでください。" }, turnComplete: true } });
    await drain();
    await call("その一覧をもう一度", "search_tasks", {}, "選べます。");
    for (const n of [1, 2]) await answer.getByRole("button", { name: "タスク #" + n + " をチャットに追加" }).click();
    expect((await drain()).at(-1)).toEqual({ type: "selection", taskIds: [tasks[1].id, tasks[0].id] });
    upstream.emit({ toolCall: { functionCalls: [
      { id: "picked", name: "get_selected_tasks", args: {} },
      { id: "change", name: "propose_bulk", args: { action: "assign", agent: "Codex" } },
    ] } });
    await expect.poll(() => upstream.frames.filter(f => f.toolResponse).length).toBe(3);
    expect(upstream.frames.at(-1)).toMatchObject({ toolResponse: { functionResponses: [
      { id: "picked", name: "get_selected_tasks", response: { total: 2 } },
      { id: "change", name: "propose_bulk", response: { numbers: [2, 1], requiresUserConfirmation: true } },
    ] } });
    await drain();
    upstream.emit({ serverContent: { inputTranscription: { text: "この2件はCodexに" },
      outputTranscription: { text: "担当の変更案を出しました。" }, turnComplete: true } });
    await drain();
    await expect(chat.locator("section > .hayate-chat-prompt")).toContainText("この2件はCodexに");
    await expect(chat.locator(".hayate-chat-history .hayate-chat-prompt").first()).toHaveText("一覧を見せて");
    await expect(answer.locator(".hayate-live-result")).toHaveCount(2);
    await expect(answer.locator(".hayate-live-summary")).toHaveText("担当の変更案を出しました。");
    await expect(answer.locator(".hayate-action-proposal")).toBeVisible();
    await capture(page, "live-bulk");
    await answer.locator(".hayate-action-proposal").click();
    const box = page.locator(".hayate-bulk-dialog[open]");
    for (const t of tasks) expect((await api("/" + t.id)).assignedAgentId).toBeFalsy();
    await box.getByRole("button", { name: "2件の担当を変更" }).click();
    await expect(box).toContainText("2件中2件を保存");
    for (const t of tasks) expect((await api("/" + t.id)).assignedAgentId).toBe(agent.id);
    expect(await drain()).toContainEqual({ type: "text", text: expect.stringContaining("2/2件を保存") });
  } finally { await session.close(); }
});

test("チャット起動・送信データ案内・音声会話確認から Gemini 表記を排除し、音声会話の初回同意後は再読み込みしても確認カードを出さない", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.249" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installLiveVoiceMocks(page);
  await enableLiveVoiceRoutes(page);
  await login(page, "chat-gemini-hidden@example.test");
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.removeItem("taka.liveVoiceConsent.v1");
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" }));
  });
  await page.goto("/app?chat-gemini-light#todo");
  await expect(page.locator("#mobile-sky")).not.toHaveAttribute("data-light", "night");

  // 1) モバイル・ライト：チャット起動と左上「送信データについて」パネル（Gemini 表記なし）
  await page.evaluate(() => (window as unknown as { openHayate(): void }).openHayate());
  const dialog = page.locator(".hayate-ask[open]");
  await expect(dialog).toBeVisible();
  const infoBtn = dialog.getByLabel("送信データについて", { exact: true });
  await expect(infoBtn).toBeVisible();
  const infoPanel = dialog.locator(".ask-data-info-panel");
  await expect(infoPanel).toBeHidden();
  await infoBtn.click();
  await expect(infoPanel).toBeVisible();
  await expect(infoPanel).toContainText("相棒 AI での回答生成のために送信します");
  await expect(infoPanel).not.toContainText(/Gemini|Cloudflare/i);
  await capture(page, "chat-info-light-390");
  await infoBtn.click();
  await expect(infoPanel).toBeHidden();

  // 2) 初回音声会話起動：確認カードに Gemini 表記なし・キャンセル時は同意を保存しない
  const trigger = dialog.locator(".hayate-live-trigger");
  await expect(trigger).toBeVisible();
  await trigger.click();
  const stage = dialog.locator(".hayate-live-stage");
  await expect(stage).toHaveAttribute("data-live-state", "confirm");
  const disclosure = stage.locator(".hayate-live-disclosure");
  await expect(disclosure).toContainText("相棒 AI とのリアルタイム音声会話のために送信します");
  await expect(disclosure).toContainText("1回あたり最大3分（今月の残り 3分 / 3分）");
  await expect(disclosure).not.toContainText(/Gemini|Cloudflare/i);
  await capture(page, "live-confirm-no-gemini-390");

  await stage.getByRole("button", { name: "文字入力に戻る" }).click();
  await expect(stage).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("taka.liveVoiceConsent.v1"))).toBeNull();

  // キャンセル後の再起動では確認カードが再表示される
  await trigger.click();
  await expect(stage).toHaveAttribute("data-live-state", "confirm");

  // 3) 同意して開始 → localStorage に永続化
  await stage.getByRole("button", { name: "音声会話を開始" }).click();
  await page.waitForFunction(() => {
    const st = (window as unknown as { __liveTest?: { sockets: unknown[] } }).__liveTest;
    return Boolean(st && st.sockets.length === 1);
  });
  expect(await page.evaluate(() => localStorage.getItem("taka.liveVoiceConsent.v1"))).toBe("1");
  await page.evaluate(() => {
    const ws = (window as unknown as { __liveTest: { sockets: Array<{ emit(m: unknown): void }> } }).__liveTest
      .sockets[0];
    ws.emit({
      type: "ready",
      sessionId: "live-consent-1",
      companion: { id: "hayate", name: "ハヤテ", voicePreset: "Puck", voiceLabel: "爽やかでハキハキ" },
      outputSampleRate: 24000,
      maxDurationSec: 60,
      idleTimeoutSec: 30,
    });
  });
  await expect(stage).toHaveAttribute("data-live-state", "listening");
  await stage.locator("[data-live-end]").click();
  await expect(stage).toBeHidden();

  // 4) モバイル・ダーク＋セッションリセット＆リロード後：確認カードなしで即時接続
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark" }));
  });
  await page.reload();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await page.evaluate(() => (window as unknown as { openHayate(): void }).openHayate());
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("送信データについて", { exact: true }).click();
  await expect(dialog.locator(".ask-data-info-panel")).not.toContainText(/Gemini|Cloudflare/i);
  await capture(page, "chat-info-dark-390");
  await dialog.getByLabel("送信データについて", { exact: true }).click();

  await dialog.locator(".hayate-live-trigger").click();
  await expect(stage).not.toHaveAttribute("data-live-state", "confirm");
  await page.waitForFunction(() => {
    const st = (window as unknown as { __liveTest?: { sockets: unknown[] } }).__liveTest;
    return Boolean(st && st.sockets.length === 1);
  });
  await page.evaluate(() => {
    const ws = (window as unknown as { __liveTest: { sockets: Array<{ emit(m: unknown): void }> } }).__liveTest
      .sockets[0];
    ws.emit({
      type: "ready",
      sessionId: "live-consent-2",
      companion: { id: "hayate", name: "ハヤテ", voicePreset: "Puck", voiceLabel: "爽やかでハキハキ" },
      outputSampleRate: 24000,
      maxDurationSec: 60,
      idleTimeoutSec: 30,
    });
  });
  await expect(stage).toHaveAttribute("data-live-state", "listening");
  await capture(page, "live-direct-dark-390");
  await stage.locator("[data-live-end]").click();
  await dialog.getByRole("button", { name: "閉じる" }).click();

  // 5) PC 1280px でも確認カードなしで即時接続＆送信データ案内に Gemini 表記なし
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" }));
  });
  await page.reload();
  await page.locator("#ask-hayate").click();
  await expect(dialog).toBeVisible();
  await dialog.locator(".hayate-live-trigger").click();
  await expect(stage).not.toHaveAttribute("data-live-state", "confirm");
  await page.waitForFunction(() => {
    const st = (window as unknown as { __liveTest?: { sockets: unknown[] } }).__liveTest;
    return Boolean(st && st.sockets.length === 1);
  });
  await page.evaluate(() => {
    const ws = (window as unknown as { __liveTest: { sockets: Array<{ emit(m: unknown): void }> } }).__liveTest
      .sockets[0];
    ws.emit({
      type: "ready",
      sessionId: "live-consent-3",
      companion: { id: "hayate", name: "ハヤテ", voicePreset: "Puck", voiceLabel: "爽やかでハキハキ" },
      outputSampleRate: 24000,
      maxDurationSec: 60,
      idleTimeoutSec: 30,
    });
  });
  await expect(stage).toHaveAttribute("data-live-state", "listening");
  await capture(page, "live-direct-pc-1280");
});

test("Liveで詳細を開き、拒否の確定結果だけを同じ通話とチャットへ返す", async ({ page }) => {
  const session = await workspaceSession(page, "live-task-dialog", 390);
  const { api, chat, call, drain, stage, textPosts } = session;
  try {
    const { id } = await api("", { title: "イベントの参加者に案内を送る" }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
    await api("/" + id + "/questions", { version: 1, questionType: "permission", message: "案内を一斉送信してよいですか？" });
    const shown = await call("1番を開いて", "show_task", { number: 1 }, "1番の詳細を表示しました。");
    expect(shown).toEqual({ displayed: true, number: 1 });
    const panel = chat.locator(".hayate-task-dialog:modal");
    await panel.getByText("許可・拒否").click();
    const form = page.locator(".hayate-action-dialog[open]");
    await form.getByText("拒否", { exact: true }).click();
    await form.locator("textarea").fill("このメモは送らない");
    expect((await drain()).filter(f => f.type === "text")).toHaveLength(0);
    await form.getByText("この内容で返信").click();
    await expect(chat.locator(".hayate-decision strong")).toHaveText("実行を拒否しました");
    expect((await drain()).filter(f => f.type === "text")).toEqual([{ type: "text", text: "画面での操作結果：#1 実行を拒否しました。" }]);
    expect((await api("/" + id)).events.at(-1).permissionDecision).toBe("deny");
    await stage.locator("[data-live-end]").click();
    await expect(chat.locator(".hayate-result")).toContainText("再開待ち");
    const field = chat.locator(".ask-message textarea");
    await field.fill("どうなった？");
    await field.press("Control+Enter");
    await expect(chat.locator(".hayate-answer")).toHaveText("履歴を確認しました");
    expect(textPosts).toHaveLength(1);
    expect(JSON.stringify(textPosts)).not.toContain("このメモは送らない");
    expect(textPosts[0]).toMatchObject({ history: [{ question: "1番を開いて" }, { answer: "#1 実行を拒否しました。" }] });
  } finally { await session.close(); }
});

test("音声の割り込み後も直前の相談と回答を分けて文字の作成依頼へ引き継ぐ", async ({page}) => {
  const session = await workspaceSession(page,"spoken-followup",390);
  const { chat, stage, drain, textPosts, upstream } = session;
  try {
    const question = "展示の行列を減らすには？";
    const answer = "予約の時間帯を分けるとよさそうです。";
    upstream.emit({serverContent:{inputTranscription:{text:"前の話"},outputTranscription:{text:"途中の返答"}}});
    upstream.emit({serverContent:{interrupted:true}});
    upstream.emit({serverContent:{inputTranscription:{text:question},outputTranscription:{text:answer},turnComplete:true}});
    await drain();
    await stage.locator("[data-live-end]").click();
    expect(textPosts).toHaveLength(0);
    const field = chat.locator(".ask-message textarea");
    await field.fill("タスクを作成して");
    await field.press("Control+Enter");
    await expect(chat.locator(".hayate-answer")).toHaveText("履歴を確認しました");
    expect(textPosts).toEqual([expect.objectContaining({
      question:"タスクを作成して",history:[{question:"前の話",answer:"途中の返答"},{question,answer}],
    })]);
  } finally { await session.close(); }
});
