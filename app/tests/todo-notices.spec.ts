import { capture, fetchUnconditional } from "./workflow";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";
import { readable, setDarkMode } from "./contrast";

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
  await expect(dependency.locator('[data-notice-type="dependency"]')).toHaveText("先行タスク完了");
  await expect(dependency).toContainText("引き受け候補になりました");
  await expect(dependency.getByRole("link")).toHaveAttribute("href", new RegExp("#notices/" + next.id + "$"));
  await expect(stalled.locator('[data-notice-type="stalled"]')).toHaveText("作業の停滞");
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
    await expect(another.locator('[data-notice-type="stalled"]')).toBeVisible();
    await expect(another.locator('[data-notice-type="stalled"]')).toHaveText("作業の停滞");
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

test("お知らせ画面で朝の報告・AIへの指示の改善・自動更新・作業の停滞・先行タスク完了の5種別が一目で判別できる（ライト／ダーク・PC）", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "todo-notices-kinds@example.test");
  const origin = new URL(page.url()).origin;
  const headers = { origin };

  const agent = await registerAgent(page, "開発AI");
  const api = agentClient(page, agent.token);
  const projRes = await page.request.post("/api/tasks/projects", {
    headers,
    data: { name: "決済アプリ", color: "#205bda" },
  });
  expect(projRes.ok()).toBe(true);
  const project = await projRes.json();

  // 先行タスク完了通知
  const prereq = await api("", { title: "API設計レビュー" }, 201);
  const readyTask = await api("", { title: "決済APIの結合テスト", dependencyIds: [prereq.id] }, 201);
  await api("/" + prereq.id + "/claim", { assignedOnly: false });
  await api("/" + prereq.id + "/complete", { version: 1, message: "設計完了" });

  // 停滞通知 + AIへの指示の改善（都度確認）+ 自動更新通知
  const learnTask = await api("", { title: "エラー表示のガイドライン整備", projectId: project.id }, 201);
  await api("/" + learnTask.id + "/claim", { assignedOnly: false });
  await api("/" + learnTask.id + "/complete", { version: 1, message: "完了" });

  const { boardId } = await (await page.request.get("/api/tasks/instructions")).json();
  const stalledId = randomUUID();
  const now = Date.now();
  const twoHoursAgo = now - 2 * 3_600_000;
  const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    sqlite.prepare("INSERT INTO task(id,board_id,title,description,created_at,created_by) VALUES(?,?,?,?,?,?)")
      .run(stalledId, boardId, "DBマイグレーション検証", "", twoHoursAgo, agent.id);
    sqlite.prepare("INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id) VALUES(?,?,1,'claim',?,?)")
      .run(randomUUID(), stalledId, twoHoursAgo + 1, agent.id);
    sqlite.prepare(`
      INSERT INTO instruction_learning_proposal
        (id, board_id, task_id, project_id, hook, reason, policy, previous_instructions, applied_instructions, base_version, applied_version, status, created_at)
      VALUES (?, ?, ?, NULL, 'before_review', '検証結果の記載漏れが指摘された。', '確認依頼にはテスト件数と検証結果を必ず添える。', NULL, NULL, 1, NULL, 'pending', ?)
    `).run(randomUUID(), boardId, learnTask.id, now);
    sqlite.prepare(`
      INSERT INTO instruction_learning_proposal
        (id, board_id, task_id, project_id, hook, reason, policy, previous_instructions, applied_instructions, base_version, applied_version, status, created_at)
      VALUES (?, ?, ?, ?, 'on_resume', '再開時の差分確認を徹底するよう指摘された。', '再開時は差分とテストを必ず確認する。', '', '再開時は差分とテストを必ず確認する。', 1, 2, 'auto_applied', ?)
    `).run(randomUUID(), boardId, learnTask.id, project.id, now - 1000);
  } finally {
    sqlite.close();
  }

  // 朝の報告も同時に表示するため朝 07:30（JST）固定＋前日作成タスクに見せる
  await page.clock.setFixedTime(new Date("2026-12-21T07:30:00+09:00"));
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.today = "2026-12-21";
    if (data.tasks?.length) data.tasks[0].createdAt = "2026-12-19T10:00:00.000Z";
    await route.fulfill({ response, json: data });
  });

  // 1) モバイル ライトモード（390px）
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));
  await page.goto("/app?notice-kinds-light#notices");
  const morningBadge = page.locator('#morning-report [data-notice-type="morning"]');
  const proposalBadge = page.locator('#todo-notices [data-notice-type="instruction_proposal"]');
  const autoBadge = page.locator('#todo-notices [data-notice-type="instruction_auto_applied"]');
  const stalledBadge = page.locator('#todo-notices [data-notice-type="stalled"]');
  const depBadge = page.locator('#todo-notices [data-notice-type="dependency"]');

  await expect(page.locator("#mobile-sky")).not.toHaveAttribute("data-light", "night");
  await expect(morningBadge).toHaveText("朝の報告");
  await expect(proposalBadge).toHaveText("AIへの指示の改善");
  await expect(autoBadge).toHaveText("AIへの指示を自動更新");
  await expect(stalledBadge).toHaveText("作業の停滞");
  await expect(depBadge).toHaveText("先行タスク完了");
  for (const b of [morningBadge, proposalBadge, autoBadge, stalledBadge, depBadge]) {
    await expect(b).toBeVisible();
    await readable(b);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const row of [page.locator("#morning-report"), page.locator("#todo-notices li").first()]) {
    expect(await row.evaluate(el => getComputedStyle(el, "::before").content)).toBe("none");
  }
  await capture(page, "notices-types-light-390");

  // 2) モバイル ダークモード（390px）
  await setDarkMode(page);
  await page.goto("/app?notice-kinds-dark#notices");
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  for (const b of [morningBadge, proposalBadge, autoBadge, stalledBadge, depBadge]) {
    await expect(b).toBeVisible();
    await readable(b);
  }
  await expect(page.locator("#morning-report")).not.toHaveCSS("background-color", "rgb(255, 255, 255)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await capture(page, "notices-types-dark-390");

  // 3) PC 表示（1280px）でも #todo-notices 内に種別バッジが表示される
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto("/app?notice-kinds-pc#todo");
  const pcNotices = page.locator("#todo-notices");
  await expect(pcNotices.locator("summary")).toContainText("4");
  await pcNotices.locator("summary").click();
  for (const b of [proposalBadge, autoBadge, stalledBadge, depBadge]) {
    await expect(b).toBeVisible();
    await readable(b);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await capture(page, "notices-types-pc-1280");
  expect(readyTask.id).toBeTruthy();
});

