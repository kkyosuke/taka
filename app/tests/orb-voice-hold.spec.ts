import { expect, test, type Page } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { stubHayate } from "./hayate-provider";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.238" },
});

function installSpeechMock(page: Page) {
  return page.addInitScript(() => {
    const instances: Array<{
      emit: (transcript: string, isFinal: boolean) => void;
      aborted: boolean;
      stopped: boolean;
    }> = [];
    (window as unknown as { __orbPttMock: typeof instances }).__orbPttMock = instances;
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
}

test("オーブ 2 段階長押しでそのまま音声入力に入り、離して確定・上スライドキャンセル・1段階離し維持ができる", async ({
  page,
}) => {
  await stubHayate(page);
  await installSpeechMock(page);
  await setup(page, "orb-voice-hold-" + test.info().repeatEachIndex);
  await page.clock.install();
  await seedDisplay(page, { theme: "light" });

  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    dialogs.push(d.message());
    await d.accept();
  });

  await page.goto("/app?orb-voice-hold#tasks");
  const orb = page.locator("nav .home-icon");
  await expect(orb).toBeVisible();
  const box = (await orb.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dialog = page.locator(".hayate-ask.from-orb");
  const chargeBadge = dialog.locator(".ask-voice-hold");
  const hud = dialog.locator(".voice-ptt-hud");

  const cdp = await page.context().newCDPSession(page);
  // The second stage is only 420 ms long. Keep it paused while dispatching the
  // release or movement so host scheduling can't turn a cancellation into a recording.
  async function beginCharge() {
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: cx, y: cy }],
    });
    await page.clock.runFor(460);
    await expect(dialog).toBeVisible({ timeout: 3000 });
    await expect(chargeBadge).toBeVisible();
  }

  // 1. Stage-1 release: hold 460ms until dialog opens, then release immediately -> normal text mode.
  await beginCharge();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(chargeBadge).toHaveCount(0);
  await page.clock.runFor(550);
  await page.clock.resume();
  await expect(hud).toHaveCount(0);
  await expect(dialog.locator("form")).not.toHaveAttribute("inert");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // 2. Stage-2 hold (light): keep pressing past 460ms -> charging badge -> +420ms -> PTT recording -> release commits.
  await beginCharge();
  await expect(chargeBadge).toContainText("押し続けて音声入力");
  await capture(page, "orb-voice-hold-charging-390", "allow");

  // Stage 2 starts after the additional 420 ms.
  await page.clock.runFor(420);
  await page.clock.resume();
  await expect(hud).toBeVisible({ timeout: 2500 });
  await expect(chargeBadge).toHaveCount(0);
  await expect(hud).toContainText("話しています · 離して確定");
  expect(dialogs).toEqual([]);

  await page.evaluate(() => {
    const inst = (window as unknown as { __orbPttMock: Array<{ emit: (t: string, f: boolean) => void }> })
      .__orbPttMock.at(-1)!;
    inst.emit("今日の期限タスクを", false);
  });
  await expect(hud).toContainText("今日の期限タスクを");
  await capture(page, "orb-voice-hold-ptt-390");

  await page.evaluate(() => {
    const inst = (window as unknown as { __orbPttMock: Array<{ emit: (t: string, f: boolean) => void }> })
      .__orbPttMock.at(-1)!;
    inst.emit("まとめて教えて", true);
  });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(hud).toHaveCount(0);
  const field = dialog.getByRole("textbox");
  await expect(field).toHaveValue("今日の期限タスクをまとめて教えて");
  // Must not auto-submit.
  await expect(dialog.locator(".hayate-answer")).toBeEmpty();
  await field.fill("");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // 3. Stage-2 charging drift cancel: move finger > 28px while charging -> cancels cleanly into text mode.
  await beginCharge();
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: cx + 45, y: cy }],
  });
  await expect(chargeBadge).toHaveCount(0);
  await page.clock.runFor(550);
  await page.clock.resume();
  await expect(hud).toHaveCount(0);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // 4. Dark mode: stage-2 PTT -> slide up >= 64px -> cancel discards transcript cleanly.
  await setDarkMode(page);
  await page.goto("/app?orb-voice-dark#tasks");
  await expect(orb).toBeVisible();
  const darkBox = (await orb.boundingBox())!;
  const dcx = darkBox.x + darkBox.width / 2;
  const dcy = darkBox.y + darkBox.height / 2;

  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: dcx, y: dcy }],
  });
  await expect(dialog).toBeVisible({ timeout: 3000 });
  await expect(hud).toBeVisible({ timeout: 2500 });
  await page.evaluate(() => {
    const inst = (window as unknown as { __orbPttMock: Array<{ emit: (t: string, f: boolean) => void }> })
      .__orbPttMock.at(-1)!;
    inst.emit("キャンセルする下書き", false);
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: dcx, y: dcy - 84 }],
  });
  await expect(hud).toHaveAttribute("data-ptt-state", "cancel");
  await expect(hud).toContainText("指を離すとキャンセル");
  await capture(page, "orb-voice-hold-cancel-dark-390");

  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(hud).toHaveCount(0);
  await expect(dialog.getByRole("textbox")).toHaveValue("");
  expect(dialogs).toEqual([]);
  await cdp.detach();
});
