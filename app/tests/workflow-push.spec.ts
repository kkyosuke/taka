import { test, expect, type Page } from "@playwright/test";
import { setDarkMode } from "./contrast";
import { setup, capture } from "./workflow";

const endpoint = "https://fcm.googleapis.com/fcm/send/test-browser";

async function browser(
  page: Page,
  permission: "default" | "denied" = "default",
  deviceEndpoint = endpoint,
) {
  await page.addInitScript(
    ({ endpoint, permission }) => {
      const key = "test-device-key";
      Object.defineProperties(Notification, {
        permission: { get: () => sessionStorage.getItem("test-permission") || permission },
        requestPermission: {
          value: async () => {
            sessionStorage.setItem("test-permission", "granted");
            return "granted";
          },
        },
      });
      function read() {
        const bytes = sessionStorage.getItem(key);
        return bytes
          ? {
              endpoint,
              options: { applicationServerKey: new Uint8Array(JSON.parse(bytes)).buffer },
              unsubscribe: async () => {
                sessionStorage.removeItem(key);
                return true;
              },
            }
          : null;
      }
      // Keep the actual worker registration and API. Only simulate OS permission
      // and the provider's browser subscription, never contact a real device.
      Object.defineProperties(PushManager.prototype, {
        getSubscription: { value: async () => read() },
        subscribe: {
          value: async (options: { applicationServerKey: unknown; userVisibleOnly: boolean }) => {
            if (sessionStorage.getItem("test-subscribe-failure")) {
              throw new DOMException("synthetic-sensitive-endpoint", "AbortError");
            }
            const raw = options.applicationServerKey;
            if (
              !options.userVisibleOnly ||
              !(raw instanceof Uint8Array) ||
              raw.length !== 65 ||
              raw[0] !== 4
            )
              throw Error("invalid subscription options");
            sessionStorage.setItem("test-subscribe-count", String(1 + Number(sessionStorage.getItem("test-subscribe-count"))));
            sessionStorage.setItem(key, JSON.stringify([...raw]));
            return read();
          },
        },
      });
    },
    { endpoint: deviceEndpoint, permission },
  );
  await page.goto("/?settings#notifications");
  await expect(page.getByRole("heading", { name: "受け取る通知" })).toBeVisible();
}

test("5種類のプッシュとメールを別々に保存し、再読込・端末解除・別アカウントを区別する", async ({ page }) => {
  await setup(page, "notify-channels");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));
  await browser(page, "default", "https://fcm.googleapis.com/fcm/send/test-channels");
  const panel = page.locator("#channel-preferences");
  const status = page.locator("#notice-status");
  const toggle = (name: string) => panel.getByRole("switch", { name, exact: true });
  const push = toggle("タスクの完了のプッシュ通知");
  const email = toggle("タスクの完了のメール通知");
  const reminder = toggle("定期タスクの未着手のメール通知");
  const question = toggle("返信待ちのプッシュ通知");
  await expect(panel.getByRole("switch")).toHaveCount(10);
  for (const [name, pushOn, emailOn] of [
    ["返信待ち", true, true],
    ["タスクの完了", false, true],
    ["定期タスクの開始", false, false],
    ["定期タスクの未着手", true, false],
    ["運営からのお知らせ", false, true],
  ] as const) {
    await expect(toggle(name + "のプッシュ通知")).toBeChecked({ checked: pushOn });
    await expect(toggle(name + "のメール通知")).toBeChecked({ checked: emailOn });
  }

  const shortcut = page.getByRole("button", { name: /端末の設定へ/ });
  await expect(shortcut).toContainText("オフ");
  await shortcut.click();
  await expect(page.locator(".device-push h3")).toBeFocused();
  await page.getByRole("button", { name: "通知をオンにする" }).click();
  const disable = page.getByRole("button", { name: "通知をオフにする" });
  await expect(disable).toBeEnabled();
  await expect(shortcut).toContainText("オン");
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route("**/api/tasks/notifications/channels",
    route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await push.click();
  await expect(status).toContainText("保存を確認できません");
  await expect(status).toBeInViewport();
  await expect(push).toBeInViewport({ ratio: 1 });
  await expect(push).toBeFocused();
  await expect(push).not.toBeChecked();
  await expect(email).toBeChecked();
  await push.press("Space");
  await expect(status).toContainText("オンにしました");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(email).toBeChecked();
  await email.click();
  await expect(status).toContainText("オフにしました");
  await expect(push).toBeChecked();
  await reminder.click();
  await expect(status).toContainText("オンにしました");
  await question.focus();
  await question.press("Space");
  await expect(status).toContainText("オフにしました");
  await expect(question).toBeFocused();
  await page.reload();
  await expect(disable).toBeEnabled();
  await expect(push).toBeChecked();
  await expect(email).not.toBeChecked();
  await expect(reminder).toBeChecked();
  await expect(question).not.toBeChecked();
  await expect(toggle("返信待ちのメール通知")).toBeChecked();
  expect(await (await page.request.get("/api/tasks/notifications/channels")).json()).toEqual({
    push: { question: false, completion: true, schedule_start: false, schedule_overdue: true, announcement: false },
    email: { question: true, completion: false, schedule_start: false, schedule_overdue: true, announcement: true },
  });
  expect(await page.evaluate(() => sessionStorage.getItem("test-subscribe-count"))).toBe("1");

  for (const width of [390, 320, 1280]) {
    await page.setViewportSize({ width, height: width < 400 ? 1050 : 960 });
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const labels = panel.locator("label:has([role=switch])");
    await expect(labels).toHaveCount(10);
    expect(await labels.evaluateAll(items => items.every(item => {
      const rect = item.getBoundingClientRect();
      return rect.width >= 44 && rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth;
    }))).toBe(true);
    await capture(page, "notification-channels-" + width);
  }
  await page.setViewportSize({ width: 390, height: 1050 });
  await setDarkMode(page);
  await page.reload();
  await expect(disable).toBeEnabled();
  await expect(push).toBeChecked();
  await capture(page, "notification-channels-dark-390");
  await disable.click();
  await expect(page.getByRole("button", { name: "通知をオンにする" })).toBeEnabled();
  await page.reload();
  await expect(push).toBeChecked();
  await expect(email).not.toBeChecked();
  await page.context().clearCookies();
  await setup(page, "notify-other-owner");
  await page.goto("/?other#notifications");
  await expect(push).not.toBeChecked();
  await expect(email).toBeChecked();
  await expect(reminder).not.toBeChecked();
  await expect(question).toBeChecked();
});

