import { capture } from "./workflow";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.225" } });

test("先行完了・進行中停滞はスマホのお知らせに集約し、確認済みをタブ間で共有する", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await login(page, "todo-notices@example.test");
  const origin = new URL(page.url()).origin;
  const quiet = await page.request.patch("/api/tasks/notifications", {
    headers: { origin }, data: { topic: "completion", enabled: false },
  });
  expect(quiet.ok()).toBe(true);
  const agent = await registerAgent(page, "専用担当");
  const api = agentClient(page, agent.token);
  const first = await api("", { title: "一番目の先行" }, 201);
  const second = await api("", { title: "最後の先行" }, 201);
  const next = await api("", { title: "先行がなくなる作業", dependencyIds: [first.id, second.id] }, 201);
  for (const id of [first.id, second.id]) await api("/" + id + "/claim", { assignedOnly: false });
  await page.goto("/app?notifications#todo");
  const region = page.locator("#todo-notices");
  await expect(region).toBeHidden();
  await expect(page.getByRole("heading", { name: /お疲れさま/ })).toBeVisible();
  await api("/" + first.id + "/complete", { version: 1, message: "完了" });
  await page.reload();
  await expect(page.getByRole("heading", { name: /お疲れさま/ })).toBeVisible();
  await expect(region).toBeHidden();
  await page.goto("/app#tasks/" + next.id);
  await expect(page.locator("#w02")).toContainText("先行タスク待ち 1件");
  await api("/" + second.id + "/complete", { version: 1, message: "完了" });

  const older = randomUUID();
  const at = Date.now() - 2 * 3_600_000;
  const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    sqlite.prepare("INSERT INTO task(id,board_id,title,description,created_at,created_by) SELECT ?,board_id,'進行中の停滞','',?,id FROM agent WHERE id=?").run(older, at, agent.id);
    sqlite.prepare("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES(?,?,1,'claim',?,?)").run(randomUUID(), older, at + 1, agent.id);
  } finally {
    sqlite.close();
  }
  await page.goto("/app?notices-ready#todo");
  await expect(region.locator("summary")).toHaveText(/タスクのお知らせ\s*2/);
  await expect(region).toBeHidden();
  await expect(page.getByRole("heading", { name: /お疲れさま/ })).toBeVisible();
  const noticeTab = page.locator("#mobile-notices-link");
  const badge = noticeTab.locator("#mobile-notice-count");
  await expect(badge).toHaveText("2");
  await noticeTab.press("Enter");
  const heading = page.locator("#notice-heading");
  await expect(heading).toBeFocused();
  await expect(region).toBeVisible();
  const dependency = region.locator("li").filter({ hasText: "先行がなくなる作業" });
  const stalled = region.locator("li").filter({ hasText: "進行中の停滞" });
  await expect(dependency).toContainText("引き受け候補になりました");
  await expect(dependency.getByRole("link")).toHaveAttribute("href", new RegExp("#notices/" + next.id + "$"));
  await expect(stalled).toContainText("1時間以上、進捗の報告がありません");
  await capture(page, "notices-320");
  await expect(dependency.getByRole("button")).toHaveCSS("width", "44px");
  expect((await region.boundingBox())!.width).toBeLessThanOrEqual(320);
  await api("/todo-notices", { kind: "dependency", taskId: next.id, eventId: "not-owner" }, 403);

  const dismiss = dependency.getByRole("button", { name: /確認済みにする/ });
  await dismiss.focus();
  await page.keyboard.press("Enter");
  await expect(dependency).toHaveCount(0);
  await expect(heading).toBeFocused();
  await expect(badge).toHaveText("1");
  await expect(page.locator("#notice-unread")).toHaveText("未確認 1件");
  const undo = page.getByRole("button",{name:"元に戻す",exact:true});
  await capture(page,"undo-notice");
  await page.route("**/api/tasks/todo-notices",r=>r.fulfill({status:503,json:{error:"もう一度お試しください"}}),{times:1});
  await undo.click();
  await expect(page.getByText("もう一度お試しください")).toBeVisible();
  await expect(badge).toHaveText("1");
  await undo.click();
  await expect(dependency).toBeVisible();
  await expect(badge).toHaveText("2");
  await expect(page.locator("#notice-unread")).toHaveText("未確認 2件");
  await expect(stalled).toBeVisible();
  await page.reload();
  await expect(dependency).toBeVisible();
  await dismiss.click();
  await expect(badge).toHaveText("1");
  const other = await page.context().newPage();
  try {
    await other.setViewportSize({ width: 1280, height: 844 });
    await other.goto("/app?other-tab#todo");
    const another = other.locator("#todo-notices");
    await expect(another.locator("summary")).toHaveText(/タスクのお知らせ\s*1/);
    await another.locator("summary").click();
    await expect(another.getByRole("link", { name: "進行中の停滞" })).toBeVisible();
    await expect(another.getByRole("link", { name: "先行がなくなる作業" })).toHaveCount(0);
    await another.getByRole("button", { name: /確認済みにする/ }).click();
    await expect(another).toBeHidden();
    await expect(other.getByRole("heading", { name: "おつかれさま。" })).toBeVisible();
  } finally {
    await other.close();
  }
  await page.reload();
  await expect(page.getByText("新しいお知らせはありません")).toBeVisible();
  await expect(badge).toBeHidden();
  await page.goto("/app#todo");
  await expect(page.getByRole("heading", { name: /お疲れさま/ })).toBeVisible();
  await expect(region).toBeHidden();
});
