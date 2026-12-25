import { expect, test } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { seedDisplay } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.242" },
});

async function dispatchShake(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const fire = (x: number) => {
      const ev = new Event("devicemotion") as Event & {
        acceleration: { x: number; y: number; z: number };
      };
      Object.defineProperty(ev, "acceleration", { value: { x, y: 0, z: 0 } });
      window.dispatchEvent(ev);
    };
    fire(22);
    fire(-22);
  });
}

test("シェイク設定を共通コンボボックスから選び、端末を振る操作でスキップの Undo とハヤテ呼び出しが動作し入力中は誤作動しない（ライト／ダーク）", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = { permissionCalls: 0 };
    (window as unknown as { __motionPerm: typeof state }).__motionPerm = state;
    const DME = (window as unknown as { DeviceMotionEvent?: Record<string, unknown> })
      .DeviceMotionEvent;
    if (DME) {
      Object.defineProperty(DME, "requestPermission", {
        configurable: true,
        value: async () => {
          state.permissionCalls++;
          return "granted";
        },
      });
    }
  });

  const { api } = await setup(page, "shake-gesture");
  const { id: firstId } = await api("", { title: "シェイク確認タスク1" }, 201);
  await api("/" + firstId + "/claim", { assignedOnly: false });
  await api("/" + firstId + "/questions", { version: 1, message: "1件目の確認です" });

  const { id: secondId } = await api("", { title: "シェイク確認タスク2" }, 201);
  await api("/" + secondId + "/claim", { assignedOnly: false });
  await api("/" + secondId + "/questions", { version: 1, message: "2件目の確認です" });

  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#display");

  // Select "undo" via mounted BoardChoice combobox (never native select).
  const shakeCombo = page.getByRole("combobox", { name: "端末を振ったときの動作（シェイク）" });
  await expect(shakeCombo).toBeVisible();
  await chooseOption(shakeCombo, "undo");
  await expect.poll(() =>
    page.evaluate(
      () => (window as unknown as { __motionPerm: { permissionCalls: number } }).__motionPerm.permissionCalls,
    ),
  ).toBe(1);
  await shakeCombo.scrollIntoViewIfNeeded();
  await capture(page, "shake-settings-390");
  await page.getByRole("button", { name: "この端末に保存" }).click();

  // Skip the first Todo card -> Undo snackbar appears and card 2 shows in front.
  await page.goto("/app#todo");
  const frontCard = page.locator("#cards .deck:not(.outgoing) .card").first();
  await expect(frontCard).toContainText("シェイク確認タスク1");
  await page.getByRole("button", { name: "スキップ" }).click();
  await expect(page.locator(".undo-snackbar")).toBeVisible();
  await expect(page.locator("#cards .outgoing")).toHaveCount(0);
  await expect(frontCard).toContainText("シェイク確認タスク2");

  // While focused inside textarea, shaking must NOT trigger Undo.
  const replyInput = page.getByRole("textbox", { name: "シェイク確認タスク2への返信" });
  await replyInput.click();
  await expect(replyInput).toBeFocused();
  await dispatchShake(page);
  await expect(page.locator(".undo-snackbar")).toBeVisible();
  await expect(frontCard).toContainText("シェイク確認タスク2");

  // Blur textarea and shake -> Undo triggers and restores card 1 to the front.
  await replyInput.blur();
  await expect(replyInput).not.toBeFocused();
  await dispatchShake(page);
  await expect(page.locator(".undo-snackbar")).toHaveCount(0);
  await expect(frontCard).toContainText("シェイク確認タスク1");

  // Switch to dark mode and configure shakeAction = "hayate" via BoardChoice combobox.
  await seedDisplay(page, { theme: "dark" });
  await page.goto("/app?dark#display");
  await chooseOption(
    page.getByRole("combobox", { name: "端末を振ったときの動作（シェイク）" }),
    "hayate",
  );
  await page.getByRole("button", { name: "この端末に保存" }).click();

  await page.goto("/app?dark#todo");
  await expect(page.locator("dialog.hayate-ask[open]")).toHaveCount(0);
  await dispatchShake(page);
  const hayateDialog = page.locator("dialog.hayate-ask[open]");
  await expect(hayateDialog).toBeVisible();
  await capture(page, "shake-hayate-dark-390");
});
