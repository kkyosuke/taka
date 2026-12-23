import { test, expect, type Page } from "@playwright/test";
import { setDarkMode } from "./contrast";
import { setup, capture } from "./workflow";

const endpoint = "https://fcm.googleapis.com/fcm/send/test-browser";

function deviceSwitch(page: Page) {
  return page.locator("#notices .device-push")
    .getByRole("switch", { name: "この端末のプッシュ通知", exact: true });
}

async function expectMobileGroups(page: Page, push: boolean, email: boolean) {
  const panel = page.locator("#notices");
  await expect(panel.locator(".channel-table")).toBeHidden();
  await expect(deviceSwitch(page)).toHaveAttribute("aria-checked", String(push));
  await expect(panel.locator("#email-group")
    .getByRole("switch", { name: "メール通知", exact: true })).toBeChecked({ checked: email });
  for (const [selector, expanded] of [
    [".device-push #push-topics", push],
    ["#email-group #email-topics", email],
  ] as const) {
    const topics = panel.locator(selector);
    await expect(topics).toBeVisible({ visible: expanded });
    await expect(topics.getByRole("switch")).toHaveCount(expanded ? 5 : 0);
  }
  await expect(panel.getByRole("switch")).toHaveCount(2 + (push ? 5 : 0) + (email ? 5 : 0));
}

async function expectSwitchSizes(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const targets = page.locator("#notices").getByRole("switch");
  expect(await targets.evaluateAll(items => items.every(item => {
    const rect = (item.closest("label") || item).getBoundingClientRect();
    return rect.width >= 44 && rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth;
  }))).toBe(true);
}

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
  await page.goto("/app?settings#notifications");
  await expect(page.locator("#notices .device-push")).toBeVisible();
}

