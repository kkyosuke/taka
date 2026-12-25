import { generateKeyPairSync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chromium, expect, test } from "@playwright/test";
import { localDatabase } from "../src/server/db/local.ts";
import { deliverPush } from "../src/server/notifications/push.ts";
import { saveSchedule } from "../src/server/schedules/service.ts";
import { setup } from "./workflow";

test("ChromiumのService Workerが質問と定期タスクの未着手・開始・完了を区別する", async ({ baseURL }) => {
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
    const { agent, api } = await setup(page, "schedule-push");
    const endpoint = "https://fcm.googleapis.com/fcm/send/test-schedule";
    const register = (enabled: boolean) =>
      page.request.post("/api/tasks/push", { headers: { origin }, data: { endpoint, enabled } });
    expect((await register(true)).ok()).toBe(true);
    const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
    try {
      // Use the real delivery queue and same-origin API. Only the external
      // subscription and the hop from the provider to Chromium are simulated.
      const db = localDatabase(sqlite);
      const boardId = sqlite.prepare("SELECT board_id FROM agent WHERE id=?").get(agent.id)!.board_id as string;
      const slot = Math.floor(Date.now() / 60_000) * 60_000 - 61 * 60_000;
      const jst = new Date(slot + 9 * 3_600_000);
      sqlite.prepare("UPDATE push_subscription SET registered_at=? WHERE endpoint=?").run(slot, endpoint);
      const plan = await saveSchedule(db, { boardId, agentId: agent.id }, {
        title: "非公開の予定",
        brief: { goal: "点検", work: "点検", done: "報告" },
        rule: { frequency: "daily", hour: jst.getUTCHours(), minute: jst.getUTCMinutes() },
        time_zone: "Asia/Tokyo",
      }, new Date(slot));
      const id = sqlite.prepare("SELECT id FROM task WHERE schedule_id=?").get(plan.id)!.id;
      const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
      const sends: Request[] = [];
      const dispatch = () => deliverPush(db, JSON.stringify(key.export({ format: "jwk" })), origin, async (url, init) => {
        sends.push(new Request(url, init));
        return new Response(null, { status: 201 });
      });
      await dispatch();
      expect(sends.filter(r => r.url === endpoint).map(r => r.body)).toEqual([null]);
      await context.serviceWorkers()[0].evaluate((endpoint) => {
        const { registration } = globalThis as unknown as { registration: ServiceWorkerRegistration };
        Object.defineProperty(registration.pushManager, "getSubscription", { value: async () => ({ endpoint }) });
      }, endpoint);
      await session.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data: "" });
      await expect.poll(messages).toEqual([{
        title: "TAKA",
        body: "予定時刻から1時間以上、定期タスクが引き受けられていません。",
        tag: "taka-schedule-" + id,
      }]);
      const consumed = await page.request.post("/api/tasks/push/notice", {
        headers: { origin }, data: { endpoint },
      });
      expect(await consumed.json()).toEqual({ taskId: null, badgeCount: 0 });
      await page.goto("/app?launch=home#tasks/" + id);
      await expect(page.getByRole("region", { name: "非公開の予定" })).toBeVisible();
      for (const topic of ["schedule_start", "completion"]) {
        const saved = await page.request.patch("/api/tasks/notifications/channels", {
          headers: { origin }, data: { channel: "push", topic, enabled: true },
        });
        expect(saved.ok()).toBe(true);
      }
      await api("/" + id + "/claim", { assignedOnly: false });
      await api("/" + id + "/complete", { version: 1, message: "非公開の報告" });
      await dispatch();
      expect(sends.filter(r => r.url === endpoint).map(r => r.body)).toEqual([null, null, null]);
      for (const [kind, body] of [["start", "定期タスクが始まりました。"], ["completion", "タスクが完了しました。"]]) {
        await session.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data: "" });
        await expect.poll(messages).toContainEqual({ title: "TAKA", body, tag: "taka-" + kind + "-" + id });
      }
    } finally {
      sqlite.close();
      await register(false);
    }
  } finally {
    await context.close();
  }
});
