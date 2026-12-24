import { test, expect } from "@playwright/test";
import { readFile, readdir } from "node:fs/promises";
import { login, loginByAPI, agentClient, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.48" } });
const endpoint = "/api/tasks/notifications";
const channels = endpoint + "/channels";
const batch = "/api/internal/notifications";
const mute = { channel: "email", enabled: false };

test("通知設定と一括配信は未認証・AI・別オリジンや他人の ID を拒否する", { tag: "@api" }, async ({ request, baseURL }) => {
  expect((await request.get(endpoint)).status()).toBe(401);
  expect((await request.get(channels)).status()).toBe(401);
  await loginByAPI(request, "notification-access@example.test");
  const { token } = await registerAgent({ request }, "Codex");
  const api = agentClient({ request }, token);
  const push = { channel: "push", topic: "question", enabled: false };
  await api("/notifications/channels", undefined, 403);
  for (const data of [push, mute]) {
    await api("/notifications/channels", data, 403, "PATCH");
    expect((await request.patch(channels, {
      headers: { origin: "https://other.example" }, data,
    })).status()).toBe(403);
    expect((await request.patch(channels, {
      headers: { origin: baseURL! }, data: { ...data, userId: "another-owner" },
    })).status()).toBe(400);
  }
  await api("/notifications", undefined, 403);
  await api(
    "/notifications",
    { topic: "question", enabled: false },
    403,
    "PATCH",
  );
  expect(
    (
      await request.patch(endpoint, {
        headers: { origin: "https://other.example" },
        data: { topic: "question", enabled: false },
      })
    ).status(),
  ).toBe(403);
  expect((await request.post(batch)).status()).toBe(401);
  expect(
    (
      await request.post(batch, {
        headers: { authorization: "Bearer " + token },
      })
    ).status(),
  ).toBe(401);
});

test("スマホとPCで通知設定を共有し、AIの質問メールから詳細に移動する", async ({
  page,
}) => {
  const address = "notify@example.test";
  const dir = process.env.TAKA_TEST_DIR + "/notifications";
  const mailbox = async () => {
    const items = await Promise.all(
      (await readdir(dir)).map(async (name) =>
        JSON.parse(await readFile(dir + "/" + name, "utf8")),
      ),
    );
    return items.filter((mail) => mail.to === address);
  };
  const dispatch = async () => {
    const result = await page.request.post(batch, {
      headers: { authorization: "Bearer " + process.env.TAKA_TEST_CRON_SECRET },
    });
    expect(result.status()).toBe(200);
    return result.json();
  };
  await login(page, address);
  const { token } = await registerAgent(page, "Codex");
  const api = agentClient(page, token);
  // Each dispatch handles at most five jobs from the shared E2E database.
  await expect
    .poll(async () => {
      const { sent, skipped, retry, failed } = await dispatch();
      expect({ retry, failed }).toEqual({ retry: 0, failed: 0 });
      return sent + skipped;
    })
    .toBe(0);
  await page.locator("#profile").click();
  await page.getByRole("link", { name: "通知設定" }).click();
  const master = page.getByRole("switch", { name: "メール通知", exact: true });
  await expect(master).toBeChecked();
  await expect(page.locator("#email-group #email-topics").getByRole("switch")).toHaveCount(5);
  const toggle = (name: string) =>
    page.getByRole("switch", { name: name + "のメール通知", exact: true });
  const completion = toggle("タスクの完了");
  const scheduled = toggle("定期タスクの開始");
  await expect(toggle("返信待ち")).toBeChecked();
  await expect(scheduled).not.toBeChecked();
  await expect(toggle("定期タスクの未着手")).not.toBeChecked();
  await expect(toggle("運営からのお知らせ")).toBeChecked();
  await expect(completion).toBeChecked();
  await page.route(
    "**/api/tasks/notifications/channels",
    (route) => route.fulfill({ status: 500, json: { error: "failed" } }),
    { times: 1 },
  );
  await completion.click();
  await expect(page.locator("#notice-status")).toContainText(
    "保存を確認できません",
  );
  await expect(completion).toBeChecked();
  await completion.click();
  await expect(page.locator("#notice-status")).toContainText("オフにしました");
  await scheduled.click();
  await expect(page.locator("#notice-status")).toContainText("オンにしました");
  await page.screenshot({ path: test.info().outputPath("notify-sp.png") });
  const saved = page.waitForResponse(response =>
    response.url().endsWith(channels) && response.request().method() === "PATCH");
  await master.click();
  const response = await saved;
  expect(response.request().postDataJSON()).toEqual(mute);
  expect(await response.json()).toEqual(mute);
  await expect(page.locator("#email-topics")).toBeHidden();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.reload();
  await expect(master).not.toBeChecked();
  await expect(page.locator(".channel-table")).toBeVisible();
  await expect(scheduled).toBeChecked();
  await expect(completion).not.toBeChecked();
  await expect(toggle("返信待ち")).toBeChecked();
  await expect(toggle("返信待ち")).toBeDisabled();
  await expect(page.getByRole("switch", { name: "返信待ちのプッシュ通知" })).toBeEnabled();
  const muted = await api("", { title: "メール停止中の確認" }, 201);
  await api("/" + muted.id + "/claim", { assignedOnly: false });
  await api("/" + muted.id + "/questions", { version: 1, message: "停止中の質問" });
  expect((await dispatch()).sent).toBe(0);
  await master.click();
  await expect(page.locator("#notice-status")).toContainText("オンにしました");
  await expect(toggle("返信待ち")).toBeEnabled();
  await expect(scheduled).toBeChecked();
  await expect(completion).not.toBeChecked();
  // A legacy client sees the same four mail choices without any push keys.
  expect(await (await page.request.get(endpoint)).json()).toEqual({
    question: true, completion: false, schedule_start: true, announcement: true,
  });
  await page.screenshot({ path: test.info().outputPath("notify-pc.png") });
  const { id } = await api("", { title: "対象の確認" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  const q = await api("/" + id + "/questions", {
    version: 1,
    message: "社外秘の確認事項",
  });
  expect((await dispatch()).sent).toBe(1);
  expect((await dispatch()).sent).toBe(0);
  const messages = await mailbox();
  expect(messages).toHaveLength(1);
  const [mail] = messages;
  expect(mail.subject).toContain("質問");
  expect(mail.text).not.toContain("社外秘");
  const link = mail.text
    .split("\n")
    .find((line: string) => line.includes("/app#tasks/"));
  expect(link).toBe(new URL("/app#tasks/" + id, page.url()).href);
  await page.goto(link);
  await expect(page.locator("#w02")).toContainText("社外秘の確認事項");
  const reply = await page.request.post("/api/tasks/" + id + "/replies", {
    headers: { origin: new URL(page.url()).origin },
    data: { version: 2, questionId: q.latestEventId, message: "回答" },
  });
  expect(reply.status()).toBe(200);
  await api("/" + id + "/resume", { version: 3, message: "再開" });
  await api("/" + id + "/complete", { version: 4, message: "完了" });
  expect((await dispatch()).sent).toBe(0);
  expect(await mailbox()).toHaveLength(1);

  await page.context().clearCookies();
  await page.goto("about:blank");
  await page.goto(link);
  await expect(page).toHaveURL(new URL("/login#tasks/" + id, link).href);
  await page.getByLabel("メールアドレス").fill(address);
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByLabel("確認コード")).toBeVisible();
  const [, otp] = (
    await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8")
  ).split("\n");
  await page.getByLabel("確認コード").fill(otp);
  await page.getByRole("button", { name: "確認して続ける" }).click();
  await expect(page).toHaveURL(link);
  await expect(page.locator("#w02")).toContainText(id);
});