test("プッシュの登録・テスト・再表示・解除とサーバー側の失効を端末ごとに確認", async ({ page }) => {
  const { api } = await setup(page, "device-notify");
  const path = "/api/tasks/push";
  const origin = new URL(page.url()).origin;
  const check = async () =>
    (await page.request.post(path, { headers: { origin }, data: { endpoint, check: true } })).json();
  await api("/push", undefined, 403);
  await api("/push/test", { endpoint }, 403);
  await api("/push/notice", { endpoint }, 403);
  expect(
    (
      await page.request.post(path, {
        headers: { origin: "https://other.example" },
        data: { endpoint, enabled: true },
      })
    ).status(),
  ).toBe(403);
  let calls = 0;
  await page.route("**/api/tasks/push/test", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ endpoint });
    calls++;
    await route.fulfill({ json: { enabled: true } });
  });
  await browser(page);
  const enable = page.getByRole("button", { name: "通知をオンにする" });
  const disable = page.getByRole("button", { name: "通知をオフにする" });
  const send = page.getByRole("button", { name: /^テスト(通知を送る|送信)$/ });
  async function expectActionRow() {
    const buttons = page.locator(".push-actions button:visible");
    await expect(buttons).toHaveCount(2);
    const [left, right] = await buttons.evaluateAll((items) =>
      items.map((item) => {
        const { top, left, right, height } = item.getBoundingClientRect();
        return { top, left, right, height, fits: item.scrollWidth <= item.clientWidth };
      }),
    );
    expect(left.top).toBe(right.top);
    expect(left.right).toBeLessThan(right.left);
    expect(left.height).toBeGreaterThanOrEqual(44);
    expect(right.height).toBe(left.height);
    expect(left.fits && right.fits).toBe(true);
  }
  await expect(enable).toBeEnabled();
  await expect(send).toBeDisabled();
  await expect(send).toHaveAccessibleName("テスト送信");
  await expectActionRow();
  expect(await page.evaluate(() => Notification.permission)).toBe("default");
  expect(await check()).toEqual({ enabled: false });
  await capture(page, "push-off");
  await page.setViewportSize({ width: 320, height: 900 });
  await expectActionRow();
  await capture(page, "push-off-320");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(
    "**/api/tasks/notifications/channels",
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  );
  await page.reload();
  await expect(page.getByText("通知の設定を読み込めませんでした。")).toBeVisible();
  await enable.click();
  await expect(page.getByText("この端末でプッシュ通知をオンにしました。")).toBeVisible();
  await expect(page.locator(".device-push")).toContainText("タスク名や本文は表示しません");
  await page.getByRole("button", { name: "再読み込み", exact: true }).click();
  await expect(page.getByRole("heading", { name: "受け取る通知" })).toBeVisible();
  await expect(page.locator("#channel-preferences").getByRole("switch")).toHaveCount(10);
  await expect(page.locator("#channel-preferences")).toContainText("1時間");
  await expect(disable).toBeEnabled();
  expect(await check()).toEqual({ enabled: true });
  expect(
    await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL),
  ).toBe(origin + "/push-sw.js");
  await page.reload();
  await expect(disable).toBeEnabled();
  await expect(send).toBeEnabled();
  await expectActionRow();
  await send.click();
  await expect(page.getByText(/配信サービスが受け付けました/)).toBeVisible();
  expect(calls).toBe(1);
  await capture(page, "push-on");
  for (const width of [320, 375, 800, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(send).toHaveAccessibleName(width <= 800 ? "テスト送信" : "テスト通知を送る");
    await expectActionRow();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await capture(page, "push-on-" + width);
  }
  await page.request.post(path, { headers: { origin }, data: { endpoint, enabled: false } });
  await page.reload();
  await expect(enable).toBeEnabled();
  await expect(send).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(send).toBeDisabled();
  await expectActionRow();
  await enable.click();
  await expect(disable).toBeEnabled();
  await disable.click();
  await expect(send).toBeDisabled();
  await expectActionRow();
  await expect(page.getByText("この端末の通知を解除しました。")).toBeVisible();
  expect(await check()).toEqual({ enabled: false });
  await enable.click();
  await expect(disable).toBeEnabled();
  await page.goto("/account");
  const stopped = page.waitForResponse(
    (r) => r.url() === origin + path && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  expect((await stopped).ok()).toBe(true);
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => sessionStorage.getItem("test-device-key"))).toBeNull();
});

