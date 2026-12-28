import { expect, test } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { seedDisplay } from "./contrast";
import { openHayateShortcut } from "./hayate-quick";
import { confirmPolicies, submitEmailCode } from "./task-client";
import { capture, setup } from "./workflow";

const IPHONE_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  userAgent: IPHONE_SAFARI_UA,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.250" },
});

test("iPhone Safari でログインからホーム画面PWA案内・Push案内・入力自動ズーム抑止・縦横レイアウト安定性を満たす", async ({
  page,
}) => {
  const email = "ios-safari-flow@example.test";
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // 1. Complete real login + OTP + policy consent flow on Mobile Safari / WebKit.
  await page.goto("/login");
  await expect(page.getByLabel("メールアドレス")).toBeVisible();
  const loginFontSize = await page
    .getByLabel("メールアドレス")
    .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(loginFontSize).toBeGreaterThanOrEqual(16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await submitEmailCode(page, email);
  await expect(page).toHaveURL(/\/account$/);
  await confirmPolicies(page);

  // 2. Open authenticated board and verify iOS PWA metadata, zoom lock, and non-standalone guides.
  await page.goto("/app#todo");
  await expect(page.locator("#page-todo")).toBeVisible();
  await expect(page.locator("#load-state")).toBeHidden();

  const headerBefore = await page.locator("body > header").boundingBox();
  const navBefore = await page.locator("body > header nav").boundingBox();
  expect(headerBefore).not.toBeNull();
  expect(navBefore).not.toBeNull();

  const meta = await page.evaluate(() => ({
    viewport: document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? "",
    capable: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute("content") ?? "",
    appleIcon: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href") ?? "",
    startupCount: document.querySelectorAll('link[rel="apple-touch-startup-image"]').length,
    manifest: document.querySelector('link[rel="manifest"]')?.getAttribute("href") ?? "",
    hasZoomLock: Boolean((window as unknown as { takaZoomLock?: unknown }).takaZoomLock),
    htmlTouchAction: getComputedStyle(document.documentElement).touchAction,
    overflow: document.documentElement.scrollWidth > window.innerWidth,
  }));

  expect(meta.viewport).toContain("viewport-fit=cover");
  expect(meta.viewport).toContain("minimum-scale=1");
  expect(meta.viewport).toContain("maximum-scale=1");
  expect(meta.viewport).toContain("user-scalable=no");
  expect(meta.capable).toBe("yes");
  expect(meta.appleIcon).toContain(".png");
  expect(meta.startupCount).toBeGreaterThan(0);
  expect(meta.manifest).toContain("webmanifest");
  expect(meta.hasZoomLock).toBe(true);
  expect(meta.htmlTouchAction).not.toContain("pinch-zoom");
  expect(meta.htmlTouchAction).not.toBe("manipulation");
  expect(meta.overflow).toBe(false);

  // Non-standalone iPhone Safari shows "ホーム画面に追加" chip and opens Safari Share instructions.
  const installBtn = page.getByRole("button", { name: "ホーム画面に追加", exact: true });
  await expect(installBtn).toBeVisible();
  await installBtn.tap();
  const guide = page.locator("dialog.install-guide");
  await expect(guide).toBeVisible();
  await expect(guide).toContainText("Safari の共有ボタンをタップします。");
  await guide.getByRole("button", { name: "閉じる" }).tap();
  await expect(guide).toHaveCount(0);

  // Check mobile create composer input font-size >= 16px (prevents iOS Safari auto-zoom on focus).
  await page.locator("#mobile-new-request").tap();
  const createEditor = page.locator("#create-editor");
  await expect(createEditor.locator("textarea").first()).toBeVisible();
  const createInputFonts = await createEditor.evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({ id: el.id || el.getAttribute("name") || el.tagName, size: parseFloat(getComputedStyle(el).fontSize) })),
  );
  expect(createInputFonts.length).toBeGreaterThan(0);
  for (const item of createInputFonts) {
    expect(item.size, `input ${item.id}`).toBeGreaterThanOrEqual(16);
  }
  await page.locator('body > header nav a.home').tap();
  await expect(page.locator("#page-todo")).toBeVisible();

  // Check fixed shell coordinates stay stable and landscape (844x390) keeps zero overflow.
  const headerAfter = await page.locator("body > header").boundingBox();
  const navAfter = await page.locator("body > header nav").boundingBox();
  expect(Math.abs(headerAfter!.y - headerBefore!.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(navAfter!.y - navBefore!.y)).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 844, height: 390 });
  const landscape = await page.evaluate(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { sw: document.documentElement.scrollWidth, iw: window.innerWidth };
  });
  expect(landscape.sw).toBeLessThanOrEqual(landscape.iw);
  await page.setViewportSize({ width: 390, height: 844 });

  // Non-standalone iPhone Safari Push settings must instruct adding to Home Screen.
  await page.goto("/app?settings#notifications");
  const pushSection = page.locator("#notices .device-push");
  await expect(pushSection).toBeVisible();
  await expect(pushSection.locator("h3 small")).toHaveText("追加が必要");
  await expect(pushSection.locator('[role="status"]')).toContainText("ホーム画面に追加");
  await capture(page, "ios-safari-push-add-home");

  // 3. Simulate iOS Home Screen PWA (navigator.standalone === true).
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
  });
  await page.goto("/app#todo");
  await expect(page.locator("#page-todo")).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-installable", /.*/);

  await page.goto("/app?settings#notifications");
  await expect(page.locator("#notices .device-push")).toBeVisible();
  await expect(page.locator("#notices .device-push h3 small")).not.toHaveText("追加が必要");
  expect(pageErrors).toEqual([]);
});

