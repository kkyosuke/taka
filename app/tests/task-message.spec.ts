import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.188" } });

test("報告と返信のURL、Markdownリンク、Jikuをタスク詳細で表示する", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await login(page, "task-message@example.test");
  const agent = await registerAgent(page, "Jiku 表示テスト");
  const api = agentClient(page, agent.token);
  const task = await api(
    "",
    { title: "Jiku の報告確認", description: "メモ\nhttps://example.com/description" },
    201,
  );
  const id = "/" + task.id;
  await api(id + "/claim", {});
  const oldUrl = "https://github.com/kkyosuke/taka/pull/36";
  const longUrl = "https://example.com/" + "a".repeat(200);
  const progress = "PRを作成しました\n" + oldUrl + "\n" + longUrl;
  await api(id + "/progress", { version: 1, message: progress });
  const replyOptions = ["確認しました", "[修正](https://example.com/revise)"];
  await api(id + "/questions", {
    replyOptions,
    version: 2,
    message: '[プルリク](https://example.com/pr) を確認してください\n```jiku\n[[overview #review]] "変更 <img src=x>"\n```',
  });
  // Use the actual detail URL to avoid racing a mobile/desktop list redraw.
  await page.route("**/task-message.wasm", (route) => route.abort(), { times: 1 });
  await page.goto("/#tasks/" + task.id);
  const dialog = page.locator("#w02");
  const feed = dialog.locator(".w-feed");
  await expect(feed.getByRole("link", { name: oldUrl, exact: true })).toBeVisible({ timeout: 25000 });
  await expect(feed.locator(".jiku-fence")).toHaveCount(0);
  const options = feed.getByRole("group", { name: "担当AIの返信候補" });
  await expect(options.getByRole("button")).toHaveText(replyOptions);
  await page.reload();
  const links = feed.getByRole("link");
  await expect(links).toHaveCount(3);
  await expect(feed.getByRole("link", { name: oldUrl, exact: true })).toHaveAttribute("href", oldUrl);
  await expect(feed.getByRole("link", { name: "プルリク" })).toHaveAttribute("rel", "noopener noreferrer");
  await expect(feed.locator(".jiku-fence .jk-str")).toContainText("変更 <img src=x>");
  await expect(feed.locator('img[src="x"]')).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "https://example.com/description" })).toBeVisible();
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    expect(await dialog.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await feed.locator(".task-message").evaluateAll((messages) =>
      messages.every((node) => node.scrollWidth <= node.clientWidth + 1),
    )).toBe(true);
  }
  await expect(options.getByRole("button")).toHaveText(replyOptions);
  await expect(options.getByRole("link")).toHaveCount(0);
  await options.getByRole("button", { name: replyOptions[0] }).click();
  await expect(dialog.getByRole("textbox")).toHaveValue(replyOptions[0]);
  await expect(feed.locator(".jiku-fence .jk-str")).toBeVisible();
  const reply = '確認しました\nhttps://example.com/reply\n<script>alert("blocked")</script> [不可](javascript:alert%281%29)';
  await dialog.getByRole("textbox").fill(reply);
  await dialog.getByRole("button", { name: "返信", exact: true }).click();
  const mine = feed.locator(".mine");
  await expect(mine.getByRole("link")).toHaveAttribute("href", "https://example.com/reply");
  await expect(mine).toContainText('<script>alert("blocked")</script>');
  await expect(mine.locator("script")).toHaveCount(0);
  expect((await api(id)).events.find((event: { kind: string }) => event.kind === "progress").body).toBe(progress);
  expect(errors).toEqual([]);
});
