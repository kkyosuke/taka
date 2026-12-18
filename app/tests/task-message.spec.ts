import { expect, test, type Locator, type Page } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.188" } });
async function expectNewTab(page: Page, link: Locator, url: string) {
  const current = page.url();
  await page.context().route(url, (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: "<title>テスト用リンク先</title>" }),
  );
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  const [opened] = await Promise.all([
    page.context().waitForEvent("page"),
    link.click(),
  ]);
  await expect(opened).toHaveURL(url);
  await expect(opened).toHaveTitle("テスト用リンク先");
  expect(await opened.evaluate(() => window.opener === null && document.referrer === "")).toBe(true);
  await opened.close();
  expect(page.url()).toBe(current);
}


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
  await page.route("**/task-message.wasm", (route) => route.abort());
  await api(id + "/questions", {
    replyOptions,
    version: 2,
    message: '[プルリク](https://example.com/pr) を確認してください\n```jiku\n[[overview #review]] "変更 <img src=x>"\n```',
  });
  // Use the actual detail URL to avoid racing a mobile/desktop list redraw.
  await page.goto("/#tasks/" + task.id);
  const dialog = page.locator("#w02");
  const feed = dialog.locator(".w-feed");
  await expect(feed.getByRole("link", { name: oldUrl, exact: true })).toBeVisible({ timeout: 25000 });
  await expect(feed.locator(".jiku-fence")).toHaveCount(0);
  const options = feed.getByRole("group", { name: "担当AIの返信候補" });
  await expect(options.getByRole("button")).toHaveText(replyOptions);
  await page.unroute("**/task-message.wasm");
  await page.reload();
  const links = feed.getByRole("link");
  await expect(links).toHaveCount(3);
  await expect(feed.getByRole("link", { name: oldUrl, exact: true })).toHaveAttribute("href", oldUrl);
  await expectNewTab(page, feed.getByRole("link", { name: oldUrl, exact: true }), oldUrl);
  await expectNewTab(page, feed.getByRole("link", { name: "プルリク" }), "https://example.com/pr");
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


test("Todoの確認と返信の本文を共通表示し、安全なリンクを別タブで開く", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await login(page, "todo-message@example.test");
  const agent = await registerAgent(page, "Todo 表示テスト");
  const api = agentClient(page, agent.token);
  const task = await api("", { title: "Todo のリンク確認" }, 201);
  const id = "/" + task.id;
  await api(id + "/claim", {});
  const bare = "https://example.com/todo/" + "long".repeat(26);
  const question = [
    bare,
    "[設計資料](https://example.com/todo-spec)",
    '<img src=x> [不可](javascript:alert%281%29) [認証](https://user@unsafe.example)',
    '```jiku',
    '[[overview #todo]] "確認の流れ"',
    '```',
  ].join("\n");
  await api(id + "/questions", { version: 1, message: question });

  let finishWasm!: () => void;
  const wasmGate = new Promise<void>((resolve) => { finishWasm = resolve; });
  try {
    await page.route("**/task-message.wasm", async (route) => {
      await wasmGate;
      await route.continue();
    });
    await page.reload();
    const cards = page.locator("#cards");
    const body = cards.locator(".question");
    const field = cards.getByRole("textbox");
    const answer = "リンクを確認しました。\n[返信の成果物](https://example.com/todo-reply)";
    await expect(body).toContainText(bare);
    await field.fill(answer);
    await expect(field).toBeFocused();
    finishWasm();
    await expect(body.locator(".jiku-fence .jk-str")).toContainText("確認の流れ");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(answer);
    await expect(body.locator("img[src=x]")).toHaveCount(0);
    await expect(body.getByRole("link")).toHaveCount(2);
    expect(await body.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expectNewTab(page, body.getByRole("link", { name: bare }), bare);

    await page.setViewportSize({ width: 1280, height: 850 });
    await expect(field).toHaveValue(answer);
    await expectNewTab(page, body.getByRole("link", { name: "設計資料" }), "https://example.com/todo-spec");
    await cards.getByRole("link", { name: /詳細/ }).click();
    await expect(page.locator("#w02")).toBeVisible();
    await page.locator("#w02").getByRole("button", { name: "Todoに戻る" }).click();
    await expect(field).toHaveValue(answer);
    await cards.getByRole("button", { name: "返信", exact: true }).click();
    await page.getByRole("button", { name: "返信済み 1", exact: true }).click();
    await expect(body.locator(".jiku-fence")).toBeVisible();
    const reply = cards.locator(".mine");
    await expectNewTab(page, reply.getByRole("link", { name: "返信の成果物" }), "https://example.com/todo-reply");
    const events = (await api(id)).events;
    expect(events.find((e: { kind: string }) => e.kind === "question").body).toBe(question);
    expect(events.find((e: { kind: string }) => e.kind === "reply").body).toBe(answer);
  } finally {
    finishWasm();
  }
});
