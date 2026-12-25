import { expect, test } from "@playwright/test";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.65" } });

for (const width of [390, 1280]) {
  test(`MCP 接続設定で対象を確認して削除し、履歴を維持する（${width}px）`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await login(page, `agent-delete-${width}@example.test`);
    const headers = { origin: new URL(page.url()).origin };
    await page.request.patch("/api/tasks/notifications", { headers, data: { topic: "completion", enabled: false } });
    const agent = await registerAgent(page, "調査チーム <A>");
    const other = await registerAgent(page, "レビュー担当");
    const api = agentClient(page, agent.token);
    const task = await api("", { title: "調査結果のまとめ" }, 201);
    await api("/" + task.id + "/claim", { assignedOnly: false });
    await api("/" + task.id + "/complete", { version: 1, message: "調査完了" });
    const path = "/agents/" + agent.id;
    await api(path, undefined, 403, "DELETE");
    expect((await page.request.delete("/api/tasks" + path, {
      headers: { origin: "https://invalid.example" },
    })).status()).toBe(403);

    await page.goto("/app?manage#agents");
    const selected = page.locator(`a[href="#mcp/${agent.id}"]`);
    await selected.click();
    const remove = page.getByRole("button", { name: "エージェントを削除", exact: true });
    await remove.scrollIntoViewIfNeeded();
    await capture(page, "agent-delete-" + width);
    await remove.click();
    const dialog = page.getByRole("dialog", { name: "エージェントを削除しますか？" });
    await expect(dialog).toContainText("調査チーム <A>");
    await expect(dialog).toContainText("API キー");
    await expect(dialog).toContainText("OAuth");
    await capture(page, "agent-confirm-" + width);
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(remove).toBeFocused();
    await api("");
    await remove.click();
    const confirm = dialog.getByRole("button", { name: "削除する" });
    await page.route("**/api/tasks" + path, route => route.abort(), { times: 1 });
    await confirm.click();
    await expect(dialog.getByRole("alert")).toContainText("もう一度");
    await api("");
    await confirm.click();
    await expect(page).toHaveURL(/#agents$/);
    await expect(page.locator(".s-list-heading h2")).toHaveText("エージェント一覧 1");
    await expect(selected).toHaveCount(0);
    await expect(page.locator(`a[href="#mcp/${other.id}"]`)).toBeVisible();
    await api("", undefined, 401);
    await agentClient(page, other.token)("");
    expect((await page.request.delete("/api/tasks" + path, { headers })).status()).toBe(404);
    await page.goto("/app?manage#tasks/" + task.id);
    await expect(page.locator("#w02 .w-author").last()).toContainText("調査チーム <A>（削除済み）");
    await expect(page.locator("#w02")).toContainText("調査完了");
    await capture(page, "agent-history-" + width);
    await page.goto("/app?manage#mcp/" + agent.id);
    await expect(page.getByText("エージェントが見つかりません。")).toBeVisible();
    await expect(remove).toHaveCount(0);
  });
}

