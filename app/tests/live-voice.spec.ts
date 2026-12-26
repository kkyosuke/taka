import { expect, test, type Page } from "@playwright/test";
import { login } from "./task-client";

const evidenceDir = "../docs/pr-evidence/live-voice";
const captureEvidence = process.env.CAPTURE_PR_EVIDENCE === "1";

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

async function enableLiveVoiceRoutes(
  page: Page,
  options: {
    liveVoicePolicy?: { maxDurationSec: number; aiCallCost: number };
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
    const presets: Record<string, { name: string; voicePreset: string; voiceLabel: string }> = {
      hayate: { name: "ハヤテ", voicePreset: "Puck", voiceLabel: "爽やかでハキハキ" },
      nagi: { name: "ナギ", voicePreset: "Charon", voiceLabel: "穏やかで落ち着いた声" },
      akane: { name: "アカネ", voicePreset: "Aoede", voiceLabel: "明るく軽やかな声" },
    };
    const cid = String(body.companion ?? "hayate");
    const chosen = presets[cid] ?? presets.hayate;
    const maxDurationSec = options.liveVoicePolicy?.maxDurationSec ?? 60;
    const aiCallCost = options.liveVoicePolicy?.aiCallCost ?? 2;
    await route.fulfill({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        sessionId: "live-session-e2e",
        ticket: "e2e-ticket-token",
        wsPath: "/api/tasks/live",
        companion: { id: cid, ...chosen },
        maxDurationSec,
        idleTimeoutSec: 30,
        aiCallCost,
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
  await login(page, "live-voice-mobile@example.test");
  await page.evaluate(() => sessionStorage.clear());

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
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
  });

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
  await expect(stage).toBeVisible({ timeout: 3000 });
  await expect(stage).toHaveAttribute("data-live-state", "confirm");
  await expect(stage.locator(".hayate-live-disclosure")).toContainText("最大1分（AI利用枠 2回分消費）");
  if (captureEvidence) {
    await page.screenshot({ path: "../docs/pr-evidence/live-plan-voice-budget/confirm-free-mobile-390.png" });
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
    liveVoicePolicy: { maxDurationSec: 120, aiCallCost: 2 },
    sessionHandler: (body) => {
      if (failMode === "plan_limit") {
        return {
          status: 429,
          json: {
            error: "今月の相棒 AI の利用上限に達しました。",
            code: "AI_PLAN_LIMIT",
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
      const cid = String(body.companion ?? "hayate");
      const meta = cid === "nagi"
        ? { name: "ナギ", voicePreset: "Charon", voiceLabel: "穏やかで落ち着いた声" }
        : cid === "akane"
          ? { name: "アカネ", voicePreset: "Aoede", voiceLabel: "明るく軽やかな声" }
          : { name: "ハヤテ", voicePreset: "Puck", voiceLabel: "爽やかでハキハキ" };
      return {
        status: 200,
        json: {
          sessionId: "live-pc-e2e",
          ticket: "e2e-pc-ticket",
          wsPath: "/api/tasks/live",
          companion: { id: cid, ...meta },
          maxDurationSec: 120,
          idleTimeoutSec: 30,
          aiCallCost: 2,
        },
      };
    },
  });
  await login(page, "live-voice-desktop@example.test");
  await page.evaluate(() => sessionStorage.clear());

  // 1) Desktop launch from header live voice button.
  await page.locator("#ask-hayate").click();
  const dialog = page.locator(".hayate-ask[open]");
  await expect(dialog).toBeVisible();
  const trigger = dialog.locator(".hayate-live-trigger");
  await expect(trigger).toBeVisible();
  await trigger.click();

  const stage = dialog.locator(".hayate-live-stage");
  await expect(stage).toHaveAttribute("data-live-state", "confirm");
  await expect(stage.locator(".hayate-live-disclosure")).toContainText("最大2分（AI利用枠 2回分消費）");
  if (captureEvidence) {
    await page.screenshot({ path: "../docs/pr-evidence/live-plan-voice-budget/confirm-pro-desktop-1280.png" });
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

  // Preview speech synthesis for Hayate.
  await voiceCard.locator("[data-voice-preview]").click();
  await expect(voiceCard.locator("[data-voice-status]")).toContainText("ハヤテ（爽やかでハキハキ）のイメージを試聴中");
  const spoken = await page.evaluate(
    () => (window as unknown as { __liveTest: { spokenUtterances: Array<{ lang: string; text: string }> } }).__liveTest
      .spokenUtterances,
  );
  expect(spoken.at(-1)?.lang).toBe("ja-JP");
  expect(spoken.at(-1)?.text).toContain("ハヤテです");

  // Switch to Nagi -> voice card updates to Charon.
  const nextCompanion = page.getByRole("group", { name: "相棒キャラクター" }).getByRole("button", { name: "次のキャラクター" });
  await nextCompanion.click();
  await expect(voiceCard.locator("[data-voice-title]")).toHaveText("ナギの声");
  await expect(voiceCard.locator("[data-voice-preset]")).toContainText("穏やかで落ち着いた声 · Charon");
  if (captureEvidence) {
    await page.screenshot({ path: `${evidenceDir}/companion-voice-settings-390.png` });
  }

  // Switch to Akane -> voice card updates to Aoede.
  await nextCompanion.click();
  await expect(voiceCard.locator("[data-voice-title]")).toHaveText("アカネの声");
  await expect(voiceCard.locator("[data-voice-preset]")).toContainText("明るく軽やかな声 · Aoede");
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