test("スマホはプッシュとメールを独立して開閉し、オフでも内訳を残す", async ({ page }) => {
  await setup(page, "notify-groups");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));
  await browser(page, "default", "https://fcm.googleapis.com/fcm/send/test-groups");
  const device = deviceSwitch(page);
  const mail = page.getByRole("switch", { name: "メール通知", exact: true });
  const send = page.getByRole("button", { name: "テスト送信" });
  const status = page.locator("#notice-status");
  const read = async () => (await page.request.get("/api/tasks/notifications/channels")).json();
  await expect(device).toBeEnabled();
  await expectMobileGroups(page, false, true);
  await expect(send).toBeHidden();
  await expectSwitchSizes(page);
  const initial = await read();
  expect(initial.emailEnabled).toBe(true);
  await page.setViewportSize({ width: 390, height: 1000 });
  await capture(page, "notification-channels-email-390");

  await page.route("**/api/tasks/notifications/channels",
    route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await mail.click();
  await expect(status).toContainText("保存を確認できません");
  await expectMobileGroups(page, false, true);
  await mail.press("Space");
  await expect(status).toContainText("オフにしました");
  await expectMobileGroups(page, false, false);
  expect(await read()).toEqual({ ...initial, emailEnabled: false });
  expect(await page.evaluate(() => Notification.permission)).toBe("default");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(device).toBeEnabled();
  await expectMobileGroups(page, false, false);
  await expectSwitchSizes(page);
  await capture(page, "notification-channels-off-390");

  await device.click();
  await expectMobileGroups(page, true, false);
  await expect(send).toBeEnabled();
  expect(await read()).toEqual({ ...initial, emailEnabled: false });
  await page.setViewportSize({ width: 390, height: 1000 });
  await expect(mail).toBeInViewport({ ratio: 1 });
  await capture(page, "notification-channels-push-390");
  await page.setViewportSize({ width: 801, height: 960 });
  const matrix = page.locator("#channel-preferences .channel-table");
  await expect(matrix).toBeVisible();
  await expect(matrix.getByRole("switch")).toHaveCount(10);
  await expect(matrix.locator('[data-channel="email"]:disabled')).toHaveCount(5);
  await expect(matrix.locator('[data-channel="push"]:enabled')).toHaveCount(5);
  await expect(mail).not.toBeChecked();
  await mail.click();
  await expect(status).toContainText("オンにしました");
  await expect(matrix.locator('[data-channel="email"]:enabled')).toHaveCount(5);
  await page.setViewportSize({ width: 800, height: 960 });
  await expectMobileGroups(page, true, true);
  expect(await read()).toEqual(initial);
  expect(await page.evaluate(() => sessionStorage.getItem("test-subscribe-count"))).toBe("1");
});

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
  const device = deviceSwitch(page);
  await expectMobileGroups(page, false, true);
  await device.click();
  await expectMobileGroups(page, true, true);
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

  await page.setViewportSize({ width: 320, height: 568 });
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/tasks/notifications/channels", async route => {
    await pending.promise;
    await route.fulfill({ status: 503, json: {} });
  }, { times: 1 });
  await push.click();
  await page.setViewportSize({ width: 801, height: 960 });
  await expect(panel.locator(".channel-table input:disabled")).toHaveCount(10);
  await page.setViewportSize({ width: 320, height: 568 });
  await expectMobileGroups(page, true, true);
  await expect(email).toBeDisabled();
  pending.resolve();
  await expect(status).toContainText("保存を確認できません");
  await expect(status).toBeInViewport();
  await expect(push).toBeInViewport({ ratio: 1 });
  await expect(push).toBeFocused();
  await expect(push).not.toBeChecked();
  await expect(email).toBeChecked();
  await page.setViewportSize({ width: 801, height: 960 });
  await expect(panel.locator(".channel-table").getByRole("switch")).toHaveCount(10);
  await expect(status).toBeVisible();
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
  await expectMobileGroups(page, true, true);
  await expect(push).toBeChecked();
  await expect(email).not.toBeChecked();
  await expect(reminder).toBeChecked();
  await expect(question).not.toBeChecked();
  await expect(toggle("返信待ちのメール通知")).toBeChecked();
  expect(await (await page.request.get("/api/tasks/notifications/channels")).json()).toEqual({
    emailEnabled: true,
    push: { question: false, completion: true, schedule_start: false, schedule_overdue: true, announcement: false },
    email: { question: true, completion: false, schedule_start: false, schedule_overdue: true, announcement: true },
  });
  expect(await page.evaluate(() => sessionStorage.getItem("test-subscribe-count"))).toBe("1");

  for (const width of [390, 320, 1280]) {
    await page.setViewportSize({ width, height: width < 400 ? 1240 : 1100 });
    if (width <= 800) await expectMobileGroups(page, true, true);
    else {
      await expect(panel.locator(".channel-table").getByRole("switch")).toHaveCount(10);
      await expect(device).toBeHidden();
      await expect(push).toBeChecked();
      await expect(email).not.toBeChecked();
      await expect(reminder).toBeChecked();
      await expect(question).not.toBeChecked();
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await expectSwitchSizes(page);
    await capture(page, "notification-channels-" + width);
  }
  await page.setViewportSize({ width: 390, height: 1240 });
  await setDarkMode(page);
  await page.reload();
  await expectMobileGroups(page, true, true);
  await expect(push).toBeChecked();
  await expect(device).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await capture(page, "notification-channels-dark-390");
  await device.click();
  await expectMobileGroups(page, false, true);
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.reload();
  await expect(page.getByRole("button", { name: "通知をオンにする" })).toBeEnabled();
  await expect(push).toBeChecked();
  await expect(email).not.toBeChecked();
  await page.context().clearCookies();
  await setup(page, "notify-other-owner");
  await page.goto("/app?other#notifications");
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
  const device = deviceSwitch(page);
  const enable = page.getByRole("button", { name: "通知をオンにする" });
  const disable = page.getByRole("button", { name: "通知をオフにする" });
  const send = page.getByRole("button", { name: /^テスト(通知を送る|送信)$/ });
  const shortcut = page.getByRole("button", { name: /端末の設定へ/ });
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
  await expect(device).toBeEnabled();
  await expectMobileGroups(page, false, true);
  await expect(send).toBeHidden();
  expect(await page.evaluate(() => Notification.permission)).toBe("default");
  expect(await check()).toEqual({ enabled: false });
  await capture(page, "push-off");
  await page.setViewportSize({ width: 320, height: 900 });
  await expectSwitchSizes(page);
  await capture(page, "push-off-320");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(
    "**/api/tasks/notifications/channels",
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  );
  await page.reload();
  await expect(page.getByText("通知の設定を読み込めませんでした。")).toBeVisible();
  await device.click();
  await expect(device).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("この端末でプッシュ通知をオンにしました。")).toBeVisible();
  await expect(page.locator(".device-push")).toContainText("タスク名や本文は表示しません");
  await page.getByRole("button", { name: "再読み込み", exact: true }).click();
  await expectMobileGroups(page, true, true);
  await expect(page.locator("#push-topics")).toContainText("1時間");
  await expect(device).toBeEnabled();
  expect(await check()).toEqual({ enabled: true });
  expect(
    await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL),
  ).toBe(origin + "/push-sw.js");
  await page.reload();
  await expectMobileGroups(page, true, true);
  await expect(send).toBeEnabled();
  await expect(send).toHaveAccessibleName("テスト送信");
  await send.click();
  await expect(page.getByText(/配信サービスが受け付けました/)).toBeVisible();
  expect(calls).toBe(1);
  await capture(page, "push-on");
  for (const width of [320, 375, 800, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(send).toHaveAccessibleName(width <= 800 ? "テスト送信" : "テスト通知を送る");
    if (width <= 800) {
      await expectMobileGroups(page, true, true);
      const topics = await page.locator("#push-topics").boundingBox();
      const testButton = await send.boundingBox();
      expect(testButton!.y).toBeGreaterThanOrEqual(topics!.y + topics!.height - 1);
      expect(testButton!.height).toBeGreaterThanOrEqual(44);
      expect(await send.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    } else {
      await expect(disable).toBeEnabled();
      await expect(shortcut).toContainText("オン");
      await expectActionRow();
    }
    await expectSwitchSizes(page);
    await capture(page, "push-on-" + width);
  }
  await page.request.post(path, { headers: { origin }, data: { endpoint, enabled: false } });
  await page.reload();
  await expect(enable).toBeEnabled();
  await expect(send).toBeHidden();
  await expect(shortcut).toContainText("オフ");
  await shortcut.click();
  await expect(page.locator(".device-push h3")).toBeFocused();
  await enable.click();
  await expect(disable).toBeEnabled();
  await expect(shortcut).toContainText("オン");
  await page.setViewportSize({ width: 390, height: 844 });
  await expectMobileGroups(page, true, true);
  await device.click();
  await expectMobileGroups(page, false, true);
  await expect(send).toBeHidden();
  await expect(page.getByText("この端末の通知を解除しました。")).toBeVisible();
  expect(await check()).toEqual({ enabled: false });
  expect(await page.evaluate(() => sessionStorage.getItem("test-device-key"))).toBeNull();
  await device.click();
  await expectMobileGroups(page, true, true);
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
  const enable = deviceSwitch(page);
  await expect(enable).toBeEnabled();
  // Simulate the old server rejecting both the save and its follow-up check.
  const path = "**/api/tasks/push";
  await page.route(path, route => route.fulfill({
    status: 400, json: { code: "PUSH_ENDPOINT_UNSUPPORTED" },
  }));
  await enable.click();
  await expect(section.getByRole("status")).toContainText("このブラウザの通知サービスには対応していません");
  await expectMobileGroups(page, false, true);
  await page.unroute(path);
  await page.reload();
  await enable.click();
  await expectMobileGroups(page, true, true);
  await page.reload();
  await expect(section.getByRole("button", { name: "テスト送信" })).toBeEnabled();
  expect(await page.evaluate(() => sessionStorage.getItem("test-subscribe-count"))).toBe("1");
  await capture(page, "push-chrome-beta");
});

