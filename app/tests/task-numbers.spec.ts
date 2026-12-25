import { chooseOption } from "./board-choice";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.221" } });
test("タスク番号はスマホ・PCの一覧、詳細、Todoで同じで一覧の順序に左右されない", async ({ page }) => {
  await login(page, "task-number-ui@example.test");
  const origin = new URL(page.url()).origin;
  const quiet = await page.request.patch("/api/tasks/notifications", {
    headers: { origin }, data: { topic: "question", enabled: false },
  });
  expect(quiet.ok()).toBe(true);
  const agent = await registerAgent(page, "番号担当");
  const api = agentClient(page, agent.token);
  await api("", { title: "番号1" }, 201);
  const task = await api("", { title: "番号2" }, 201);
  expect(task.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(task.number).toBeUndefined();
  await api("/" + task.id + "/claim", { assignedOnly: false });
  await api("/" + task.id + "/questions", { version: 1, message: "番号を確認" });
  await page.reload();
  for (const [width, listing] of [[320, "#list"], [1280, "#board"]] as const) {
    await page.setViewportSize({ width, height: 840 });
    await page.goto("/app#tasks");
    const visibleList = page.locator(listing);
    const taskCard = visibleList.locator(".task-list-card").filter({ has: page.getByRole("link", { name: "番号2" }) });
    await expect(taskCard.locator(".task-number")).toHaveText("#2");
    await taskCard.getByRole("link", { name: "番号2" }).click();
    expect(page.url()).toContain("/app#tasks/" + task.id);
    await expect(page.locator("#w02 .task-number")).toHaveText("#2");
    await page.goto("/app#todo");
    await expect(page.locator("#cards .task-number")).toHaveText("#2");
  }
  await page.goto("/app#tasks");
  await page.getByRole("searchbox").fill("#2");
  await expect(page.locator("#board").getByRole("link", { name: "番号2" })).toHaveCount(1);
  await expect(page.locator("#board").getByRole("link", { name: "番号1" })).toHaveCount(0);
});

test("同名の完了タスクを履歴から番号で探し代表に選べる", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 });
  await login(page, "task-number-history@example.test");
  const origin = new URL(page.url()).origin;
  const quiet = await page.request.patch("/api/tasks/notifications", {
    headers: { origin }, data: { topic: "completion", enabled: false },
  });
  expect(quiet.ok()).toBe(true);
  const agent = await registerAgent(page, "番号担当");
  const api = agentClient(page, agent.token);
  const old = randomUUID();
  const title = "同じ名前のタスク";
  const earlier = Date.now() - 2 * 86400_000;
  const db = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    db.prepare("INSERT INTO task(id,board_id,title,description,created_at,created_by) SELECT ?,board_id,?,'',?,id FROM agent WHERE id=?").run(old, title, earlier, agent.id);
    const event = db.prepare("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id,body) VALUES (?,?,?,?,?,?,?)");
    event.run(randomUUID(), old, 1, "claim", earlier + 1, agent.id, null);
    event.run(randomUUID(), old, 2, "complete", earlier + 2, agent.id, "完了");
  } finally {
    db.close();
  }
  const active = await api("", { title }, 201);
  const member = await api("", { title: "まとめる側" }, 201);
  await page.goto("/app?number-history#tasks");
  const board = page.locator("#board");
  const oldLink = board.locator('a[href="#tasks/' + old + '"]');
  const search = page.getByRole("searchbox", { name: "タスクを検索" });
  await expect(board.getByRole("link", { name: title })).toHaveCount(1);
  await expect(oldLink).toHaveCount(0);
  await search.fill(title);
  await expect(oldLink).toHaveCount(0);
  await search.fill("#1");
  await expect(oldLink).toBeVisible();
  await expect(board.getByRole("link", { name: title })).toHaveCount(1);
  await expect(board.getByRole("button", { name: "過去分を表示" })).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 840 });
  await expect(page.locator('#list a[href="#tasks/' + old + '"]')).toBeVisible();
  await search.clear();
  await expect(page.locator('#list a[href="#tasks/' + old + '"]')).toHaveCount(0);
  await page.goto("/app#tasks/" + member.id);
  const detail = page.locator("#w02");
  await detail.getByRole("button", { name: "同じ作業のタスクをまとめる" }).click();
  const picker = page.getByRole("dialog", { name: "代表タスクを選ぶ" });
  const query = picker.getByRole("searchbox", { name: "タスク名・番号で検索" });
  const target = picker.locator("#duplicate-target");
  await query.fill(title);
  await expect(target.locator("option")).toHaveText(["代表タスクを選択", title + " · #2 · 未着手", title + " · #1 · 完了"]);
  expect(await target.locator("option").evaluateAll((options) => options.map((node) => (node as HTMLOptionElement).value))).toEqual(["", active.id, old]);
  await query.fill("#1");
  await expect(target.locator("option")).toHaveCount(2);
  await chooseOption(target, old);
  await picker.getByRole("button", { name: "まとめる", exact: true }).click();
  await expect(detail.locator('a[href="#tasks/' + old + '"]')).toBeVisible();
});
