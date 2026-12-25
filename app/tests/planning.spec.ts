import { fetchUnconditional } from "./workflow";
import { chooseOption } from "./board-choice";
import { DatabaseSync } from "node:sqlite";
import { test, expect } from "@playwright/test";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.129" } });
test("スマホで親子と先行タスクを指定し、MCPで着手、通信状況を確認してPCで中止・再実行", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await login(page, "plan@example.test");
  const agent = await registerAgent(page, "ハヤテ");
  const api = agentClient(page, agent.token);
  const client = new Client({ name: "planner", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", page.url()), {
      requestInit: { headers: { authorization: "Bearer " + agent.token } },
    }),
  );
  try {
    const prereq = (
      await client.callTool({
        name: "create_task",
        arguments: {
          title: "先行調査",
          priority: "high",
          due_on: "2025-04-01",
        },
      })
    ).structuredContent as { id: string };
    expect(prereq).toMatchObject({
      priority: "high",
      dueOn: "2025-04-01",
      overdue: true,
    });
    const root = await api("", { title: "新機能のリリース" }, 201);
    await page.goto("/app#tasks/" + root.id);
    await page.reload();
    const d = page.locator("#w02");
    const btn = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await btn("＋ サブタスクを追加").click();
    const form = page.locator("#request-editor");
    await form.getByLabel("タイトル").fill("実装する");
    await chooseOption(form.getByLabel("優先度"), "urgent");
    await form.getByLabel("期限").fill("2028-04-30");
    await expect(form.getByRole("combobox", { name: "親タスク" })).toHaveAttribute("data-value",
      root.id,
    );
    await form.getByRole("checkbox", { name: /先行調査/ }).check();
    const shot = (name: string) =>
      page.screenshot({ path: test.info().outputPath(name + ".png") });
    await shot("edit");
    await btn("依頼を登録").click();
    await expect(d.getByRole("heading", { name: "実装する" })).toBeVisible();
    await expect(d).toContainText("先行タスク待ち 1件");
    await expect(d).toContainText("優先度 緊急");
    await expect(d).toContainText("2028/04/30");
    await expect(d.getByRole("link", { name: /新機能/ })).toBeVisible();
    await shot("mobile");
    const taskId = new URL(page.url()).hash.split("/")[1];
    const path = "/" + taskId;
    const children = await client.callTool({
      name: "list_tasks",
      arguments: { parent_id: root.id, priority: "urgent" },
    });
    expect(children.structuredContent).toMatchObject({
      tasks: [{ id: taskId, dependencyIds: [prereq.id] }],
    });
    await api(path + "/claim", { assignedOnly: false }, 409);
    await api("/" + prereq.id + "/claim", { assignedOnly: false });
    await api("/" + prereq.id + "/complete", { version: 1, message: "完了" });
    await api(path + "/claim", { assignedOnly: false });
    await api(path + "/cancel", { version: 1 }, 403);
    await page.goto("/app#agents");
    await page.reload();
    await expect(page.locator("#settings-content")).toContainText("通信あり");
    await page.locator(".s-agent-tasks summary").click();
    await expect(page.locator(".agent-work")).toContainText("実装する");
    await shot("agents");
    await page.locator(".agent-work").click();
    await page.setViewportSize({ width: 1300, height: 860 });
    await expect(d).toContainText("進行中");
    await shot("pc");
    page.on("dialog", (dialog) => dialog.accept());
    await btn("中止する").click();
    await expect(d).toContainText("中止日時");
    await api(path + "/progress", { version: 1, message: "遅延" }, 409);
    await btn("再実行する").click();
    await expect(d).toContainText("再実行元");
    const retryId = new URL(page.url()).hash.split("/")[1];
    expect(retryId).not.toBe(taskId);
    expect(await api("/" + retryId)).toMatchObject({
      retryOf: taskId,
      parentId: root.id,
      priority: "urgent",
      events: [],
    });
    await d.getByRole("link", { name: /新機能/ }).click();
    await expect(d).toContainText("サブタスク");
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});

