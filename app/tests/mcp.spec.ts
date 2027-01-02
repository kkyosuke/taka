import { test, expect } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { login, loginByAPI, registerAgent } from "./task-client";

const emptyInbox = { agent_inbox: { has_pending_replies: false, has_pending_actions: false } };
const pendingInbox = { agent_inbox: { has_pending_replies: true, has_pending_actions: true, pending_replies: 1 } };

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.43" } });

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
) {
  const { isError, content, structuredContent } = await client.callTool({
    name,
    arguments: args,
  });
  expect(isError, JSON.stringify(content)).toBeFalsy();
  expect(content).toEqual([
    { type: "text", text: JSON.stringify(structuredContent) },
  ]);
  return structuredContent as Record<string, unknown>;
}

test("HTTP と stdio の別担当でタスクを共有し、Todo の回答を受けて再開する", async ({
  page,
  request,
  playwright,
}) => {
  await login(page, "mcp@example.test");
  const url = new URL("/mcp", page.url());
  const creator = await registerAgent(page, "AI");
  const worker = await registerAgent(page, "AI");
  const authorization = "Bearer " + creator.token;
  const http = new Client({ name: "http-client", version: "1" });
  const stdio = new Client({ name: "stdio-client", version: "1" });
  try {
    await http.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization } },
      }),
    );
    await stdio.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("../mcp/src/stdio.ts")],
        env: { TAKA_MCP_URL: url.href, TAKA_API_KEY: worker.token },
      }),
    );
    const tools = (await http.listTools()).tools;
    expect((await stdio.listTools()).tools).toEqual(tools);
    expect(tools).toHaveLength(27);
    expect(tools.map(tool => tool.name)).toContain("cancel_scheduled_run");
    expect(tools.map(tool => tool.name)).toContain("update_instructions_batch");
    expect(stdio.getInstructions()).toContain("get_instructions");
    expect(await call(stdio,"get_instructions")).toMatchObject({version:0,instructions:"",can_update:false});
    expect((await stdio.callTool({name:"update_instructions",arguments:{version:0,instructions:"変更不可"}})).isError).toBe(true);
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["get_pending_actions", "list_intake", "route_intake", "propose_followup_task", "propose_task_plan", "request_handoff", "submit_artifact", "list_attachments", "get_attachment"]));
    const attrs = { name: "開発", color: "#123abc" };
    const permission = "/api/tasks/agents/" + creator.id;
    const setPermission = (manageProjects: boolean) =>
      page.request.patch(permission, { headers: { origin: url.origin }, data: { manageProjects } });
    const createTag = (client: Client) => client.callTool({ name: "create_project", arguments: attrs });
    expect((await createTag(http)).isError).toBe(true);
    expect(
      (await page.request.patch(permission, { headers: { authorization }, data: { manageProjects: true } })).status()
    ).toBe(403);
    expect((await setPermission(true)).status()).toBe(200);
    const { agent_inbox: inbox, ...tag } = await call(http, "create_project", attrs);
    expect(inbox).toEqual(emptyInbox.agent_inbox);
    expect((await createTag(http)).isError).toBe(true);
    expect((await createTag(stdio)).isError).toBe(true);
    expect(await call(http, "update_project", {
      project_id: tag.id, name: "設計",
    })).toEqual({ ...tag, name: "設計", ...emptyInbox });
    expect(await call(stdio, "list_projects")).toEqual({ projects: [{ ...tag, name: "設計" }], ...emptyInbox });
    await page.goto("/app#projects");
    await page.reload();
    await page.getByRole("link", { name: /設計/ }).click();
    const project = page.locator("#project-detail");
    await expect(project.getByLabel("その他の色")).toHaveValue(attrs.color);
    await project.getByRole("textbox", { name: "プロジェクト名" }).fill("設計レビュー");
    await project.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.locator(".taka-toast")).toContainText("変更を保存しました。");
    await page.getByRole("link", { name: "プロジェクト管理に戻る" }).click();
    await expect(page.getByRole("link", { name: /設計レビュー/ })).toBeVisible();
    expect(await call(stdio, "list_projects")).toEqual({ projects: [{ ...tag, name: "設計レビュー" }], ...emptyInbox });
    await page.goto("/app#todo");

    expect((await setPermission(false)).status()).toBe(200);
    expect((await http.callTool({ name: "update_project", arguments: { project_id: tag.id, color: "#654fed" } })).isError).toBe(true);

    const { id: task_id } = await call(http, "create_task", {
      title: "レビュー",
    });
    const { tasks } = await call(stdio, "list_tasks", {
      claimable_only: true,
      q: "レビュー",
    });
    expect(tasks).toMatchObject([{ id: task_id, version: 0 }]);
    expect(await call(stdio, "get_task", { task_number:1 })).toMatchObject({id:task_id, version:0});
    expect(await call(http, "get_task", { task_id:"#1" })).toMatchObject({id:task_id});
    const deniedUnassigned = await stdio.callTool({ name: "claim_task", arguments: { task_id } });
    expect(deniedUnassigned.isError).toBe(true);
    expect((deniedUnassigned.content as { text: string }[])[0].text).toContain("assigned_only=false");
    expect(await call(stdio, "claim_task", { task_id, assigned_only: false })).toMatchObject({
      agentId: worker.id,
      agent_inbox: { in_progress: 1 },
      version: 1,
    });
    expect(
      (await http.callTool({ name: "claim_task", arguments: { task_id, assigned_only: false } }))
        .isError,
    ).toBe(true);
    const report = {
      task_id,
      version: 1,
      message: "レビュー対象は全件ですか？",
      status: "waiting_for_input",
    };
    expect(
      (await http.callTool({ name: "report_progress", arguments: report }))
        .isError,
    ).toBe(true);
    const replyOptions = ["全件お願いします", "一部だけお願いします"];
    expect(
      await call(stdio, "report_progress", {
        ...report,
        reply_options: replyOptions,
      }),
    ).toMatchObject({
      replyOptions,
      version: 2,
      latestKind: "question",
    });
    expect(await call(stdio, "list_tasks", { awaiting_agent_only: true })).toEqual({ tasks: [], ...emptyInbox });
    await page.reload();
    await expect(page.locator("#cards .deck")).toContainText(report.message);
    await page.getByRole("button", { name: replyOptions[0] }).click();
    await expect(page.locator("#cards textarea")).toHaveValue(replyOptions[0]);
    expect(await call(http, "get_task", { task_id })).toMatchObject({
      latestKind: "question",
      version: 2,
      replyOptions,
    });
    await page.getByRole("button", { name: "送信", exact: true }).click();
    await expect(page.getByRole("heading", { name: /お疲れさま.*0件/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /返信履歴|返信済み/ })).toHaveCount(0);
    const after = await call(stdio, "get_task", { task_id });
    expect(after).toMatchObject({
      version: 3,
      latestKind: "reply",
      message: "全件お願いします",
      ...pendingInbox,
    });
    expect(await call(stdio, "list_projects")).toMatchObject(pendingInbox);
    expect(await call(http, "list_projects")).toMatchObject(emptyInbox);
    const pageOne = await call(stdio, "get_pending_actions");
    expect(pageOne).toMatchObject({
      actions: [{ id: task_id, reason: "pending_reply", version: 3 }],
      nextOffset: null, ...pendingInbox,
    });
    expect(JSON.stringify(pageOne)).not.toContain("全件お願いします");
    expect(await call(http, "get_pending_actions")).toEqual({ actions: [], nextOffset: null, ...emptyInbox });
    expect((await http.callTool({ name: "get_pending_actions", arguments: { agent_id: worker.id } })).isError).toBe(true);
    expect(await call(stdio, "list_tasks", { awaiting_agent_only: true })).toMatchObject({
      tasks: [{ id: task_id, latestKind: "reply" }], ...pendingInbox,
    });
    expect(await call(http, "list_tasks", { awaiting_agent_only: true, agent_id: worker.id })).toEqual({ tasks: [], ...emptyInbox });
    expect(await call(stdio, "list_tasks", { awaiting_agent_only: true, agent_id: creator.id })).toEqual({ tasks: [], ...pendingInbox });
    expect(await call(stdio, "get_task", { task_id })).toEqual(after);
    const foreignClient = new Client({ name: "foreign", version: "1" });
    try {
      await loginByAPI(request, "mcp-inbox-foreign@example.test");
      const foreignAgent = await registerAgent({ request }, "AI");
      await foreignClient.connect(new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization: "Bearer " + foreignAgent.token } },
      }));
      expect(await call(foreignClient, "list_projects")).toEqual({
        projects: [], ...emptyInbox,
      });
      expect(await call(foreignClient, "get_pending_actions")).toEqual({ actions: [], nextOffset: null, ...emptyInbox });
      expect(await call(foreignClient, "list_tasks", {
        awaiting_agent_only: true, agent_id: worker.id,
      })).toEqual({ tasks: [], ...emptyInbox });
    } finally {
      await foreignClient.close();
    }
    const resume = {
      ...report,
      status: "in_progress",
      message: "全件確認を再開します",
    };
    expect(
      (await stdio.callTool({ name: "report_progress", arguments: resume }))
        .isError,
    ).toBe(true);
    expect(
      await call(stdio, "report_progress", {
        ...resume,
        version: after.version,
      }),
    ).toMatchObject({ latestKind: "resume", version: 4, ...emptyInbox });
    expect(await call(stdio, "get_pending_actions")).toEqual({
      actions: [], nextOffset: null, agent_inbox: { ...emptyInbox.agent_inbox, in_progress: 1 },
    });
    const result = await call(stdio, "complete_task", {
      task_id,
      version: 4,
      summary: "全件確認完了",
      artifact_url: "https://example.org/review",
    });
    expect(result).toMatchObject({ ...emptyInbox, isAssignee: true });
    // The creator can see the same history, but is not the assigned worker.
    expect(await call(http, "get_task", { task_id })).toEqual({ ...result, isAssignee: false });
    await page.goto("/app#tasks/" + task_id);
    await page.reload();
    await expect(page.locator("#w02")).toContainText("全件確認完了");
    await expect(page.locator("#w02")).toContainText("全件お願いします");
    await expect(page.locator("#w02")).toContainText(String(task_id));
    // The suite shares one mail queue; this scenario does not test notification delivery.
    const muteCompletion = await page.request.patch("/api/tasks/notifications", {
      headers: { origin: url.origin },
      data: { topic: "completion", enabled: false },
    });
    expect(muteCompletion.status()).toBe(200);
    const gated = await call(http, "create_task", { title: "確認必須の成果" });
    await call(http, "claim_task", { task_id: gated.id, assigned_only: false });
    const review = await call(http, "report_progress", {
      task_id: gated.id, version: 1, status: "waiting_for_input", question_type: "review",
      report: { summary: "人に提示した成果", links: [{ label: "成果物", url: "https://example.org/approved" }] },
    });
    expect(review).toMatchObject({ reviewRequired: true, version: 2 });
    const ownerReply = await page.request.post("/api/tasks/" + gated.id + "/replies", {
      headers: { origin: url.origin },
      data: { version: 2, questionId: review.latestEventId, reviewDecision: "approve" },
    });
    expect(ownerReply.status()).toBe(200);
    // Direct completion at reply version atomically records resume + complete.
    expect(await call(http, "complete_task", {
      task_id: gated.id, version: 3, summary: "完了を記録",
    })).toMatchObject({ status: "completed", version: 5, structuredReport: review.structuredReport });
    const race = await call(http, "create_task", { title: "同時引き受け" });
    const claims = await Promise.all(
      [http, stdio].map((client) =>
        client.callTool({
          name: "claim_task",
          arguments: { task_id: race.id, assigned_only: false },
        }),
      ),
    );
    expect(claims.filter((c) => c.isError)).toHaveLength(1);
    expect(
      (await call(http, "get_task", { task_id: race.id })).events,
    ).toHaveLength(1);

    const otherRequest = await playwright.request.newContext({ baseURL: url.origin });
    const other = new Client({ name: "http-client", version: "1" });
    try {
      await loginByAPI(otherRequest, "mcp-other@example.test");
      const outsider = await registerAgent({ request: otherRequest }, "AI");
      await other.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: {
            headers: { authorization: "Bearer " + outsider.token },
          },
        }),
      );
      expect(await call(other, "list_tasks", { awaiting_agent_only: true, agent_id: worker.id })).toEqual({ tasks: [], ...emptyInbox });
      expect((await otherRequest.patch("/api/tasks/agents/" + outsider.id, {
        headers: { origin: url.origin },
        data: { manageProjects: true },
      })).status()).toBe(200);
      expect((await other.callTool({ name: "update_project", arguments: {
        project_id: tag.id, name: "別ボードから編集",
      } })).isError).toBe(true);
      expect(await call(other, "list_projects")).toEqual({ projects: [], ...emptyInbox });

      expect(
        (await other.callTool({ name: "get_task", arguments: { task_id } }))
          .isError,
      ).toBe(true);
      expect(
        (
          await other.callTool({
            name: "update_task",
            arguments: { task_id: race.id, title: "変更" },
          })
        ).isError,
      ).toBe(true);
      expect((await call(stdio, "get_task", { task_id: race.id })).title).toBe(
        "同時引き受け",
      );
    } finally {
      await other.close();
      await otherRequest.dispose();
    }
    const revoked = await page.request.delete(
      "/api/tasks/agents/" + creator.id + "/key",
      { headers: { origin: url.origin } },
    );
    expect(revoked.status()).toBe(200);
    await expect(http.listTools()).rejects.toMatchObject({ code: 401 });
    expect((await call(stdio, "get_task", { task_id })).status).toBe(
      "completed",
    );
  } finally {
    await Promise.all([http.close(), stdio.close()]);
  }
});

