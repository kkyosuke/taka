import { expect, test, type Locator, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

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
  await loginByAPI(page.request, "task-message@example.test");
  const agent = await registerAgent(page, "Jiku 表示テスト");
  const api = agentClient(page, agent.token);
  const task = await api(
    "",
    { title: "Jiku の報告確認", description: "メモ\nhttps://example.com/description" },
    201,
  );
  const id = "/" + task.id;
  await api(id + "/claim", { assignedOnly: false });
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
  await page.goto("/app#tasks/" + task.id);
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
  await expect(feed.locator("a.github-pr")).toHaveText("taka #36");
  await expect(feed.locator("a.github-pr svg")).toBeVisible();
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
  const task = await api("", {
    title: "Todo のリンク確認",
    description: "下調べ\n[作業資料](https://example.com/work)",
  }, 201);
  const id = "/" + task.id;
  await api(id + "/claim", { assignedOnly: false });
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
    const history = cards.locator(".todo-context");
    await expect(history.locator(".instructions")).toBeHidden();
    await history.locator("summary").click();
    await expect(history.getByRole("link", { name: "作業資料" }))
      .toHaveAttribute("href", "https://example.com/work");
    await expect(history.getByRole("link", { name: "作業資料" })).toHaveAttribute("target", "_blank");
    await history.locator("summary").click();
    await expectNewTab(page, body.locator(".todo-question-links").getByRole("link", { name: "example.com", exact: true }), bare);
    await expect(body.locator("img[src=x]")).toHaveCount(0);
    await body.getByRole("button", { name: "全文を表示" }).click();
    await expect(body.getByRole("link")).toHaveCount(2);
    expect(await body.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expectNewTab(page, body.getByRole("link", { name: bare }), bare);

    await field.focus();
    await field.evaluate((textarea: HTMLTextAreaElement) => textarea.setSelectionRange(2, 5));
    await page.setViewportSize({ width: 1280, height: 850 });
    await expect(field).toHaveValue(answer);
    await expect(field).toBeFocused();
    expect(await field.evaluate((textarea: HTMLTextAreaElement) => [textarea.selectionStart, textarea.selectionEnd])).toEqual([2, 5]);
    await expectNewTab(page, body.getByRole("link", { name: "設計資料" }), "https://example.com/todo-spec");
    await cards.getByRole("link", { name: /詳細/ }).click();
    await expect(page.locator("#w02")).toBeVisible();
    await page.locator("#w02").getByRole("button", { name: "Todoに戻る" }).click();
    await expect(field).toHaveValue(answer);
    await cards.getByRole("button", { name: "返信", exact: true }).click();
    await page.getByRole("button", { name: "返信済み 1", exact: true }).click();
    await body.getByRole("button", { name: "全文を表示" }).click();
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

test("定期タスクの作業内容をスマホの詳細で開き、入力はプレーンテキストのままにする", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.190" });
  await page.setViewportSize({ width: 320, height: 800 });
  await login(page, "schedule-message@example.test");
  const agent = await registerAgent(page, "作業内容表示テスト");
  const client = new Client({ name: "schedule-message", version: "1" });
  const plainUrl = "https://example.com/detail/" + "x".repeat(180);
  const description = [
    "1. 成果物を確認する",
    "  2. 変更前の画面と比べる",
    plainUrl,
    "[仕様](https://example.com/requirements)",
    '<img src=x> [不可](javascript:alert%281%29)',
    '```jiku',
    '[[overview #reader]] "定期作業の説明"',
    '[scenario] "' + "長い表示".repeat(45) + '"',
    '```',
    "確認結果を報告してください。",
  ].join("\n");
  let releaseWasm!: () => void;
  const wasmGate = new Promise<void>((resolve) => { releaseWasm = resolve; });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", page.url()), {
        requestInit: { headers: { authorization: "Bearer " + agent.token } },
      }),
    );
    // Simulate a revision that predated structured briefs without weakening
    // the current MCP requirement or rewriting its append-only history.
    const id = crypto.randomUUID();
    const created = Date.now() - 1_000;
    const db = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
    try {
      const owner = db.prepare("SELECT board_id FROM agent WHERE id = ?").get(agent.id);
      expect(owner).toBeDefined();
      db.exec("PRAGMA foreign_keys = ON; BEGIN IMMEDIATE");
      db.prepare("INSERT INTO schedule (id, board_id, created_by, created_at) VALUES (?, ?, ?, ?)")
        .run(id, owner!.board_id, agent.id, created);
      db.prepare(`INSERT INTO schedule_revision (schedule_id, effective_at, board_id, changed_by, enabled, title, description, time_zone, frequency, minute)
        VALUES (?, ?, ?, ?, 1, ?, ?, 'Asia/Tokyo', 'hourly', 0)`)
        .run(id, created, owner!.board_id, agent.id, "読みやすい定期作業", description);
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    await page.route("**/task-message.wasm", async (route) => {
      await wasmGate;
      await route.continue();
    });
    await page.goto("/app?schedule-text-test=1#schedules");
    const card = page.locator("#plan-" + id);
    await card.press("Enter");
    const heading = page.getByRole("heading", { name: "定期タスクの詳細" });
    const work = card.locator(".schedule-description");
    await expect(work).toBeVisible();
    expect(await work.textContent()).toContain("確認する\n  2.");
    await heading.evaluate((node) => node.setAttribute("data-test-original", "true"));
    releaseWasm();

    await expect(work.locator(".jiku-fence .jk-str").first()).toContainText("定期作業の説明");
    await expect(heading).toBeFocused();
    await expect(heading).toHaveAttribute("data-test-original", "true");
    await expect(card).toHaveRole("article");
    await page.evaluate(() =>
      (window as typeof window & {
        takaBoard: { sync(force: boolean): Promise<unknown> };
      }).takaBoard.sync(true),
    );
    await expect(heading).toBeFocused();
    await expect(heading).toHaveAttribute("data-test-original", "true");
    await expect(work.getByRole("link")).toHaveCount(2);
    await expect(work.locator("img, script")).toHaveCount(0);
    expect(await work.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await expectNewTab(page, work.getByRole("link", { name: "仕様" }), "https://example.com/requirements");
    const saved = await client.callTool({ name: "list_schedules", arguments: {} });
    expect(saved.structuredContent).toMatchObject({ schedules: [{ id, description }] });

    await page.locator("nav").getByRole("link", { name: "タスク一覧" }).click();
    await page.getByRole("link", { name: "タスクを追加" }).click();
    const editor = page.locator("#page-create");
    await editor.getByLabel("タイトル").fill("手入力の作業内容");
    const input = editor.locator("textarea[name=description]");
    await input.fill(description);
    await expect(input).toHaveValue(description);
    await expect(editor.locator(".jiku-fence, a[href*='requirements']")).toHaveCount(0);
    await editor.getByRole("button", { name: "依頼を登録" }).click();
    const detail = page.locator("#w02");
    await expect(detail.locator(".w-summary .jiku-fence .jk-str").first()).toContainText("定期作業の説明");
    await expect(detail.getByRole("link", { name: "仕様" })).toHaveAttribute("target", "_blank");
    await detail.getByRole("button", { name: "依頼を編集" }).click();
    await expect(page.locator("#request-editor").locator("textarea[name=description]")).toHaveValue(description);
  } finally {
    releaseWasm();
    await client.close();
  }
});

