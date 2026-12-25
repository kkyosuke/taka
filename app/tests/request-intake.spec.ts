import { chooseOption } from "./board-choice";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.123" } });

test("スマホの詳細作成から、振り分け、別の担当の着手、成果の確認待ちへ", async ({ page }) => {
  await login(page, "request-intake@example.test");
  const mcpUrl = new URL("/mcp", page.url());
  const triager = await registerAgent(page, "窓口 AI");
  const worker = await registerAgent(page, "修正担当 AI");
  const triage = new Client({ name: "intake-http", version: "1" });
  const execute = new Client({ name: "intake-stdio", version: "1" });
  try {
    await triage.connect(new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { authorization: "Bearer " + triager.token } },
    }));
    await execute.connect(new StdioClientTransport({
      command: process.execPath,
      args: [resolve("../mcp/src/stdio.ts")],
      env: { TAKA_MCP_URL: mcpUrl.href, TAKA_API_KEY: worker.token },
    }));
    const call = async <T extends object>(
      client: Client, name: string, args: Record<string, unknown> = {}, reject = false,
    ) => {
      const result = await client.callTool({ name, arguments: args });
      if (reject) expect(result.isError).toBe(true);
      else {
        expect(result.isError).not.toBe(true);
        expect(JSON.parse((result.content as { text: string }[])[0].text)).toEqual(result.structuredContent);
      }
      return result.structuredContent as T;
    };
    await call(triage, "list_intake", {}, true);
    await page.goto("/app#tasks");
    await page.reload();
    await page.getByRole("link", { name: "タスクを追加" }).click();
    await chooseOption(page.getByLabel("受付方法"), "true");
    await page.getByLabel("タイトル").fill("検索の表示を改善");
    await page.getByLabel("作業内容").fill("スマホでも使いやすくしたい");
    await page.getByRole("button", { name: "依頼を登録" }).click();
    const detail = page.locator("#w02");
    await expect(detail.getByText("担当 AI の振り分けを待っています。")).toBeVisible();
    const task_id = new URL(page.url()).hash.split("/")[1];
    const eligibility = async (client: Client) => (await call<{ tasks: { id: string }[] }>(
      client, "list_tasks", { claimable_only: true },
    )).tasks.map((item) => item.id);
    expect(await eligibility(execute)).not.toContain(task_id);
    await call(execute, "claim_task", { task_id }, true);

    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto("/app#mcp/" + triager.id);
    const toggle = page.getByRole("switch", { name: /受付依頼の振り分けを許可/ });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(page.locator("#intake-permission-status")).toHaveText("許可しました。");
    await call(execute, "list_intake", {}, true);
    const inbox = await call<{
      requests: { id: string; assignmentVersion: number; requestVersion: number }[];
      candidates: { id: string; name: string }[];
    }>(triage, "list_intake");
    expect(inbox.candidates).toEqual([{ id: worker.id, name: "修正担当 AI" }]);
    expect(inbox.requests).toEqual([expect.objectContaining({ id: task_id })]);
    const previous = await call<{ id: string }>(execute, "create_task", {
      title: "検索モバイル表示の調整", description: "スマホの検索フォームを修正",
    });
    const oldTask = { task_id: previous.id };
    const oldClaim = await call<{ version: number }>(execute, "claim_task", { ...oldTask, assigned_only: false });
    const oldReview = await call<{ version: number; latestEventId: string }>(execute, "report_progress", {
      ...oldTask, version: oldClaim.version, status: "waiting_for_input", message: "スマホの検索フォームを修正しました。成果を確認してください。",
    });
    const oldApproval = await page.request.post("/api/tasks/" + previous.id + "/replies", {
      headers: { origin: mcpUrl.origin },
      data: { version: oldReview.version, questionId: oldReview.latestEventId, message: "完成した成果を確認しました。" },
    });
    expect(oldApproval.ok()).toBe(true);
    const oldResume = await call<{ version: number }>(execute, "report_progress", {
      ...oldTask, version: (await oldApproval.json()).version, status: "in_progress", message: "成果の承認を確認しました。",
    });
    await call(execute, "complete_task", { ...oldTask, version: oldResume.version, summary: "モバイル検索の修正完了" });
    expect(await call(triage, "list_tasks", { status: "completed", agent_id: worker.id, q: "検索" })).toMatchObject({
      tasks: [expect.objectContaining({ id: previous.id, agentId: worker.id })],
    });
    expect(await call(triage, "get_task", oldTask)).toMatchObject({ status: "completed", message: "モバイル検索の修正完了" });
    const reason = "関連するモバイル検索修正の完了実績: " + previous.id;

    const item = inbox.requests[0];
    const routed = await call(triage, "route_intake", {
      task_id,
      agent_id: worker.id,
      assignment_version: item.assignmentVersion,
      request_version: item.requestVersion,
      reason,
    });
    expect(routed).toMatchObject({ status: "pending", version: 0, events: [], assignedAgentId: worker.id });
    expect(await eligibility(triage)).not.toContain(task_id);
    expect(await eligibility(execute)).toContain(task_id);
    await call(triage, "claim_task", { task_id }, true);
    await page.goto("/app#tasks/" + task_id);
    await expect(detail.getByText(reason, { exact: true })).toBeVisible();
    const claimed = await call<{ version: number }>(execute, "claim_task", { task_id });
    expect(claimed).toMatchObject({ status: "in_progress", agentId: worker.id, description: "スマホでも使いやすくしたい" });
    await call(execute, "update_task", { task_id, description: "元の内容を上書き" }, true);
    const scope = await call<{ version: number; latestEventId: string }>(execute, "report_progress", {
      task_id, version: claimed.version, status: "waiting_for_input", message: "作業範囲はスマホ表示の調整でよいですか？",
    });
    const reply = await page.request.post("/api/tasks/" + task_id + "/replies", {
      headers: { origin: mcpUrl.origin },
      data: { version: scope.version, questionId: scope.latestEventId, message: "はい、範囲はそれでお願いします。" },
    });
    expect(reply.ok()).toBe(true);
    const { version } = await reply.json();
    const resumed = await call<{ version: number }>(execute, "report_progress", {
      task_id, version, status: "in_progress", message: "範囲の確認を受けて着手しました。",
    });
    const review = await call<{ version: number }>(execute, "report_progress", {
      task_id, version: resumed.version, status: "waiting_for_input", message: "修正しました。完成した成果を確認してください。",
    });
    await call(execute, "complete_task", { task_id, version: review.version, summary: "先ほどの範囲の承認を流用" }, true);
    expect(await call(execute, "get_task", { task_id })).toMatchObject({
      status: "waiting_for_input", latestKind: "question", description: "スマホでも使いやすくしたい",
    });
  } finally {
    await Promise.all([triage.close(), execute.close()]);
  }
});
