import { chromium, expect, test } from "@playwright/test";

test("Chromiumが実際のService Workerで固定文面の通知を1件表示する", async ({ baseURL }) => {
  // Exercise notifications outside incognito mode. Playwright creates and
  // removes a temporary, empty profile for this test.
  const context = await chromium.launchPersistentContext("", {
    baseURL,
    channel: "chromium",
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const page = context.pages()[0];
    await page.goto("/login");
    const origin = new URL(page.url()).origin;
    await context.grantPermissions(["notifications"], { origin });
    expect(await page.evaluate(() => Notification.permission)).toBe("granted");
    const session = await context.newCDPSession(page);
    let registrationId = "";
    session.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      for (const item of registrations) {
        if (!item.isDeleted && item.scopeURL === origin + "/") registrationId = item.registrationId;
      }
    });
    await session.send("ServiceWorker.enable");
    await page.evaluate(async () => {
      await navigator.serviceWorker.register("/push-sw.js");
    });
    await expect.poll(() => registrationId).not.toBe("");
    // ready may resolve while the worker is still activating.
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state))
      .toBe("activated");
    const messages = () =>
      page.evaluate(async () => {
        const worker = await navigator.serviceWorker.ready;
        const notifications = await worker.getNotifications();
        return notifications.map(({ title, body, tag }) => ({ title, body, tag }));
      });
    expect(await messages()).toEqual([]);
    // Deliver locally to the installed worker. No subscription or external push.
    await session.send("ServiceWorker.deliverPushMessage", {
      origin,
      registrationId,
      data: "この内容は通知しない",
    });
    await expect.poll(messages).toEqual([
      {
        title: "TAKA",
        body: "ハヤテからのお知らせです。タップしてTodoを確認できます。",
        tag: "taka-question",
      },
    ]);
    await page.evaluate(async () => {
      for (const item of await (await navigator.serviceWorker.ready).getNotifications()) item.close();
    });
    await expect.poll(messages).toEqual([]);
  } finally {
    await context.close();
  }
});