test("定期予定を登録し、日次生成・再試行・引き受け・停止と再開を画面に反映する", async ({
  page,
}) => {
  await login(page, "schedules@example.test");
  const creator = await registerAgent(page, "Codex");
  const url = new URL("/mcp", page.url());
  const client = new Client({ name: "schedules", version: "1" });
  const stdio = new Client({ name: "schedule-executor", version: "1" });
  const worker = await registerAgent(page, "Schedule runner");
  const authorization = "Bearer " + creator.token;
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization } },
    }),
  );
  try {
    await stdio.connect(new StdioClientTransport({
      command: process.execPath,
      args: [resolve("../mcp/src/stdio.ts")],
      env: { TAKA_MCP_URL: url.href, TAKA_API_KEY: worker.token },
    }));
    expect(client.getInstructions()).toContain("taskOrigin=scheduled_occurrence");
    expect(client.getInstructions()).toContain("外部ジョブを新規登録してはいけません");
    expect(stdio.getInstructions()).toBe(client.getInstructions());
    const tools = (await stdio.listTools()).tools;
    for (const name of ["list_tasks", "get_task", "claim_task", "create_schedule"]) {
      expect(tools.find((tool) => tool.name === name)?.description)
        .toMatch(/実行回/);
    }
    // Simulate a plan active before midnight so the job has a full day to fill.
    const db = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
    // Board polling can briefly hold the writer lock while this fixture is inserted.
    db.exec("PRAGMA busy_timeout = 5000");
    const then = Date.now() - 2 * 86400000;
    try {
      db.prepare(
        "INSERT INTO board_plan(board_id,plan_id,tier,updated_at) SELECT board_id,'pro','premium',? FROM agent WHERE id=? ON CONFLICT(board_id) DO UPDATE SET plan_id='pro', tier='premium'",
      ).run(then, creator.id);
      db.prepare(
        "INSERT INTO schedule SELECT 'check',board_id,id,? FROM agent WHERE id=?",
      ).run(then, creator.id);
      db.prepare(
        `INSERT INTO schedule_revision(schedule_id,effective_at,board_id,changed_by,enabled,title,description,time_zone,frequency,minute)
    SELECT id,created_at,board_id,created_by,1,'サービスの稼働チェック','応答時間とエラー率を確認し、異常があれば報告してください。','Asia/Tokyo','hourly',0 FROM schedule WHERE id='check'`,
      ).run();
    } finally {
      db.close();
    }
    const plan = await call(client, "create_schedule", {
      title: "週次の振り返り",
      brief: { goal: "運用を確認", work: "前回からの変更を確認する", done: "結果を報告する" },
      rule: { frequency: "weekly", hour: 9, minute: 30, iso_weekday: 1 },
      time_zone: "Asia/Tokyo",
    });
    expect(plan.enabled).toBe(true);
    expect(await call(stdio, "create_schedule", {
      title: "週次の振り返り",
      brief: { goal: "再登録", work: "既存の説明は上書きしない", done: "既存IDを返す" },
      rule: { minute: 30, iso_weekday: 1, frequency: "weekly", hour: 9 },
      time_zone: "Japan",
    })).toMatchObject({ id: plan.id, duplicate: true, structuredBrief: { goal: "運用を確認", work: "前回からの変更を確認する", done: "結果を報告する" }, createdBy: creator.id });
    const oneOff = await call(stdio, "create_task", { title: "独立した棚卸し作業" });
    expect(oneOff).toMatchObject({ taskOrigin: "one_off", scheduleId: null, scheduledAt: null });
    expect(await call(stdio, "get_task", { task_id: oneOff.id }))
      .not.toHaveProperty("scheduledRunGuidance");
    const own = { assigned_only: true };
    expect((await call(stdio, "list_tasks", { ...own, q: "独立した棚卸し作業" })).tasks).toEqual([]);
    expect((await stdio.callTool({ name: "claim_task", arguments: { task_id: oneOff.id, ...own } })).isError).toBe(true);
    const edit = {
      schedule_id: plan.id,
      version: plan.version,
      enabled: false,
    };
    const paused = await call(client, "update_schedule", edit);
    expect(paused.nextRunAt).toBeNull();
    expect(
      await call(client, "list_schedules", { enabled: false }),
    ).toMatchObject({ schedules: [{ id: plan.id }] });
    expect(
      (await client.callTool({ name: "update_schedule", arguments: edit }))
        .isError,
    ).toBe(true);

    const date = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const endpoint = "/api/internal/schedules";
    const generate = (
      day: string,
      token = "Bearer " + process.env.TAKA_TEST_CRON_SECRET,
    ) =>
      page.request.post(endpoint, {
        headers: { authorization: token },
        data: { date: day },
      });
    expect((await generate(date, authorization)).status()).toBe(401);
    expect((await generate("2999-01-01")).status()).toBe(400);
    expect(await (await generate(date)).json()).toEqual({ date, written: 24 });
    expect(await (await generate(date)).json()).toEqual({ date, written: 0 });
    const { tasks, boardGuidance } = await call(client, "list_tasks", {
      ...own,
      q: "稼働チェック",
    });
    expect(client.getInstructions()).toContain(boardGuidance as string);
    expect(boardGuidance).toContain("個別の仕事");
    const occurrences = tasks as {
      id: string;
      scheduledAt: string;
      scheduledRunGuidance: string;
    }[];
    const occurrence = occurrences.sort(
      (a, b) => a.scheduledAt.localeCompare(b.scheduledAt),
    )[0];
    const task_id = occurrence.id;
    const origin = {
      taskOrigin: "scheduled_occurrence",
      scheduleId: "check",
      scheduledAt: occurrence.scheduledAt,
    };
    expect(occurrence).toMatchObject({ ...origin, assignedAgentId: creator.id, isAssignedToMe: true });
    const note = occurrence.scheduledRunGuidance;
    expect(note).toContain("TAKA が定期予定から各回のタスクを作りますが、AI は自動起動しません");
    expect(note).toContain("今回の実行回だけを処理");
    expect(note).toContain("定期予定・リマインダー・外部ジョブを新規登録してはいけません");
    expect(stdio.getInstructions()).toContain(note);
    expect((await call(stdio, "list_tasks", { claimable_only: true, q: "稼働チェック" })).tasks).toEqual([]);
    expect((await stdio.callTool({ name: "claim_task", arguments: { task_id } })).isError).toBe(true);
    await page.goto("/app#schedules/" + task_id);
    await page.reload();
    const detail = page.locator("#w02");
    const initial = detail.getByRole("button", { name: /担当予定: Codex/ });
    await expect(initial).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await initial.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("scheduled-assignment.png"), animations: "disabled" });
    await initial.click();
    const picker = page.getByRole("dialog", { name: "担当を選ぶ" });
    await expect(picker.getByRole("radio", { name: "Codex" })).toBeChecked();
    await page.screenshot({ path: test.info().outputPath("scheduled-picker.png"), animations: "disabled" });
    await picker.getByRole("radio", { name: "Schedule runner" }).check();
    await picker.getByRole("button", { name: "保存" }).click();
    await expect(detail.getByRole("button", { name: /担当予定: Schedule runner/ })).toBeVisible();
    expect((await client.callTool({ name: "claim_task", arguments: { task_id, ...own } })).isError).toBe(true);
    const stdioList = await call(stdio, "list_tasks", { ...own, q: "稼働チェック" });
    expect(await call(stdio, "get_pending_actions")).toMatchObject({
      actions: expect.arrayContaining([expect.objectContaining({
        id: task_id, scheduledAt: occurrence.scheduledAt, since: occurrence.scheduledAt,
      })]),
      agent_inbox: { has_pending_actions: true }, scheduledRunGuidance: note,
    });
    expect(stdioList.tasks).toEqual([{ ...occurrence, assignedAgentId: worker.id,
      assignedAgentName: "Schedule runner", assignmentVersion: 1 }]);
    for (const transport of [client, stdio]) {
      expect(await call(transport, "get_task", { task_id }))
        .toMatchObject({ ...origin, scheduledRunGuidance: note, boardGuidance, isAssignedToMe: transport === stdio });
    }
    expect(await call(stdio, "claim_task", { task_id })).toMatchObject({
      ...origin, id: task_id, agentId: worker.id, scheduledRunGuidance: note,
    });
    await page.goto("/app#schedules");
    await page.reload();
    const check = page.locator("#plan-check");
    await expect(check).toContainText("本日 0 / 24 件完了");
    await expect(page.locator("#overview")).toContainText("進行中 1");
    await page.locator("#active button").filter({ hasText: "停止中" }).click();
    await expect(check).toHaveCount(0);
    await expect(page.locator("#plans")).toContainText("週次の振り返り");
    await call(client, "update_schedule", {
      ...edit,
      version: paused.version,
      enabled: true,
    });
    await page.reload();
    await expect(page.locator("#active")).toContainText("有効 2");
    await check.click();
    await expect(page).toHaveURL(/#schedules\/plan\/check$/);
    await expect(check.locator(".runs a")).toHaveCount(24);
    for (const [device, width, height] of [
      ["sp", 390, 844],
      ["pc", 1366, 920],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(check.locator(".runs a").first()).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: test.info().outputPath("schedules-" + device + ".png"),
      });
    }
    await check.locator(".runs a").filter({ hasText: "進行中" }).click();
    await expect(page.locator("#w02")).toContainText(task_id);
    await expect(page).toHaveURL(new RegExp("#schedules/" + task_id + "$"));
    await detail.getByRole("button", { name: "定期タスクに戻る" }).click();
    await expect(page).toHaveURL(/#schedules\/plan\/check$/);
    await expect(check.locator(".runs a")).toHaveCount(24);
    await page.getByRole("button", { name: "定期タスク一覧に戻る" }).click();
    await expect(check).toBeFocused();

    // The first occurrence is already claimed. Cancel just one of the other generated slots.
    const pending = await call(client, "list_tasks", { status: "pending", q: "稼働チェック" });
    const [target, other] = pending.tasks as { id: string; version: number; assignmentVersion: number }[];
    const cancel = { task_id: target.id, version: target.version, assignment_version: target.assignmentVersion };
    expect((await stdio.callTool({ name: "cancel_scheduled_run", arguments: cancel })).isError).toBe(true);
    expect(await call(client, "cancel_scheduled_run", cancel)).toMatchObject({
      id: target.id, scheduleId: "check", status: "cancelled",
    });
    expect(await (await generate(date)).json()).toEqual({ date, written: 0 });
    expect(await call(stdio, "get_task", { task_id: target.id })).toMatchObject({
      status: "cancelled", events: [], childIds: [],
    });
    expect(await call(client, "get_task", { task_id: other.id })).toMatchObject({ status: "pending" });
    const child = await call(stdio, "create_task", { title: "結果の点検", parent_id: task_id });
    const started = await call(stdio, "get_task", { task_id });
    expect(started).toMatchObject({ status: "in_progress", childIds: [child.id] });
    const stop = { task_id, version: started.version, assignment_version: started.assignmentVersion };
    expect((await client.callTool({ name: "cancel_scheduled_run", arguments: stop })).isError).toBe(true);
    expect(await call(stdio, "cancel_scheduled_run", stop)).toMatchObject({
      id: task_id, status: "cancelled", cancelledSubtaskCount: 1,
    });
    expect(await call(client, "get_task", { task_id: child.id })).toMatchObject({ status: "cancelled", events: [] });
    expect(await call(client, "get_task", { task_id })).toMatchObject({ status: "cancelled", childIds: [child.id] });
    expect(await call(client, "get_task", { task_id: other.id })).toMatchObject({ status: "pending" });
  } finally {
    await Promise.all([client.close(), stdio.close()]);
  }
});

