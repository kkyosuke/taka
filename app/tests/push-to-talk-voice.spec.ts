import { expect, test } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.235" },
});

test("長押し Push-to-Talk でライブ表示・離して確定・上スライドキャンセルができる（ライト／ダーク）", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const instances: Array<{
      emit: (transcript: string, isFinal: boolean) => void;
      aborted: boolean;
      stopped: boolean;
    }> = [];
    (window as unknown as { __pttMock: typeof instances }).__pttMock = instances;
    Object.assign(window, {
      SpeechRecognition: class {
        onresult?: (e: object) => void;
        onend?: () => void;
        aborted = false;
        stopped = false;
        private chunks: Array<{ 0: { transcript: string }; isFinal: boolean }> = [];
        start() {
          instances.push(this);
        }
        emit(transcript: string, isFinal: boolean) {
          this.chunks.push({ 0: { transcript }, isFinal });
          this.onresult?.({
            resultIndex: this.chunks.length - 1,
            results: this.chunks,
          });
        }
        stop() {
          this.stopped = true;
          this.onend?.();
        }
        abort() {
          this.aborted = true;
          this.onend?.();
        }
      },
    });
  });

  await setup(page, "voice-ptt");
  await seedDisplay(page, { theme: "light" });
  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    dialogs.push(d.message());
    await d.accept();
  });

  await page.goto("/app#create");
  const editor = page.locator("#create-editor");
  const desc = editor.locator('textarea[name="description"]');
  const mic = editor.locator(".voice-button:visible").first();
  await expect(mic).toBeVisible();

  const box = (await mic.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // 1. Hold >= 260ms -> Push-to-Talk starts without confirm dialog and shows live HUD.
  await mic.dispatchEvent("pointerdown", {
    pointerId: 11,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: cx,
    clientY: cy,
  });
  const hud = page.locator(".voice-ptt-hud");
  await expect(hud).toBeVisible();
  await expect(hud).toContainText("話しています · 離して確定");
  expect(dialogs).toEqual([]);

  // Stream live interim transcript and capture light-mode screenshot.
  await page.evaluate(() => {
    const inst = (window as unknown as { __pttMock: Array<{ emit: (t: string, f: boolean) => void }> }).__pttMock.at(-1)!;
    inst.emit("トップページの余白を", false);
  });
  await expect(hud).toContainText("トップページの余白を");
  await capture(page, "voice-ptt-mobile-390");

  // Finalize and release -> commits text to description without auto-submitting.
  await page.evaluate(() => {
    const inst = (window as unknown as { __pttMock: Array<{ emit: (t: string, f: boolean) => void }> }).__pttMock.at(-1)!;
    inst.emit("調整してください", true);
  });
  await mic.dispatchEvent("pointerup", {
    pointerId: 11,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: cx,
    clientY: cy,
  });
  await expect(hud).toHaveCount(0);
  await expect(desc).toHaveValue("トップページの余白を調整してください");
  await expect(page).toHaveURL(/#create$/);

  // 2. Dark mode: hold -> slide up >= 64px -> cancel discards transcript cleanly.
  await setDarkMode(page);
  await page.goto("/app?dark#create");
  const darkMic = editor.locator(".voice-button:visible").first();
  await expect(darkMic).toBeVisible();
  const darkBox = (await darkMic.boundingBox())!;
  const dcx = darkBox.x + darkBox.width / 2;
  const dcy = darkBox.y + darkBox.height / 2;

  await darkMic.dispatchEvent("pointerdown", {
    pointerId: 12,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: dcx,
    clientY: dcy,
  });
  await expect(hud).toBeVisible();
  await page.evaluate(() => {
    const inst = (window as unknown as { __pttMock: Array<{ emit: (t: string, f: boolean) => void }> }).__pttMock.at(-1)!;
    inst.emit("これは取り消す音声メモ", false);
  });
  await darkMic.dispatchEvent("pointermove", {
    pointerId: 12,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: dcx,
    clientY: dcy - 80,
  });
  await expect(hud).toHaveAttribute("data-ptt-state", "cancel");
  await expect(hud).toContainText("指を離すとキャンセル");
  await capture(page, "voice-ptt-cancel-dark-390");

  await darkMic.dispatchEvent("pointerup", {
    pointerId: 12,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: dcx,
    clientY: dcy - 80,
  });
  await expect(hud).toHaveCount(0);
  await expect(editor.locator('textarea[name="description"]')).toHaveValue("");
  expect(dialogs).toEqual([]);
});