test("iPhone Safari でTodo音声返信・次カード切替・カレンダー・設定センサー権限・仮想キーボード追従が動作する", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.addInitScript(() => {
    // Remove navigator.vibrate to match real iOS Safari.
    try {
      Object.defineProperty(navigator, "vibrate", { value: undefined, configurable: true });
    } catch {
      /* ignore */
    }
    const calls = { orientation: 0, motion: 0 };
    (window as unknown as { __iosPermCalls?: typeof calls }).__iosPermCalls = calls;
    const FakeOrientation = function DeviceOrientationEvent() {};
    (FakeOrientation as unknown as { requestPermission: () => Promise<string> }).requestPermission = async () => {
      calls.orientation++;
      return "granted";
    };
    const FakeMotion = function DeviceMotionEvent() {};
    (FakeMotion as unknown as { requestPermission: () => Promise<string> }).requestPermission = async () => {
      calls.motion++;
      return "granted";
    };
    Object.defineProperty(window, "DeviceOrientationEvent", { value: FakeOrientation, configurable: true });
    Object.defineProperty(window, "DeviceMotionEvent", { value: FakeMotion, configurable: true });

    // Stub webkitSpeechRecognition with iOS Safari cumulative results + delayed onend.
    class FakeWebKitSpeechRecognition {
      lang = "";
      interimResults = false;
      continuous = false;
      onstart: (() => void) | null = null;
      onresult: ((ev: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      start() {
        this.onstart?.();
        setTimeout(() => {
          const makeRes = (transcript: string, isFinal: boolean) =>
            Object.assign([{ transcript }], { isFinal });
          // iOS Safari cumulative result pattern: each entry repeats the prefix.
          this.onresult?.({
            resultIndex: 0,
            results: [makeRes("はい", false), makeRes("はい公開して", false), makeRes("はい公開してください", true)],
          });
        }, 30);
      }
      stop() {
        // Intentionally omit immediate onend to exercise iOS Safari 600ms stop fallback.
      }
      abort() {
        this.onend?.();
      }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: undefined, configurable: true });
    Object.defineProperty(window, "webkitSpeechRecognition", {
      value: FakeWebKitSpeechRecognition,
      configurable: true,
    });
  });

  const { ask, api } = await setup(page, "ios-safari-scenario");
  await seedDisplay(page, { theme: "dark" });
  const firstId = await ask("iOS Safari 確認カード1");
  const secondId = await ask("iOS Safari 確認カード2");
  expect(firstId).toBeTruthy();
  expect(secondId).toBeTruthy();

  await page.goto("/app#todo");
  await expect(page.locator("#page-todo")).toBeVisible();
  page.on("dialog", (dialog) => dialog.accept());

  const activeCard = page.locator("#cards .card:visible").first();
  await expect(activeCard).toContainText("iOS Safari 確認カード");

  // Exercise iOS Safari webkitSpeechRecognition tap input + live interim + stop fallback.
  const voiceBtn = activeCard.locator(".voice-button").first();
  await expect(voiceBtn).toBeVisible();
  await voiceBtn.tap();
  const replyField = activeCard.locator("textarea:visible").first();
  await expect(replyField).toHaveValue("はい公開してください");
  await voiceBtn.tap();
  await expect(replyField).toHaveValue("はい公開してください");

  const replyFont = await replyField.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(replyFont).toBeGreaterThanOrEqual(16);

  // Send reply and verify next card appears and backend recorded the reply event.
  await activeCard.locator('button[type="submit"]').first().tap();
  await expect(page.locator("#cards .card:visible").first()).toContainText("iOS Safari 確認カード");
  await expect
    .poll(async () => {
      const listAfterReply = await api("");
      return (listAfterReply.tasks as Array<{ latestKind?: string }>).filter(
        (t) => t.latestKind === "reply",
      ).length;
    })
    .toBe(1);

  // Navigate to tasks and schedules calendar on Mobile Safari.
  await page.locator('body > header nav a[href="#tasks"]').tap();
  await expect(page.locator("#page-tasks")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.locator('body > header nav a[href="#schedules"]').tap();
  await expect(page.locator("#page-schedules")).toBeVisible();
  const calBtn = page.locator('#page-schedules .sched-view-toggle button[data-sched-view="calendar"]');
  await expect(calBtn).toBeVisible();
  await calBtn.tap();
  await expect(page.locator("[data-calendar-stage]")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await capture(page, "ios-safari-night-calendar");

  // Exercise iOS sensor permissions + absent Vibration API in display settings.
  await page.goto("/app#display");
  const displayForm = page.locator("#display-settings");
  await expect(displayForm).toBeVisible();
  await expect(displayForm.locator('input[name="haptics"]')).toBeDisabled();
  await expect(displayForm.locator("[data-vibration]")).toContainText("振動に対応していません");

  const gyroToggle = displayForm.locator('input[name="gyroParallax"]');
  await gyroToggle.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await gyroToggle.check();
  const shakeCombo = page.getByRole("combobox", { name: "端末を振ったときの動作（シェイク）" });
  await shakeCombo.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(shakeCombo).toBeVisible();
  await chooseOption(shakeCombo, "undo");

  const permCalls = await page.evaluate(
    () => (window as unknown as { __iosPermCalls?: { orientation: number; motion: number } }).__iosPermCalls,
  );
  expect(permCalls?.orientation).toBeGreaterThanOrEqual(1);
  expect(permCalls?.motion).toBeGreaterThanOrEqual(1);

  // Exercise Hayate virtual keyboard adaptation (visualViewport resize/offsetTop).
  await page.goto("/app#todo");
  await openHayateShortcut(page);
  const hayateDialog = page.locator("dialog.hayate-ask");
  await expect(hayateDialog).toBeVisible();
  const composer = hayateDialog.locator("textarea").first();
  await composer.tap();
  const composerFont = await composer.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(composerFont).toBeGreaterThanOrEqual(16);

  // Simulate iOS Safari virtual keyboard shrinking visualViewport.
  const keyboardState = await page.evaluate(async () => {
    const dialog = document.querySelector("dialog.hayate-ask") as HTMLElement | null;
    if (!dialog) return null;
    const origVV = window.visualViewport;
    if (!origVV) return null;
    const desc = Object.getOwnPropertyDescriptor(window, "visualViewport");
    if (desc && desc.configurable) {
      const fakeVV = {
        width: 390,
        height: 480,
        offsetTop: 24,
        offsetLeft: 0,
        pageTop: 24,
        pageLeft: 0,
        scale: 1,
        addEventListener() {},
        removeEventListener() {},
      };
      Object.defineProperty(window, "visualViewport", { value: fakeVV, configurable: true });
      origVV.dispatchEvent(new Event("resize"));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const result = {
        askHeight: dialog.style.getPropertyValue("--ask-height"),
        askTop: dialog.style.getPropertyValue("--ask-top"),
        keyboardAttr: dialog.hasAttribute("data-keyboard"),
      };
      Object.defineProperty(window, "visualViewport", desc);
      return result;
    }
    return {
      askHeight: dialog.style.getPropertyValue("--ask-height"),
      askTop: dialog.style.getPropertyValue("--ask-top"),
      keyboardAttr: dialog.hasAttribute("data-keyboard"),
    };
  });
  expect(keyboardState).not.toBeNull();
  expect(keyboardState!.askHeight).toMatch(/^\d+(\.\d+)?px$/);
  expect(pageErrors).toEqual([]);
});