test("一覧の説明と進捗にも安全なリンクを表示し、詳細と別々に開ける", async ({ page }) => {
  await loginByAPI(page.request, "task-list-links@example.test");
  const agent = await registerAgent(page, "一覧リンク確認");
  const api = agentClient(page, agent.token);
  const bare = "https://example.com/board-progress";
  const labeled = "https://example.com/board-description";
  await api("", {
    title: "説明のリンクを確認",
    description: `[資料を開く](${labeled}) [危険](javascript:alert(1)) <img src=x>`,
  }, 201);
  const task = await api("", { title: "進捗のリンクを確認" }, 201);
  await api("/" + task.id + "/claim", { assignedOnly: false });
  await api("/" + task.id + "/progress", {
    version: 1,
    message: ["進捗です", bare, "```jiku", '[[overview #progress]] "変更内容"', "```"].join("\n"),
  });

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto("/app?task-list-links=1#tasks");
    const layout = page.locator(width === 390 ? "#list" : "#board");
    const progress = layout.locator("article.task-list-card").filter({ hasText: "進捗のリンクを確認" });
    const description = layout.locator("article.task-list-card").filter({ hasText: "説明のリンクを確認" });
    await expect(progress.locator(".jiku-fence .jk-str")).toContainText("変更内容");
    await expect(description.locator(".task-list-message")).toContainText("危険");
    await expect(description.getByRole("link", { name: "危険" })).toHaveCount(0);
    await expect(description.locator("img[src=x]")).toHaveCount(0);
    await expect(layout.locator("a a")).toHaveCount(0);
    if (width === 390) {
      // The Jiku block makes this card taller than the mobile preview limit.
      // Keep testing the actual outbound link and its tab/rel attributes after expansion.
      await expect(progress.getByRole("link", { name: bare })).toBeHidden();
      await progress.getByText("本文を表示", { exact: true }).click();
    }
    await expectNewTab(page, progress.getByRole("link", { name: bare }), bare);
    await expectNewTab(page, description.getByRole("link", { name: "資料を開く" }), labeled);
    await progress.getByRole("link", { name: "進捗のリンクを確認" }).click();
    const detail = page.locator("#w02");
    await expect(detail.getByRole("heading", { name: "進捗のリンクを確認" })).toBeVisible();
    await detail.getByRole("button", { name: "タスク一覧に戻る" }).click();
    await expect(layout).toBeVisible();
  }
});


