import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.241" },
});

async function dispatchOrientation(page: import("@playwright/test").Page, beta: number, gamma: number) {
  await page.evaluate(
    ({ b, g }) => {
      const ev = new Event("deviceorientation") as Event & { beta: number; gamma: number };
      Object.defineProperty(ev, "beta", { value: b });
      Object.defineProperty(ev, "gamma", { value: g });
      window.dispatchEvent(ev);
    },
    { b: beta, g: gamma },
  );
}

test("ジャイロ連動の空パララックスをオプトインで有効化でき、傾き反映・ダーク夜空・動きを減らす設定での自動停止が正しく動作する", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = { permissionCalls: 0 };
    (window as unknown as { __gyroPerm: typeof state }).__gyroPerm = state;
    const DOE = (window as unknown as { DeviceOrientationEvent?: Record<string, unknown> })
      .DeviceOrientationEvent;
    if (DOE) {
      Object.defineProperty(DOE, "requestPermission", {
        configurable: true,
        value: async () => {
          state.permissionCalls++;
          return "granted";
        },
      });
    }
  });

  await setup(page, "gyro-parallax");
  await seedDisplay(page, { theme: "light", sky: "clear" });
  await page.goto("/app#todo");

  const sky = page.locator("#mobile-sky");
  await expect(sky).toBeVisible();

  // Default opt-in is off: orientation events do NOT activate gyro parallax.
  await dispatchOrientation(page, 45, 0);
  await dispatchOrientation(page, 65, 25);
  await expect(sky).not.toHaveAttribute("data-gyro-active", "true");

  // Enable opt-in in Display settings -> triggers requestPermission on user gesture.
  await page.goto("/app#display");
  const toggle = page.locator('#display-settings input[name="gyroParallax"]');
  await expect(toggle).toBeVisible();
  await toggle.check();
  await expect.poll(() =>
    page.evaluate(() => (window as unknown as { __gyroPerm: { permissionCalls: number } }).__gyroPerm.permissionCalls),
  ).toBe(1);
  await page.getByRole("button", { name: "この端末に保存" }).click();

  await page.goto("/app#todo");
  // Baseline angle + tilted angle activates layered sky parallax CSS variables.
  await dispatchOrientation(page, 45, 0);
  await dispatchOrientation(page, 65, 24);
  await dispatchOrientation(page, 65, 24);

  await expect(sky).toHaveAttribute("data-gyro-active", "true");
  const lightTilt = await page.evaluate(() => {
    const el = document.getElementById("mobile-sky");
    return {
      x: parseFloat(el?.style.getPropertyValue("--sky-tilt-x") || "0"),
      y: parseFloat(el?.style.getPropertyValue("--sky-tilt-y") || "0"),
    };
  });
  expect(lightTilt.x).toBeGreaterThan(0.3);
  expect(lightTilt.y).toBeGreaterThan(0.3);
  await capture(page, "gyro-parallax-light-390");

  // Switch to dark night sky preserving gyroParallax and verify parallax shifts moon/stars/clouds in dark mode.
  await seedDisplay(page, { theme: "dark", sky: "clear", gyroParallax: true });
  await page.goto("/app?dark#todo");
  await dispatchOrientation(page, 45, 0);
  await dispatchOrientation(page, 25, -24);
  await dispatchOrientation(page, 25, -24);
  await expect(sky).toHaveAttribute("data-gyro-active", "true");
  const darkTilt = await page.evaluate(() => {
    const el = document.getElementById("mobile-sky");
    return {
      x: parseFloat(el?.style.getPropertyValue("--sky-tilt-x") || "0"),
      y: parseFloat(el?.style.getPropertyValue("--sky-tilt-y") || "0"),
    };
  });
  expect(darkTilt.x).toBeLessThan(-0.3);
  expect(darkTilt.y).toBeLessThan(-0.3);
  await capture(page, "gyro-parallax-dark-390");

  // Emulating prefers-reduced-motion resets tilt and stops parallax immediately.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await dispatchOrientation(page, 70, 28);
  await expect(sky).not.toHaveAttribute("data-gyro-active", "true");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // Turning off in Display settings disables gyro parallax and clears attributes.
  await page.goto("/app#display");
  await page.locator('#display-settings input[name="gyroParallax"]').uncheck();
  await page.getByRole("button", { name: "この端末に保存" }).click();
  await page.goto("/app#todo");
  await dispatchOrientation(page, 45, 0);
  await dispatchOrientation(page, 70, 25);
  await expect(sky).not.toHaveAttribute("data-gyro-active", "true");
});
