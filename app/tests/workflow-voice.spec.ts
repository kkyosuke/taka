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