test("構造化した定期作業を3つの見出しで安全に表示する", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.239" });
  await page.setViewportSize({ width: 320, height: 800 });
  await login(page, "schedule-brief-reader@example.test");
  const agent = await registerAgent(page, "定期作業の構造確認");
  const client = new Client({ name: "schedule-brief-reader", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", page.url()), {
        requestInit: { headers: { authorization: "Bearer " + agent.token } },
      }),
    );
    const created = await client.callTool({
      name: "create_schedule",
      arguments: {
        title: "定期チェック",
        brief: {
          goal: "定期結果を確認 <img src=x>",
          work: "[作業手順](https://example.com/checklist)",
          done: "結果の差分を記録 [不可](javascript:alert%281%29)",
        },
        time_zone: "Asia/Tokyo",
        rule: { frequency: "hourly", minute: 0 },
      },
    });
    expect(created.isError).toBeFalsy();
    const { id } = created.structuredContent as { id: string };
    await page.goto("/app?schedule-brief-test=1#schedules");
    const card = page.locator("#plan-" + id);
    await card.press("Enter");
    const heading = page.getByRole("heading", { name: "定期タスクの詳細" });
    const body = card.locator(".schedule-brief");
    await expect(body.locator("dt")).toHaveText(["目的", "作業", "完了条件"]);
    await expect(body.locator("dd").first()).toContainText("定期結果を確認 <img src=x>");
    await expect(body.locator("dd").last()).toContainText("結果の差分を記録");
    await expect(body.getByRole("link")).toHaveCount(1);
    await expect(body.locator("img, script")).toHaveCount(0);
    await expect(heading).toBeFocused();
    await expect(card).toHaveRole("article");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await card.screenshot({ path: test.info().outputPath("schedule-brief-320.png") });
    await expectNewTab(page, body.getByRole("link", { name: "作業手順" }), "https://example.com/checklist");
    await page.setViewportSize({ width: 1280, height: 850 });
    await expect(body.locator("dt")).toHaveText(["目的", "作業", "完了条件"]);
    await card.screenshot({ path: test.info().outputPath("schedule-brief-1280.png") });
  } finally {
    await client.close();
  }
});