test("AIの通信だけでは停滞は解消せず、進捗を報告すると解消する", async ({
  page,
}) => {
  await loginByAPI(page.request, "stalled@example.test");
  const agent = await registerAgent(page, "調査 AI");
  const api = agentClient(page, agent.token);
  const db = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  const past = Date.now() - 7200000;
  try {
    db.prepare(
      "INSERT INTO task(id,board_id,title,description,created_by,created_at) SELECT 'slow-work',board_id,'調査結果の整理','',id,? FROM agent WHERE id=?",
    ).run(past, agent.id);
    db.prepare(
      "INSERT INTO task_event(id,task_id,kind,sequence,agent_id,occurred_at) VALUES ('slow-start','slow-work','claim',1,?,?)",
    ).run(agent.id, past);
  } finally {
    db.close();
  }
  expect((await api("/slow-work")).stalled).toBe(true);
  await page.goto("/app#tasks");
  await expect(page.locator("#stall-alert")).toContainText("1 件");
  await expect(page.locator("#list")).toContainText("停滞中");
  await page.screenshot({ path: test.info().outputPath("stalled.png") });
  await page.locator("#stall-alert").click();
  await expect(page.locator("#w02")).toContainText("1時間以上");
  await page.goto("/app#agents");
  await page.locator(".s-agent-tasks summary").click();
  await expect(page.locator(".agent-work")).toContainText("停滞中");
  expect(
    (await api("/slow-work/progress", { version: 1, message: "確認中" }))
      .stalled,
  ).toBe(false);
  await page.goto("/app#tasks");
  await page.reload();
  await expect(page.locator("#list")).toContainText("確認中");
  await expect(page.locator("#stall-alert")).toBeHidden();
});

test("停滞の発生・件数変更・解消で一覧の操作位置が動かない", async ({
  page,
}) => {
  await loginByAPI(page.request, "task-layout@example.test");
  const agent = await registerAgent(page, "調査 AI");
  const api = agentClient(page, agent.token);
  for (const title of ["調査結果の整理", "レポートの確認", "資料の更新"]) {
    const task = await api(
      "",
      { title, priority: "high", dueOn: "2030-10-01" },
      201,
    );
    await api("/" + task.id + "/claim", { assignedOnly: false });
    if (title === "資料の更新") {
      await api("/" + task.id + "/questions", {
        version: 1,
        message: "内容を確認してください",
      });
    }
  }
  let count = 0;
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    const json = await response.json();
    json.tasks
      .filter((t: { status: string }) => t.status === "in_progress")
      .forEach((t: { stalled: boolean }, i: number) => {
        t.stalled = i < count;
      });
    await route.fulfill({ response, json });
  });
  await page.goto("/app#tasks");
  await expect(page.locator("#list .row")).toHaveCount(3);
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  for (const width of [390, 320, 521, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await settle();
    const positions = () =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            "#page-tasks h1, #attention, .dependency-entry, #new-request, .tools input, .tools select, #filters button, #list .row, #board .card",
          ),
          (el) => el.getBoundingClientRect().toJSON(),
        ),
      );
    const baseline = await positions();

    await page.evaluate(() => {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { value: number };
          scores.push(shift.value);
        }
      });
      const scores: number[] = [];
      observer.observe({ type: "layout-shift" });
      Object.assign(window, {
        measureShifts: () => {
          observer.disconnect();
          return scores;
        },
      });
    });
    for (count of [1, 2, 0]) {
      await page.evaluate(() =>
        (
          window as unknown as {
            takaBoard: { sync: (force: boolean) => Promise<boolean> };
          }
        ).takaBoard.sync(true),
      );
      await settle();
      const notice = page.locator("#stall-alert");
      if (count) {
        await expect(notice).toBeVisible();
        await expect(notice).toContainText(count + " 件");
        await expect(page.locator(".stalled-marker:visible")).toHaveCount(
          count,
        );
        if (count === 1)
          await page.screenshot({
            path: test.info().outputPath("stall-" + width + ".png"),
          });
        await expect(notice).toHaveAttribute(
          "href",
          count === 1 ? /^#tasks\// : "#agents",
        );
      } else await expect(notice).toBeHidden();
      expect(await positions(), `${width}px / ${count} stalled`).toEqual(
        baseline,
      );
    }
    const scores = await page.evaluate(() =>
      (window as unknown as { measureShifts: () => number[] }).measureShifts(),
    );
    expect(scores, `${width}px layout shifts`).toEqual([]);
  }
});
