import { expect, test } from "@playwright/test";
import { seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.240" },
});

test("横置き専用の卓上・鷹の目モニターモードを手動起動・自動起動・終了でき、Screen Wake Lock を取得・解放できる（ライト／ダーク）", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = { requests: 0, releases: 0 };
    (window as unknown as { __wakeLock: typeof state }).__wakeLock = state;
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        request: async () => {
          state.requests++;
          return {
            release: async () => {
              state.releases++;
            },
          };
        },
      },
    });
  });

  const { api } = await setup(page, "desk-monitor");
  const { id: runId } = await api("", { title: "夜間テストの自動実行" }, 201);
  await api("/" + runId + "/claim", { assignedOnly: false });
  const { id: qId } = await api("", { title: "リリース文面の承認" }, 201);
  await api("/" + qId + "/claim", { assignedOnly: false });
  await api("/" + qId + "/questions", { version: 1, message: "公開してよろしいですか？" });

  await seedDisplay(page, { theme: "light" });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/app#todo");

  // Default opt-in is off: landscape does NOT auto-open, but FAB is visible for manual launch.
  const dialog = page.locator("dialog.desk-monitor-dialog[open]");
  await expect(dialog).toHaveCount(0);
  const fab = page.locator(".desk-monitor-fab");
  await expect(fab).toBeVisible();
  await fab.click();

  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-desk-waiting]")).toHaveText("1");
  await expect(dialog.locator("[data-desk-running]")).toHaveText("1");
  await expect(dialog).toContainText("夜間テストの自動実行");
  await expect.poll(() =>
    page.evaluate(() => (window as unknown as { __wakeLock: { requests: number } }).__wakeLock.requests),
  ).toBe(1);
  await capture(page, "desk-monitor-light-844x390");

  // Exit returns cleanly and releases wake lock.
  await dialog.locator("[data-desk-exit]").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() =>
    page.evaluate(() => (window as unknown as { __wakeLock: { releases: number } }).__wakeLock.releases),
  ).toBe(1);

  // Enable opt-in auto-launch in Display settings (portrait), then rotate to landscape in dark mode.
  await page.setViewportSize({ width: 390, height: 844 });
  await setDarkMode(page);
  await page.goto("/app?dark#display");
  const toggle = page.locator('#display-settings input[name="deskMonitorAuto"]');
  await expect(toggle).toBeVisible();
  await toggle.check();
  await page.getByRole("button", { name: "この端末に保存" }).click();

  // In portrait, monitor stays closed.
  await expect(dialog).toHaveCount(0);

  // Rotate to landscape -> monitor auto-opens in dark mode and acquires wake lock.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(dialog).toBeVisible();
  await expect.poll(() =>
    page.evaluate(() => (window as unknown as { __wakeLock: { requests: number } }).__wakeLock.requests),
  ).toBe(1);
  await capture(page, "desk-monitor-dark-844x390");

  // Rotate back to portrait -> monitor auto-closes and releases wake lock.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toHaveCount(0);
  await expect.poll(() =>
    page.evaluate(() => (window as unknown as { __wakeLock: { releases: number } }).__wakeLock.releases),
  ).toBe(1);
});
