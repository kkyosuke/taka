import { expect, test } from "@playwright/test";
import { agentClient, localOrigin, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.231" } });

test("ホーム画面アイコンの件数バッジが Todo 件数・返信・ログアウトと同期し、デモでは呼ばれない", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const log: Array<{ type: "set" | "clear"; count?: number }> = [];
    (window as unknown as { __badgeLog: typeof log }).__badgeLog = log;
    Object.defineProperty(navigator, "setAppBadge", {
      configurable: true,
      value: async (count?: number) => {
        log.push({ type: "set", count });
      },
    });
    Object.defineProperty(navigator, "clearAppBadge", {
      configurable: true,
      value: async () => {
        log.push({ type: "clear" });
      },
    });
  });

  // Public demo must never touch the OS app icon badge.
  await page.goto("/demo/preview.html");
  await expect(page.locator("#page-todo")).toBeVisible();
  const demoLog = await page.evaluate(
    () => (window as unknown as { __badgeLog: unknown[] }).__badgeLog,
  );
  expect(demoLog).toEqual([]);

  // Authenticated board: initial 0 items -> clearAppBadge.
  await login(page, "badge-owner@example.test");
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __badgeLog: Array<{ type: string; count?: number }> }).__badgeLog,
      ),
    )
    .toEqual([{ type: "clear" }]);

  // Agent asks a question -> badge updates to 1.
  const { token } = await registerAgent(page, "BadgeAI");
  const ai = agentClient(page, token);
  const created = await ai(
    "",
    { title: "バッジ連携の確認", description: "ホーム画面バッジを検証する" },
    201,
  );
  const claimed = await ai(`/${created.id}/claim`, { assignedOnly: false });
  await ai(`/${created.id}/questions`, {
    version: claimed.version,
    message: "このまま進めてよいですか？",
    replyOptions: ["進めてください"],
  });

  await page.reload();
  await expect(page.locator("#badge")).toHaveText("1");
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __badgeLog: Array<{ type: string; count?: number }> }).__badgeLog,
      ),
    )
    .toEqual([{ type: "set", count: 1 }]);

  // Push notice API also returns the exact badgeCount for background SW sync.
  const noticeRes = await page.request.post("/api/tasks/push/notice", {
    headers: { origin: localOrigin() },
    data: { endpoint: "https://fcm.googleapis.com/fcm/send/badge-test" },
  });
  expect(noticeRes.status()).toBe(200);
  const noticeJson = await noticeRes.json();
  expect(noticeJson.badgeCount).toBe(1);
  expect(JSON.stringify(noticeJson)).not.toContain("バッジ連携の確認");

  // AI bearer token must be forbidden from calling push/notice.
  const aiNoticeRes = await page.request.post("/api/tasks/push/notice", {
    headers: { Authorization: "Bearer " + token },
    data: { endpoint: "https://fcm.googleapis.com/fcm/send/badge-test" },
  });
  expect(aiNoticeRes.status()).toBe(403);

  // Replying from Todo clears the badge to 0.
  await page.getByRole("button", { name: "進めてください" }).click();
  await page.getByRole("button", { name: "送信" }).click();
  await expect(page.locator("#badge")).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __badgeLog: Array<{ type: string; count?: number }> }).__badgeLog.at(
            -1,
          ),
      ),
    )
    .toEqual({ type: "clear" });

  // Create another question, then sign out -> badge must be cleared.
  const q2 = await ai(
    "",
    { title: "ログアウト前質問", description: "ログアウト検証" },
    201,
  );
  const q2Claim = await ai(`/${q2.id}/claim`, { assignedOnly: false });
  await ai(`/${q2.id}/questions`, {
    version: q2Claim.version,
    message: "確認お願いします",
  });
  await page.reload();
  await expect(page.locator("#badge")).toHaveText("1");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __badgeLog: Array<{ type: string; count?: number }> }).__badgeLog.at(
            -1,
          ),
      ),
    )
    .toEqual({ type: "set", count: 1 });

  await page.locator("#profile").click();
  await page.locator('[data-action="logout"]').click();
  await page.getByRole("dialog").getByRole("button", { name: "ログアウト" }).click();
  await page.waitForURL(/\/login/);
});
