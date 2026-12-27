import { stubHayate, confirmAsk } from "./hayate-provider";
import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { openHayate, openHayateShortcut, openProposal } from "./hayate-quick";
import { seedDisplay, setDarkMode } from "./contrast";
import { mkdirSync } from "node:fs";
import path from "node:path";

test.beforeEach(async ({page}) => { await stubHayate(page); });

test("音声を追記し、返信と依頼は送信前に編集できる", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { SpeechRecognition: class {
      start() {
        const r = this as unknown as { onresult: (e: object) => void; onend: () => void };
        r.onresult({ resultIndex: 0, results: [[{ transcript: "公開します" }]] });
        r.onend();
      }
    } });
  });
  const { ask } = await setup(page, "voice");
  await ask("新着情報の確認");
  await page.goto("/app");
  page.on("dialog", d => d.accept());
  await page.locator("#cards textarea").fill("明日");
  await page.locator("#cards .voice-button").click();
  await expect(page.locator("#cards textarea")).toHaveValue("明日公開します");
  await capture(page, "voice");
  await page.locator("#mobile-new-request").click();
  await page.locator("#create-editor .voice-button:visible").click();
  await expect(page.locator('#create-editor [name=description]')).toHaveValue("公開します");
  const hayate = await openHayate(page, false);
  await hayate.getByRole("button", { name: "音声入力" }).click();
  await expect(hayate.getByRole("textbox")).toHaveValue("公開します");
  await hayate.getByRole("textbox").fill("公開前にリンクを確認して");
  await hayate.getByRole("textbox").press("Control+Enter");
  await confirmAsk(hayate);
  await openProposal(hayate);
  await expect(hayate.getByRole("button", { name: "タスクを作成" })).toBeVisible();
});

test("マイクの停止と開始失敗で操作名が戻り、キーボード入力は失われない", async ({ page }) => {
  await setup(page, "voice-retry", { open: true });
  await page.locator("#mobile-new-request").click();
  const editor = page.locator("#create-editor");
  const requestText = editor.getByRole("textbox", { name: /やりたいこと|作業内容/ });
  const mic = editor.getByRole("button", { name: "音声入力" });
  const stop = editor.getByRole("button", { name: "停止", exact: true });
  await requestText.fill("カレンダーを追加する");
  await page.evaluate(() => {
    let attempt = 0;
    Object.assign(window, { SpeechRecognition: class {
      onend?: () => void;
      start() {
        if (attempt++ === 1) throw new Error("service unavailable");
      }
      stop() { this.onend?.(); }
    } });
  });
  const alerts: string[] = [];
  page.on("dialog", async dialog => {
    if (dialog.type() === "alert") alerts.push(dialog.message());
    await dialog.accept();
  });
  await mic.press("Enter");
  await expect(stop).toHaveAttribute("title", "音声入力を停止");
  await expect(stop.locator("svg")).toBeVisible();
  await capture(page, "voice-active");
  await stop.press("Enter");
  await mic.press("Enter");
  await expect(mic).toBeVisible();
  expect(alerts).toEqual(["マイクを開始できません。文字で入力してください。"]);
  await expect(requestText).toHaveValue("カレンダーを追加する");
  await mic.click();
  await stop.click();
  await expect(mic).toHaveText("");
  await expect(requestText).toHaveValue("カレンダーを追加する");

  await openHayateShortcut(page);
  const ask = page.locator(".hayate-ask");
  const askMic = ask.getByRole("button", { name: "音声入力" });
  await expect(askMic).toBeVisible();
  await expect(askMic.locator("svg")).toHaveCount(0);
  const mask = () => ask.locator(".voice-button").evaluate(el =>
    getComputedStyle(el, "::before").maskImage);
  expect(await mask()).toContain("ask-mic.svg");
  const before = await askMic.boundingBox();
  await askMic.click();
  const askStop = ask.getByRole("button", { name: "停止", exact: true });
  await expect(askStop).toBeVisible();
  expect(await mask()).toBe("none");
  expect(await askStop.boundingBox()).toEqual(before);
  await askStop.click();
  await expect(askMic).toBeVisible();
  expect(await mask()).toContain("ask-mic.svg");
});