test("Chrome Beta・Devで非対応とされた購読を、設定を開き直してそのまま保存できる", async ({ page }) => {
  await setup(page, "push-chrome-beta");
  await browser(page, "default", "https://jmt17.google.com/fcm/send/test-beta:device");
  const section = page.locator(".device-push");
  const enable = section.getByRole("button", { name: "通知をオンにする" });
  await expect(enable).toBeEnabled();
  // Simulate the old server rejecting both the save and its follow-up check.
  const path = "**/api/tasks/push";
  await page.route(path, route => route.fulfill({
    status: 400, json: { code: "PUSH_ENDPOINT_UNSUPPORTED" },
  }));
  await enable.click();
  await expect(section.getByRole("status")).toContainText("このブラウザの通知サービスには対応していません");
  await page.unroute(path);
  await page.reload();
  await enable.click();
  await expect(section.locator("small")).toHaveText("オン");
  await page.reload();
  await expect(section.getByRole("button", { name: "テスト送信" })).toBeEnabled();
  expect(await page.evaluate(() => sessionStorage.getItem("test-subscribe-count"))).toBe("1");
  await capture(page, "push-chrome-beta");
});

test("端末で通知を拒否した場合もメール通知を操作できる", async ({ page }) => {
  await setup(page, "push-opt-out");
  await browser(page, "denied");
  await expect(page.getByText(/端末またはブラウザの設定/)).toBeVisible();
  await expect(page.locator(".device-push button:visible")).toHaveCount(0);
  await page.getByRole("switch", { name: "返信待ちのメール通知", exact: true }).click();
  await expect(page.locator("#notice-status")).toContainText("オフにしました");
  await capture(page, "push-denied");
});

test("iPhoneのブラウザではホーム画面からの起動を案内し、許可を求めない", async ({ page }) => {
  await setup(page, "push-ios-home");
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile",
    });
  });
  await page.goto("/?ios#notifications");
  await expect(page.locator(".device-push")).toContainText("ホーム画面に追加");
  await expect(page.locator(".device-push button:visible")).toHaveCount(0);
  await capture(page, "push-ios");
});