test("削除を二重送信せず、削除後の再取得が失敗しても一覧から外して読み込みだけ再試行する", async ({ page }) => {
  await loginByAPI(page.request, "agent-delete-refresh@example.test");
  const agent = await registerAgent(page, "調査担当");
  await page.goto("/app?manage#mcp/" + agent.id);
  await page.getByRole("button", { name: "エージェントを削除" }).click();
  const dialog = page.getByRole("dialog", { name: "エージェントを削除しますか？" });
  const confirm = dialog.getByRole("button", { name: "削除する" });
  const gate = Promise.withResolvers<void>();
  let requests = 0;
  await page.route("**/api/tasks/agents/" + agent.id, async route => {
    requests++;
    await gate.promise;
    await route.continue();
  });
  await page.route("**/api/tasks/board", route => route.abort(), { times: 1 });
  try {
    await confirm.click();
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
  } finally {
    gate.resolve();
  }
  await expect(page).toHaveURL(/#agents$/);
  await expect(page.locator(".s-list-heading h2")).toHaveText("エージェント一覧 0");
  const banner = page.locator("#load-state");
  await expect(banner).toContainText("保存しました");
  await banner.getByRole("button", { name: "再読み込み" }).click();
  await expect(banner).toBeHidden();
  expect(requests).toBe(1);
  await agentClient(page, agent.token)("", undefined, 401);
});

test("削除の確認中に AI が着手したら接続と担当を維持し、中止後は最後の AI も削除できる", async ({ page }) => {
  await loginByAPI(page.request, "agent-delete-conflict@example.test");
  const agent = await registerAgent(page, "調査担当");
  const api = agentClient(page, agent.token);
  const task = await api("", { title: "新商品の調査" }, 201);
  await page.goto("/app?manage#mcp/" + agent.id);
  const remove = page.getByRole("button", { name: "エージェントを削除" });
  await remove.click();
  await api("/" + task.id + "/claim", { assignedOnly: false });
  const dialog = page.getByRole("dialog", { name: "エージェントを削除しますか？" });
  const confirm = dialog.getByRole("button", { name: "削除する" });
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText("進行中");
  await page.keyboard.press("Escape");
  await expect(remove).toBeDisabled();
  const work = page.getByRole("link", { name: /新商品の調査.*進行中/ });
  await work.scrollIntoViewIfNeeded();
  await capture(page, "agent-busy-390");
  await work.click();
  await expect(page.locator("#w02")).toContainText("新商品の調査");
  await api("/" + task.id);
  const result = await page.request.post("/api/tasks/" + task.id + "/cancel", {
    headers: { origin: new URL(page.url()).origin }, data: { version: 1 },
  });
  expect(result.ok()).toBe(true);
  await page.goto("/app?cancelled#mcp/" + agent.id);
  await remove.click();
  await confirm.click();
  await expect(page).toHaveURL(/#agents$/);
  await expect(page.getByText("エージェントはまだありません。")).toBeVisible();
  await page.reload();
  await expect(page.locator(".s-list-heading h2")).toHaveText("エージェント一覧 0");
});

test("担当タスクは件数だけ表示し、開閉とフォーカスを更新後も維持する", async ({
  page,
}) => {
  await login(page, "agent-disclosure@example.test");
  // Keep this UI fixture's question out of the later notification test's batch.
  const preference = await page.request.patch("/api/tasks/notifications", {
    headers: { origin: new URL(page.url()).origin },
    data: { topic: "question", enabled: false },
  });
  expect(preference.ok()).toBe(true);
  const active = await registerAgent(page, '担当 AI "A"');
  const quiet = await registerAgent(page, "待機 AI");
  const api = agentClient(page, active.token);
  const first = await api("", { title: "確認が必要なタスク" }, 201);
  await api("/" + first.id + "/claim", { assignedOnly: false });
  await api("/" + first.id + "/questions", {
    version: 1,
    message: "確認をお願いします",
  });

  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/app#agents");
  await page.reload();
  const card = page.locator(`a[href="#mcp/${active.id}"]`);
  const empty = page.locator(`a[href="#mcp/${quiet.id}"]`);
  const details = page.locator(`[data-agent-work="${active.id}"]`);
  const summary = details.locator("summary");
  const task = page.getByRole("link", { name: /確認が必要なタスク.*返信待ち/ });
  await expect(card).toContainText('担当 AI "A"');
  await expect(empty).toContainText("待機 AI");
  await expect(empty).toContainText("担当巡回 未確認");
  await expect(empty).not.toContainText(/進行中 0|確認待ち 0/);
  await expect(page.locator(`[data-agent-work="${quiet.id}"]`)).toHaveCount(0);
  await expect(page.locator(".s-agent-tasks")).toHaveCount(1);
  await expect(summary).toHaveAccessibleName(/担当 AI "A".*進行中 0・確認待ち 1/);
  await expect(task).toBeHidden();
  await card.focus();
  await page.keyboard.press("Tab");
  await expect(summary).toBeFocused();
  await page.keyboard.press("Space");
  await expect(task).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(task).toBeFocused();

  const second = await api("", { title: "進行中の追加タスク" }, 201);
  await api("/" + second.id + "/claim", { assignedOnly: false });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(summary).toContainText("進行中 1・確認待ち 1");
  await expect(page.getByRole("link", { name: /進行中の追加タスク/ })).toBeVisible();
  await expect(task).toBeFocused();

  await summary.press("Enter");
  await expect(task).toBeHidden();
  await summary.press("Enter");
  await task.click();
  await expect(page.locator("#w02")).toContainText("確認をお願いします");
  await page.goto("/app#agents");
  await card.click();
  await expect(page.getByRole("heading", { name: "MCP接続設定" })).toBeVisible();
});

test("接続ガイドはホバー・押下で行全体を塗らず、キーボードで開ける", async ({
  page,
}) => {
  await loginByAPI(page.request, "agent-guide@example.test");
  await page.setViewportSize({ width: 1200, height: 720 });
  await page.goto("/app#agents");
  await expect(page.locator(".s-list-heading h2")).toHaveText("エージェント一覧 0");
  const guide = page.getByRole("link", { name: "プラグインの接続ガイド" });
  await expect(guide).toBeVisible();
  const background = await guide.evaluate((link) => getComputedStyle(link).backgroundColor);
  await guide.hover();
  await expect(guide).toHaveCSS("background-color", background);
  await expect(guide.locator("strong")).toHaveCSS("text-decoration-line", "underline");
  await page.mouse.down();
  await expect(guide).toHaveCSS("background-color", background);
  await page.mouse.move(1, 1);
  await page.mouse.up();

  await page.getByRole("button", { name: "エージェントを追加" }).focus();
  await page.keyboard.press("Tab");
  await expect(guide).toBeFocused();
  await expect(guide).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/#plugins$/);
  await expect(page.getByRole("banner").getByRole("link", { name: "ボードを開く" })).toHaveAttribute("href", "/app");
});