async function expectUnavailable(page: Page) {
  await expect(page.locator(".device-push button:visible:enabled")).toHaveCount(0);
  await expect(page.locator("#push-topics")).toBeHidden();
  await expect(page.locator("#email-group #email-topics").getByRole("switch")).toHaveCount(5);
}

test("端末で通知を拒否した場合もメール通知を操作できる", async ({ page }) => {
  await setup(page, "push-opt-out");
  await browser(page, "denied");
  await expect(page.getByText(/端末またはブラウザの設定/)).toBeVisible();
  await expectUnavailable(page);
  await page.getByRole("switch", { name: "返信待ちのメール通知", exact: true }).click();
  await expect(page.locator("#notice-status")).toContainText("オフにしました");
  await capture(page, "push-denied");
});

test("登録後に通知を拒否しても解除を再試行でき、結果が表示される", async ({ page }) => {
  await setup(page, "push-revoked");
  await browser(page, "default", "https://fcm.googleapis.com/fcm/send/test-revoked");
  const device = deviceSwitch(page);
  await device.click();
  await expectMobileGroups(page, true, true);
  await page.evaluate(() => sessionStorage.setItem("test-permission", "denied"));
  await page.route("**/api/tasks/push",
    route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await device.click();
  await expectMobileGroups(page, false, true);
  await expect(device).toBeDisabled();
  await expect(page.getByText(/端末の通知登録を解除できませんでした/)).toBeVisible();
  await page.getByRole("button", { name: "通知をオフにする" }).click();
  await expect(page.getByText("この端末の通知を解除しました。")).toBeVisible();
  await expectUnavailable(page);
});

test("プッシュ非対応のブラウザでもメールの開閉は使える", async ({ page }) => {
  await setup(page, "push-unsupported");
  await page.addInitScript(() => { Reflect.deleteProperty(window, "PushManager"); });
  await page.goto("/app?unsupported#notifications");
  await expect(page.locator(".device-push")).toContainText("プッシュ通知に対応したブラウザ");
  await expectUnavailable(page);
  await page.getByRole("switch", { name: "メール通知", exact: true }).click();
  await expect(page.locator("#notice-status")).toContainText("オフにしました");
  await expect(page.locator("#email-topics")).toBeHidden();
});

test("iPhoneのブラウザではホーム画面からの起動を案内し、許可を求めない", async ({ page }) => {
  await setup(page, "push-ios-home");
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile",
    });
  });
  await page.goto("/app?ios#notifications");
  await expect(page.locator(".device-push")).toContainText("ホーム画面に追加");
  await expectUnavailable(page);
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
  const enable = deviceSwitch(page);
  const section = page.locator(".device-push");
  const status = section.getByRole("status");
  await page.evaluate(() => sessionStorage.setItem("test-subscribe-failure", "1"));
  await enable.click();
  await expect(status).toContainText("ブラウザでプッシュ通知を登録できませんでした");
  await expect(enable).toBeEnabled();
  await expectMobileGroups(page, false, true);
  expect(saves).toBe(0);
  await expect(section).not.toContainText("synthetic-sensitive-endpoint");
  await capture(page, "push-browser-enablement-error");

  await page.evaluate(() => sessionStorage.removeItem("test-subscribe-failure"));
  await enable.click();
  await expect(status).toContainText("TAKAの端末保存が一時的に利用できません");
  await expect(status).toContainText("診断ID: " + receipt);
  await expect(enable).toBeEnabled();
  await expectMobileGroups(page, false, true);
  expect(saves).toBe(1);
  await expect(section).not.toContainText("synthetic-sensitive-endpoint");
  const savedBrowserKey = await page.evaluate(() => sessionStorage.getItem("test-device-key"));
  expect(savedBrowserKey).not.toBeNull();
  await capture(page, "push-server-enablement-error");

  await enable.click();
  await expect(status).toContainText("この端末でプッシュ通知をオンにしました。");
  await expectMobileGroups(page, true, true);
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
  await deviceSwitch(page).click();
  await expectMobileGroups(page, true, true);
  expect(writes).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem("test-subscribe-count"))).toBe("1");
  await page.reload();
  await expectMobileGroups(page, true, true);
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
  const enable = deviceSwitch(page);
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
  await expectMobileGroups(page, false, true);
  await page.evaluate(async () => {
    document.dispatchEvent(new Event("release-test-worker"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(saves).toBe(0);
  expect(await page.evaluate(() => sessionStorage.getItem("test-device-key"))).toBeNull();
});
