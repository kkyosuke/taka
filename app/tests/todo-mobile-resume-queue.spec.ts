import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ reducedMotion: "reduce", extraHTTPHeaders: { "x-forwarded-for": "192.0.2.142" } });

test("スマホのTodoではAI再開待ちを表示せず、人の返信と停滞の通知を保つ", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "mobile-resume-queue@example.test");
  const origin = new URL(page.url()).origin;
  const quiet = await page.request.patch("/api/tasks/notifications", {
    headers: { origin }, data: { topic: "question", enabled: false },
  });
  expect(quiet.ok()).toBe(true);
  const agent = await registerAgent(page, "サンプルAI");
  const api = agentClient(page, agent.token);
  const resumeTitle = "返信済みのサンプル作業";
  const waiting = await api("", { title: resumeTitle }, 201);
  await api("/" + waiting.id + "/claim", { assignedOnly: false });
  const question = await api("/" + waiting.id + "/questions", { version: 1, message: "内容を確認できますか？" });
  const reply = await page.request.post("/api/tasks/" + waiting.id + "/replies", {
    headers: { origin },
    data: { version: 2, questionId: question.latestEventId, message: "確認しました。" },
  });
  expect(reply.ok()).toBe(true);

  const older = randomUUID();
  const at = Date.now() - 2 * 3_600_000;
  const db = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    db.prepare("INSERT INTO task(id,board_id,title,description,created_at,created_by) SELECT ?,board_id,'進捗の確認が必要な作業','',?,id FROM agent WHERE id=?").run(older, at, agent.id);
    db.prepare("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES(?,?,1,'claim',?,?)").run(randomUUID(), older, at + 1, agent.id);
  } finally {
    db.close();
  }

  const todo = page.locator("#page-todo");
  const queue = todo.locator("#work-queue");
  const notices = page.locator("#todo-notices");
  const screenshot = async (state: string) => {
    if (process.env.TAKA_TODO_QUEUE_EVIDENCE)
      await page.screenshot({ path: test.info().outputPath(state + ".png") });
  };
  await page.goto("/app?queue-empty#todo");
  await expect(todo.locator("#todo-greeting-count")).toHaveText(/返信待ち\s*0件/);
  await expect(todo.getByRole("link", { name: "タスク一覧へ" })).toBeVisible();
  await expect(notices).toBeHidden();
  await expect(notices).toContainText("進捗の確認が必要な作業");
  await expect(queue.locator("summary")).toHaveText(/AI の再開待ち\s*1件/);
  await expect(queue).toBeHidden();
  await expect(todo.getByText("進み具合が気になる仕事", { exact: false })).toHaveCount(0);
  await screenshot("todo-empty-390");

  const human = await api("", { title: "人の確認が必要なサンプル" }, 201);
  await api("/" + human.id + "/claim", { assignedOnly: false });
  await api("/" + human.id + "/questions", { version: 1, message: "見出しの文言を確認してください。" });
  await page.goto("/app?queue-populated#todo");
  await expect(todo.locator("#cards textarea")).toBeVisible();
  await expect(page.locator("#badge")).toHaveText("1");
  await expect(queue).toBeHidden();
  await expect(notices).toBeHidden();
  await expect(notices).toContainText("進捗の確認が必要な作業");
  await expect(todo.getByText("進み具合が気になる仕事", { exact: false })).toHaveCount(0);
  await screenshot("todo-populated-390");
  await page.setViewportSize({ width: 320, height: 740 });
  await expect(todo.locator("#cards textarea")).toBeVisible();
  await expect(queue).toBeHidden();

  const noticeTab = page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: /お知らせ/ });
  await expect(noticeTab.locator("#mobile-notice-count")).toHaveText("1");
  await noticeTab.click();
  await expect(notices.getByRole("link", { name: "進捗の確認が必要な作業" })).toBeVisible();

  await page.goto("/app#tasks");
  await expect(page.locator("#stall-alert")).toBeVisible();
  const mobileResume = page.locator("#list").getByRole("region", { name: /^AIの再開待ち/ });
  const link = mobileResume.getByRole("link", { name: resumeTitle, exact: true });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page.locator("#w02")).toContainText("AI の再開を待っています");

  await page.setViewportSize({ width: 1256, height: 844 });
  await page.goto("/app?queue-desktop#todo");
  await expect(queue.locator("summary")).toBeVisible();
  await queue.locator("summary").click();
  await expect(queue.getByRole("link", { name: new RegExp(resumeTitle) })).toBeVisible();
});