test("通知をオンにできないとき、ブラウザ登録とTAKA保存の失敗を分けて再試行できる", async ({ page }) => {
  await setup(page, "push-enablement-errors");
  let saves = 0;
  const receipt = "f0000000-0000-4000-8000-000000000000";
  const enablement = (route: import("@playwright/test").Route) => {
    if (route.request().method() !== "POST" || route.request().postDataJSON().enabled !== true)
      return route.continue();
    if (++saves === 1)
      return route.fulfill({ status: 503, headers: { "X-Taka-Trace": receipt },
        json: { code: "PUSH_SAVE_UNAVAILABLE", error: "synthetic-sensitive-endpoint" },
      });
    return route.continue();
  };
  await page.route("**/api/tasks/push", enablement);
  await browser(page);
  const enable = page.getByRole("button", { name: "通知をオンにする" });
  const section = page.locator(".device-push");
  const status = section.getByRole("status");
  await page.evaluate(() => sessionStorage.setItem("test-subscribe-failure", "1"));
  await enable.click();
  await expect(status).toContainText("ブラウザでプッシュ通知を登録できませんでした");
  await expect(enable).toBeEnabled();
  await expect(section.locator("small")).toHaveText("オフ");
  expect(saves).toBe(0);
  await expect(section).not.toContainText("synthetic-sensitive-endpoint");
  await capture(page, "push-browser-enablement-error");

  await page.evaluate(() => sessionStorage.removeItem("test-subscribe-failure"));
  await enable.click();
  await expect(status).toContainText("TAKAの端末保存が一時的に利用できません");
  await expect(status).toContainText("診断ID: " + receipt);
  await expect(enable).toBeEnabled();
  await expect(section.locator("small")).toHaveText("オフ");
  expect(saves).toBe(1);
  await expect(section).not.toContainText("synthetic-sensitive-endpoint");
  const savedBrowserKey = await page.evaluate(() => sessionStorage.getItem("test-device-key"));
  expect(savedBrowserKey).not.toBeNull();
  await capture(page, "push-server-enablement-error");

  await enable.click();
  await expect(status).toContainText("この端末でプッシュ通知をオンにしました。");
  await expect(section.locator("small")).toHaveText("オン");
  await expect(page.getByRole("button", { name: "テスト送信" })).toBeEnabled();
  expect(saves).toBe(2);
  expect(await page.evaluate(() => sessionStorage.getItem("test-device-key"))).toBe(savedBrowserKey);
  expect(await page.evaluate(() => sessionStorage.getItem("test-subscribe-count"))).toBe("1");
});

test("端末の保存後に応答だけ消えても同じ購読でオンを確認する", async ({ page }) => {
  await setup(page, "push-confirm-lost-response");
  let writes = 0;
  await page.route("**/api/tasks/push", async (route) => {
    if (route.request().method() !== "POST" || route.request().postDataJSON().enabled !== true)
      return route.continue();
    writes++;
    const response = await route.fetch();
    const payload = response.ok() ? null : await response.json().catch(() => null);
    const code = typeof payload?.code === "string" && /^PUSH_[A-Z_]+$/.test(payload.code) ? payload.code : "none";
    expect(response.ok(), `Synthetic push save: ${response.status()}, diagnostic ${code}`).toBe(true);
    await route.abort("failed");
  });
  await browser(page, "default", "https://fcm.googleapis.com/fcm/send/test-response-loss");
  const section = page.locator(".device-push");
  await section.getByRole("button", { name: "通知をオンにする" }).click();
  await expect(section.locator("small")).toHaveText("オン");
  expect(writes).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem("test-subscribe-count"))).toBe("1");
  await page.reload();
  await expect(section.locator("small")).toHaveText("オン");
  expect(writes).toBe(1);
});


test("通知の準備が終わらない端末でも再試行でき、遅れて登録しない", async ({ page }) => {
  await setup(page, "push-worker-timeout");
  let saves = 0;
  await page.route("**/api/tasks/push", (route) => {
    if (route.request().method() === "POST") saves++;
    return route.continue();
  });
  await browser(page);
  const enable = page.getByRole("button", { name: "通知をオンにする" });
  const section = page.locator(".device-push");
  await expect(enable).toBeEnabled();
  await page.clock.install();
  // Do not block actual SW registration, only pause the browser's readiness promise.
  await page.evaluate(() => {
    let releaseReady: (() => void) | undefined;
    const active = navigator.serviceWorker.ready;
    Object.defineProperty(navigator.serviceWorker, "ready", {
      get() {
        document.documentElement.dataset.testPushWaiting = "true";
        return new Promise<void>((resolve) => {
          releaseReady = resolve;
        }).then(() => active);
      },
    });
    document.addEventListener("release-test-worker", () => releaseReady?.(), { once: true });
  });
  await enable.click();
  await expect(page.locator("html")).toHaveAttribute("data-test-push-waiting", "true");
  await page.clock.runFor(10_100);
  await expect(section.getByRole("status")).toContainText("ブラウザで通知を準備できませんでした");
  await expect(enable).toBeEnabled();
  await expect(section.locator("small")).toHaveText("オフ");
  await page.evaluate(async () => {
    document.dispatchEvent(new Event("release-test-worker"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(saves).toBe(0);
  expect(await page.evaluate(() => sessionStorage.getItem("test-device-key"))).toBeNull();
});