test("MCP の共通件数と対応待ちの順序が一致し、報告・引き受け後は対象から外れる", { tag: "@api" }, async ({ request, baseURL }) => {
  await loginByAPI(request, "mcp-pending@example.test");
  const worker = await registerAgent({ request }, "担当");
  const partner = await registerAgent({ request }, "前任");
  const authorization = "Bearer " + worker.token;
  // The signed-in session alone cannot act as an AI, even for discovery.
  expect((await request.post("/mcp", { data: {} })).status()).toBe(401);
  expect(
    (
      await request.post("/mcp", {
        headers: { authorization, origin: "https://other.example" },
        data: {},
      })
    ).status(),
  ).toBe(403);
  expect(
    (await request.get("/mcp", { headers: { authorization } })).status(),
  ).toBe(405);
  const client = new Client({ name: "pending-actions", version: "1" });
  const db = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", baseURL), {
      requestInit: { headers: { authorization } },
    }));
    db.exec("PRAGMA busy_timeout = 5000");
    const past = Date.now() - 2 * 3_600_000;
    const assigned = crypto.randomUUID(), stalled = crypto.randomUUID();
    for (const id of [assigned, stalled]) {
      db.prepare(`INSERT INTO task(id,board_id,title,description,created_at,created_by,assigned_agent_id)
        SELECT ?,board_id,'点検','点検の内容',?,id,id FROM agent WHERE id=?`).run(id, past, worker.id);
    }
    db.prepare(`INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id)
      VALUES (?,?,1,'claim',?,?)`).run(crypto.randomUUID(), stalled, past, worker.id);
    const totals = {
      has_pending_actions: true, has_pending_replies: false,
      assigned_ready: 1, assigned_overdue: 1, in_progress: 1, stalled_tasks: 1,
    };
    const lastPatrol = () => db.prepare("SELECT last_patrol_at FROM agent WHERE id=?").get(worker.id)!.last_patrol_at;
    expect((await call(client, "list_projects")).agent_inbox).toEqual(totals);
    expect(lastPatrol()).toBeNull();
    expect(await call(client, "get_pending_actions", { limit: 1 })).toMatchObject({
      actions: [{ id: stalled, reason: "stalled" }], nextOffset: 1, agent_inbox: totals,
    });
    expect(lastPatrol()).toEqual(expect.any(Number));
    expect(await call(client, "get_pending_actions", { limit: 1, offset: 1 })).toMatchObject({
      actions: [{ id: assigned, reason: "assigned_overdue" }], nextOffset: null, agent_inbox: totals,
    });
    await call(client, "report_progress", { task_id: stalled, status: "in_progress", version: 1, message: "再確認" });
    expect((await call(client, "claim_task", { task_id: assigned })).agent_inbox)
      .toEqual({ ...emptyInbox.agent_inbox, in_progress: 2 });
    expect((await call(client, "get_pending_actions")).actions).toEqual([]);

    // Owner handoff and pause->restart surface immediately in get_pending_actions and clear after report_progress.
    const origin = new URL(baseURL!).origin;
    const partnerTask = await request.post("/api/tasks", {
      headers: { authorization: "Bearer " + partner.token },
      data: { title: "引き継ぎ対象" },
    });
    expect(partnerTask.status()).toBe(201);
    const handoffId = (await partnerTask.json()).id as string;
    expect((await request.post(`/api/tasks/${handoffId}/claim`, {
      headers: { authorization: "Bearer " + partner.token },
      data: { assignedOnly: false },
    })).status()).toBe(200);
    expect((await request.post(`/api/tasks/${handoffId}/work`, {
      headers: { origin },
      data: { kind: "handoff", version: 1, targetId: worker.id, note: "続きをお願いします" },
    })).status()).toBe(200);
    expect((await request.post(`/api/tasks/${assigned}/work`, {
      headers: { origin },
      data: { kind: "pause", version: 1 },
    })).status()).toBe(200);
    expect((await request.post(`/api/tasks/${assigned}/work`, {
      headers: { origin },
      data: { kind: "restart", version: 2 },
    })).status()).toBe(200);
    const immediate = await call(client, "get_pending_actions");
    expect(immediate).toMatchObject({
      actions: [
        { id: handoffId, reason: "handoff", version: 2 },
        { id: assigned, reason: "restarted", version: 3 },
      ],
      agent_inbox: {
        has_pending_actions: true,
        handoffs: 1,
        restarted_tasks: 1,
        in_progress: 3,
      },
    });
    await call(client, "report_progress", { task_id: handoffId, status: "in_progress", version: 2, message: "引き継ぎを受けました" });
    await call(client, "report_progress", { task_id: assigned, status: "in_progress", version: 3, message: "再開しました" });
    expect((await call(client, "get_pending_actions")).actions).toEqual([]);
  } finally {
    db.close();
    await client.close();
  }
});