test("音声入力の確認ダイアログは初回同意後に毎回表示されず、キャンセル時は保存せず再確認する", async ({ page }) => {
  const evidenceDir = process.env.CAPTURE_EVIDENCE === "1"
    ? path.resolve("..", "docs", "pr-evidence", "voice-confirm-dialog-once")
    : null;
  if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });

  await page.addInitScript(() => {
    const phrases = [
      "今日の確認待ちを教えて",
      "優先度が高いものから",
      "トップ画面の余白を広げる",
      "再読み込み後も確認なしで入力",
      "ダークモードでも確認なしで入力",
      "PCモーダルでも確認なしで入力",
    ];
    Object.assign(window, {
      SpeechRecognition: class {
        onresult?: (e: object) => void;
        onend?: () => void;
        start() {
          const seq = Number(sessionStorage.getItem("__voiceSeq") || "0");
          sessionStorage.setItem("__voiceSeq", String(seq + 1));
          const text = phrases[seq] ?? "追加メモ";
          this.onresult?.({ resultIndex: 0, results: [[{ transcript: text }]] });
          this.onend?.();
        }
      },
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page, "voice-consent-once");
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/app");

  const confirms: string[] = [];
  let acceptNext = false;
  page.on("dialog", async (dialog) => {
    if (dialog.type() === "confirm") {
      confirms.push(dialog.message());
      if (acceptNext) await dialog.accept();
      else await dialog.dismiss();
    } else {
      await dialog.accept();
    }
  });

  await openHayateShortcut(page);
  const hayate = page.locator(".hayate-ask");
  const hayateMic = hayate.getByRole("button", { name: "音声入力" });
  const hayateInput = hayate.getByRole("textbox");

  // 1. First tap + cancel: shows confirm once, does NOT persist consent or start recognition
  acceptNext = false;
  await hayateMic.click();
  expect(confirms).toEqual([
    "音声はブラウザの音声認識サービスに送られる場合があります。日本語で入力しますか？",
  ]);
  await expect(hayateInput).toHaveValue("");
  expect(await page.evaluate(() => localStorage.getItem("taka.voice-consent.v1"))).toBeNull();

  // 2. Second tap + accept: shows confirm once more, persists consent, transcribes
  acceptNext = true;
  await hayateMic.click();
  expect(confirms).toHaveLength(2);
  await expect(hayateInput).toHaveValue("今日の確認待ちを教えて");
  expect(await page.evaluate(() => localStorage.getItem("taka.voice-consent.v1"))).toBe("1");

  // 3. Third tap in same dialog: NO confirm dialog shown
  await hayateMic.click();
  expect(confirms).toHaveLength(2);
  await expect(hayateInput).toHaveValue("今日の確認待ちを教えて優先度が高いものから");
  if (evidenceDir) {
    await page.screenshot({ path: path.join(evidenceDir, "mobile-390-hayate-light.png") });
  }
  await hayateInput.fill("");
  await hayate.getByRole("button", { name: "閉じる" }).click();
  await expect(hayate).toHaveCount(0);

  // 4. Another screen (#create): NO confirm dialog shown
  await page.locator("#mobile-new-request").click();
  await page.locator("#create-editor .voice-button:visible").click();
  expect(confirms).toHaveLength(2);
  await expect(page.locator('#create-editor [name="description"]')).toHaveValue("トップ画面の余白を広げる");

  // 5. Full reload -> Hayate dialog: consent persisted in localStorage, NO confirm dialog shown
  await page.reload();
  await openHayateShortcut(page);
  const reloadedHayate = page.locator(".hayate-ask");
  await reloadedHayate.getByRole("button", { name: "音声入力" }).click();
  expect(confirms).toHaveLength(2);
  await expect(reloadedHayate.getByRole("textbox")).toHaveValue("再読み込み後も確認なしで入力");
  await reloadedHayate.getByRole("textbox").fill("");
  await reloadedHayate.getByRole("button", { name: "閉じる" }).click();
  await expect(reloadedHayate).toHaveCount(0);

  // 6. Dark mode mobile check
  await setDarkMode(page);
  await page.goto("/app?dark#todo");
  await openHayateShortcut(page);
  const darkHayate = page.locator(".hayate-ask");
  await darkHayate.getByRole("button", { name: "音声入力" }).click();
  expect(confirms).toHaveLength(2);
  await expect(darkHayate.getByRole("textbox")).toHaveValue("ダークモードでも確認なしで入力");
  if (evidenceDir) {
    await page.screenshot({ path: path.join(evidenceDir, "mobile-390-hayate-dark.png") });
  }
  await darkHayate.getByRole("textbox").fill("");
  await darkHayate.getByRole("button", { name: "閉じる" }).click();
  await expect(darkHayate).toHaveCount(0);

  // 7. Desktop 1280px check
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app#tasks");
  await page.getByRole("button", { name: "依頼する", exact: true }).click();
  const modal = page.locator("#request-editor[open]");
  await expect(modal).toBeVisible();
  await modal.getByRole("button", { name: "音声入力" }).click();
  expect(confirms).toHaveLength(2);
  await expect(modal.locator('textarea[name="description"]')).toHaveValue("PCモーダルでも確認なしで入力");
  if (evidenceDir) {
    await page.screenshot({ path: path.join(evidenceDir, "desktop-1280-request-voice.png") });
  }
});

test("タップ音声入力は話している途中からリアルタイム反映され、変換修正・Safari重複配列・停止遅延・手動編集・CLSを維持する", async ({
  page,
}) => {
  const evidenceDir = process.env.CAPTURE_TAP_VOICE_EVIDENCE === "1"
    ? path.resolve("..", "docs", "pr-evidence", "safari-tap-voice-interim")
    : null;
  if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });

  await page.addInitScript(() => {
    type ResultEntry = { 0: { transcript: string }; isFinal?: boolean };
    type MockRec = {
      lang: string;
      interimResults: boolean;
      continuous: boolean;
      stopped: boolean;
      aborted: boolean;
      hangOnStop: boolean;
      onresult?: ((e: { resultIndex: number; results: ResultEntry[] }) => void) | null;
      onerror?: ((e: { error: string }) => void) | null;
      onend?: (() => void) | null;
      emit: (results: ResultEntry[], resultIndex?: number) => void;
      finish: () => void;
    };
    const instances: MockRec[] = [];
    const w = window as unknown as {
      __tapVoiceMock: MockRec[];
      __tapVoiceHangOnStop: boolean;
      __clsValue: number;
    };
    w.__tapVoiceMock = instances;
    w.__tapVoiceHangOnStop = false;
    w.__clsValue = 0;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
          if (!shift.hadRecentInput && typeof shift.value === "number") {
            w.__clsValue += shift.value;
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch { /* ignore unsupported observer */ }
    Object.assign(window, {
      SpeechRecognition: class {
        lang = "";
        interimResults = false;
        continuous = false;
        stopped = false;
        aborted = false;
        hangOnStop = false;
        onresult?: ((e: { resultIndex: number; results: ResultEntry[] }) => void) | null;
        onerror?: ((e: { error: string }) => void) | null;
        onend?: (() => void) | null;
        start() {
          this.hangOnStop = Boolean(w.__tapVoiceHangOnStop);
          instances.push(this);
        }
        emit(results: ResultEntry[], resultIndex = 0) {
          this.onresult?.({ resultIndex, results });
        }
        finish() {
          this.onend?.();
        }
        stop() {
          this.stopped = true;
          if (!this.hangOnStop) this.onend?.();
        }
        abort() {
          this.aborted = true;
        }
      },
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  const { ask } = await setup(page, "voice-tap-interim");
  await ask("新着情報の確認");
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/app#todo");
  await page.evaluate(() => localStorage.setItem("taka.voice-consent.v1", "1"));

  // 1. Mobile Todo reply: live interim streaming -> kanji revision -> Safari cumulative results -> stop fallback (no onend)
  const replyField = page.locator("#cards textarea");
  const replyMic = page.locator("#cards .voice-button");
  await replyField.fill("明日：");
  const beforeMicBox = await replyMic.boundingBox();
  await page.evaluate(() => {
    (window as unknown as { __tapVoiceHangOnStop: boolean }).__tapVoiceHangOnStop = true;
  });
  await replyMic.click();
  await expect(replyMic).toHaveAttribute("aria-label", "停止");
  const activeMicBox = await replyMic.boundingBox();
  expect(activeMicBox).toEqual(beforeMicBox);

  const startedMeta = await page.evaluate(() => {
    const rec = (window as unknown as {
      __tapVoiceMock: Array<{ lang: string; interimResults: boolean; continuous: boolean }>;
    }).__tapVoiceMock.at(-1)!;
    return { lang: rec.lang, interimResults: rec.interimResults, continuous: rec.continuous };
  });
  expect(startedMeta).toEqual({ lang: "ja-JP", interimResults: true, continuous: false });

  // Stream interim text while speaking (before finalization)
  await page.evaluate(() => {
    const rec = (window as unknown as {
      __tapVoiceMock: Array<{ emit: (r: Array<{ 0: { transcript: string }; isFinal?: boolean }>, i?: number) => void }>;
    }).__tapVoiceMock.at(-1)!;
    rec.emit([{ 0: { transcript: "しりょうをかくにん" }, isFinal: false }]);
  });
  await expect(replyField).toHaveValue("明日：しりょうをかくにん");
  if (evidenceDir) {
    await page.screenshot({ path: path.join(evidenceDir, "mobile-390-todo-live-interim.png") });
  }

  // Kanji revision & Safari cumulative array must replace cleanly without duplicating
  await page.evaluate(() => {
    const rec = (window as unknown as {
      __tapVoiceMock: Array<{ emit: (r: Array<{ 0: { transcript: string }; isFinal?: boolean }>, i?: number) => void }>;
    }).__tapVoiceMock.at(-1)!;
    rec.emit([
      { 0: { transcript: "資料を確認" }, isFinal: false },
      { 0: { transcript: "資料を確認して公開します" }, isFinal: true },
    ], 1);
  });
  await expect(replyField).toHaveValue("明日：資料を確認して公開します");

  // Tap stop while Safari hangs (never fires onend) -> 600ms fallback releases button and keeps transcript
  await replyMic.click();
  await expect(replyMic).toHaveAttribute("aria-label", "音声入力", { timeout: 2500 });
  await expect(replyField).toHaveValue("明日：資料を確認して公開します");
  const stopState = await page.evaluate(() => {
    const rec = (window as unknown as { __tapVoiceMock: Array<{ stopped: boolean; aborted: boolean }> }).__tapVoiceMock.at(-1)!;
    return { stopped: rec.stopped, aborted: rec.aborted };
  });
  expect(stopState).toEqual({ stopped: true, aborted: true });

  // 2. Mobile Hayate dialog: live interim updates submit button state immediately, and manual edit stops dictation safely
  await openHayateShortcut(page);
  const hayate = page.locator(".hayate-ask");
  const hayateField = hayate.getByRole("textbox");
  const hayateMic = hayate.getByRole("button", { name: "音声入力" });
  const hayateSubmit = hayate.locator('button[type="submit"]');
  await expect(hayateSubmit).toBeDisabled();
  await page.evaluate(() => {
    (window as unknown as { __tapVoiceHangOnStop: boolean }).__tapVoiceHangOnStop = false;
  });
  const beforeHayateMicBox = await hayateMic.boundingBox();
  await hayateMic.click();
  await expect(hayate.getByRole("button", { name: "停止", exact: true })).toBeVisible();
  expect(await hayate.locator(".voice-button").boundingBox()).toEqual(beforeHayateMicBox);

  await page.evaluate(() => {
    const rec = (window as unknown as {
      __tapVoiceMock: Array<{ emit: (r: Array<{ 0: { transcript: string }; isFinal?: boolean }>) => void }>;
    }).__tapVoiceMock.at(-1)!;
    rec.emit([{ 0: { transcript: "今週の予定を教えて" }, isFinal: false }]);
  });
  await expect(hayateField).toHaveValue("今週の予定を教えて");
  await expect(hayateSubmit).toBeEnabled();
  if (evidenceDir) {
    await page.screenshot({ path: path.join(evidenceDir, "mobile-390-hayate-live-interim.png") });
  }

  // User manually edits mid-dictation -> stops recording and ignores late recognition events
  await hayateField.fill("今週の予定と優先タスクを教えて");
  await expect(hayate.getByRole("button", { name: "音声入力" })).toBeVisible();
  await page.evaluate(() => {
    const rec = (window as unknown as {
      __tapVoiceMock: Array<{ emit: (r: Array<{ 0: { transcript: string }; isFinal?: boolean }>) => void }>;
    }).__tapVoiceMock.at(-1)!;
    rec.emit([{ 0: { transcript: "古い中間結果" }, isFinal: true }]);
  });
  await expect(hayateField).toHaveValue("今週の予定と優先タスクを教えて");
  await hayateField.fill("");
  await hayate.getByRole("button", { name: "閉じる" }).click();
  await expect(hayate).toHaveCount(0);

  const mobileCls = await page.evaluate(() => (window as unknown as { __clsValue: number }).__clsValue);
  expect(mobileCls).toBeLessThan(0.001);

  // 3. Desktop 1280px: request modal live interim transcription + stop + submit flow
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app#tasks");
  await page.getByRole("button", { name: "依頼する", exact: true }).click();
  const modal = page.locator("#request-editor[open]");
  await expect(modal).toBeVisible();
  const descField = modal.locator('textarea[name="description"]');
  await modal.getByRole("button", { name: "音声入力" }).click();
  await page.evaluate(() => {
    const rec = (window as unknown as {
      __tapVoiceMock: Array<{ emit: (r: Array<{ 0: { transcript: string }; isFinal?: boolean }>) => void }>;
    }).__tapVoiceMock.at(-1)!;
    rec.emit([{ 0: { transcript: "スマホ音声入力の反映速度を改善する" }, isFinal: false }]);
  });
  await expect(descField).toHaveValue("スマホ音声入力の反映速度を改善する");
  if (evidenceDir) {
    await page.screenshot({ path: path.join(evidenceDir, "desktop-1280-request-live-interim.png") });
  }
  await modal.getByRole("button", { name: "停止", exact: true }).click();
  await expect(modal.getByRole("button", { name: "音声入力" })).toBeVisible();
  await expect(descField).toHaveValue("スマホ音声入力の反映速度を改善する");
  const desktopCls = await page.evaluate(() => (window as unknown as { __clsValue: number }).__clsValue);
  expect(desktopCls).toBeLessThan(0.001);
});