test.describe("定期予定の子タスクの担当権限", () => {
  test.use({ hasTouch: true });
  test("所有者が許可したCodexはMCPでミューゼに検算だけを割り当てられる", async ({ page, baseURL }) => {
    await loginByAPI(page.request, "schedule-step-permission@example.test");
    const codex = await registerAgent(page, "Codex");
    const muse = await registerAgent(page, "ミューゼ");
    const url = new URL("/mcp", baseURL);
    const client = new Client({ name: "schedule-steps", version: "1" });
    const authorization = "Bearer " + codex.token;
    const settings = "/app#mcp/" + codex.id;
    const permission = "/api/tasks/agents/" + codex.id;
    const toggle = page.getByRole("switch", { name: /子タスクの担当変更を許可/ });
    const status = page.locator(".taka-toast");
    try {
      await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization } } }));
      const tools = (await client.listTools()).tools;
      for (const name of ["create_schedule", "update_schedule"]) {
        const schema = tools.find(tool => tool.name === name)!.inputSchema;
        expect(schema).toHaveProperty("properties.workflow.properties.step_agent_ids");
        expect(schema).toHaveProperty("properties.workflow.properties.step_starts");
      }
      const workflow = {
        overlap: "serial",
        depends_on: [],
        steps: ["集計", "検算"],
        step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
      };
      const plan = await call(client, "create_schedule", {
        title: "日次集計", brief: { goal: "売上の確認", work: "集計して検算", done: "結果を共有" },
        time_zone: "Asia/Tokyo", rule: { frequency: "daily", hour: 9, minute: 0 }, workflow,
      });
      expect(plan.workflow).toEqual(workflow);
      const invalidOrder = await client.callTool({
        name: "create_schedule",
        arguments: {
          title: "不正順序", brief: { goal: "検証", work: "検証", done: "検証" },
          time_zone: "Asia/Tokyo", rule: { frequency: "daily", hour: 19, minute: 0 },
          workflow: { overlap: "parallel", depends_on: [], steps: ["早すぎ"], step_starts: [{ day_offset: 0, hour: 18, minute: 0 }] },
        },
      });
      expect(invalidOrder.isError).toBe(true);
      const delegated = { ...workflow, step_agent_ids: [null, muse.id] };
      const edit = { schedule_id: plan.id, version: plan.version, workflow: delegated };
      expect(await call(client, "list_schedules")).not.toHaveProperty("stepAgentCandidates");
      const blocked = await client.callTool({ name: "update_schedule", arguments: edit });
      expect(blocked.isError).toBe(true);
      expect(JSON.stringify(blocked.content)).toContain("子タスクの担当変更を許可");
      expect((await page.request.patch(permission, { headers: { authorization }, data: { assignScheduleSteps: true } })).status()).toBe(403);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(settings);
      await expect(toggle).not.toBeChecked();
      await toggle.scrollIntoViewIfNeeded();
      const position = await toggle.boundingBox();
      const layout = await page.evaluateHandle(() => {
        const shifts: number[] = [];
        const observer = new PerformanceObserver(list => {
          for (const entry of list.getEntries()) {
            const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
            if (!shift.hadRecentInput) shifts.push(shift.value);
          }
        });
        observer.observe({ type: "layout-shift" });
        return { observer, shifts };
      });
      await page.route("**" + permission, route => route.fulfill({ status: 503 }), { times: 1 });
      await toggle.tap();
      await expect(status).toContainText("保存を確認できませんでした");
      await expect(toggle).not.toBeChecked();
      expect(await toggle.boundingBox()).toEqual(position);
      await toggle.tap();
      await expect(status).toContainText("許可しました。");
      expect(await toggle.boundingBox()).toEqual(position);
      expect(await layout.evaluate(async ({ observer, shifts }) => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        observer.disconnect();
        return shifts.reduce((sum, n) => sum + n, 0);
      })).toBeLessThan(0.001);
      await page.reload();
      await expect(toggle).toBeChecked();
      await expect(page.getByRole("switch", { name: /受付依頼の振り分けを許可/ })).not.toBeChecked();
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        const group = page.getByRole("group", { name: "このAIの権限" });
        await group.scrollIntoViewIfNeeded();
        if (process.env.TAKA_SCREENSHOTS) {
          await group.screenshot({ path: process.env.TAKA_SCREENSHOTS + "/schedule-steps-" + width + ".png", animations: "disabled" });
        }
      }
      const list = await call(client, "list_schedules");
      expect(list.stepAgentCandidates).toEqual([{ id: muse.id, name: "ミューゼ" }]);
      const saved = await call(client, "update_schedule", edit);
      expect(saved).toMatchObject({ assigneeAgentId: codex.id, workflow: delegated });
      await page.goto("/app#schedules/plan/" + plan.id);
      // The MCP client changed the plan outside the page. Returning to the board refreshes its snapshot.
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(page.locator("#plans .step-agent")).toHaveText("担当 · ミューゼ");
      if (process.env.TAKA_SCREENSHOTS) {
        await page.locator("#plans .plan-flow").screenshot({
          path: process.env.TAKA_SCREENSHOTS + "/assigned-steps.png", animations: "disabled",
        });
      }
      await page.goto(settings);
      await toggle.press("Space");
      await expect(status).toContainText("許可を取り消しました。");
      const after = await call(client, "list_schedules");
      expect(after).not.toHaveProperty("stepAgentCandidates");
      expect((await client.callTool({ name: "update_schedule", arguments: { ...edit, version: saved.version, workflow } })).isError).toBe(true);
      const timedDelegated = { ...delegated, step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }] };
      const timedSaved = await call(client, "update_schedule", {
        schedule_id: plan.id,
        version: saved.version,
        workflow: timedDelegated,
      });
      expect(timedSaved).toMatchObject({ assigneeAgentId: codex.id, workflow: timedDelegated });
      await page.goto("/app#schedules/plan/" + plan.id);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(page.locator("#plans .plan-flow")).toContainText("翌日 09:00〜");
      expect(await call(client, "update_schedule", { schedule_id: plan.id, version: timedSaved.version, enabled: false }))
        .toMatchObject({ enabled: false, workflow: timedDelegated });
    } finally {
      await client.close();
    }
  });
});
