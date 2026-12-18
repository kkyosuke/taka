import { test, expect } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { login, registerAgent, agentClient } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.76" } });

test("スマホの依頼を再送しても1件。PCで編集し、MCPの着手後は変更を拒否する", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await login(page, "requests@example.test");
  const origin = new URL(page.url()).origin;
  const tag = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "taka", color: "#064ac3" },
  });
  expect(tag.status()).toBe(200);
  const { id: projectId } = await tag.json();
  const agent = await registerAgent(page, "Codex");
  await agentClient(page, agent.token)(
    "/requests",
    { title: "なりすまし" },
    403,
  );
  expect(
    (
      await page.request.post("/api/tasks/requests", {
        headers: { origin: "https://other.example" },
        data: { title: "拒否" },
      })
    ).status(),
  ).toBe(403);
  await page.goto("/#tasks");
  // A hash navigation reuses the empty board from login. Load the API fixtures now.
  await page.reload();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const create = page.locator("#page-create");
  const editor = page.locator("#request-editor");
  const title = page.getByLabel("タイトル", { exact: true });
  const description = page.getByLabel("作業内容");
  const project = create.getByRole("combobox", { name: /プロジェクト/ });
  const detail = page.locator("#w02");
  const shot = async (name: string) =>
    page.screenshot({
      path: test.info().outputPath("request-" + name + ".png"),
    });
  await button("絞り込み").click();
  const filterSheet = page.getByRole("dialog", { name: "絞り込み" });
  await filterSheet.getByRole("combobox", { name: "プロジェクト", exact: true }).selectOption(projectId);
  await filterSheet.getByRole("button", { name: "適用", exact: true }).click();
  await page.getByRole("link", { name: "タスクを追加" }).click();
  await create.getByRole("button", { name: "詳細作成に切り替える" }).click();
  await expect(project).toHaveValue(projectId);
  await title.fill("　");
  await button("依頼を登録").click();
  await expect(create).toBeVisible();
  await title.fill("週次レポートを作成");
  await description.fill(
    "今週完了したタスクをプロジェクト別に整理してください。\n次週の優先事項も3つ提案してください。",
  );
  await shot("mobile");
  // Simulate losing the response after the server has committed the request.
  await page.route(
    "**/api/tasks/requests",
    async (route) => {
      expect((await route.fetch()).status()).toBe(201);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await button("依頼を登録").click();
  await expect(create.getByRole("alert")).toContainText("通信に失敗");
  await expect(title).toHaveValue("週次レポートを作成");
  await button("依頼を登録").click();
  await expect(
    detail.getByRole("heading", { name: "週次レポートを作成" }),
  ).toBeVisible();
  await expect(detail).toContainText("あなた");
  await expect(
    detail.getByRole("link", { name: /接続を確認/ }),
  ).toHaveAttribute("href", "#agents");
  const assignee = detail.locator("dd").filter({ hasText: "担当未定" });
  await expect(detail.getByText("依頼者", { exact: true })).toBeVisible();
  expect(
    await assignee.evaluate((el) => el.getBoundingClientRect().height),
  ).toBeLessThan(40);
  await shot("detail");
  const task_id = new URL(page.url()).hash.split("/")[1];
  await button("タスク一覧に戻る").click();
  await expect(page.locator("#list .row")).toHaveCount(1);
  await shot("list");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.reload();
  await page
    .locator("#board .card")
    .filter({ hasText: "週次レポート" })
    .click();
  await button("依頼を編集").click();
  await title.fill("開発チームの週次レポートを作成");
  await shot("pc");
  await button("変更を保存").click();
  await expect(
    detail.getByRole("heading", { name: "開発チームの週次レポートを作成" }),
  ).toBeVisible();
  await button("依頼を編集").click();
  await description.fill("更新内容は消さないでください");
  const mcp = new Client({ name: "web-request-worker", version: "1" });
  try {
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", origin), {
        requestInit: { headers: { authorization: "Bearer " + agent.token } },
      }),
    );
    const list = await mcp.callTool({
      name: "list_tasks",
      arguments: { claimable_only: true },
    });
    expect(list.structuredContent).toMatchObject({
      tasks: [
        {
          id: task_id,
          title: "開発チームの週次レポートを作成",
          projectId,
          version: 0,
        },
      ],
    });
    const claim = await mcp.callTool({
      name: "claim_task",
      arguments: { task_id },
    });
    expect(claim.structuredContent).toMatchObject({
      version: 1,
      agentId: agent.id,
    });
    await button("変更を保存").click();
    await expect(editor.getByRole("alert")).toContainText("着手");
    await expect(description).toHaveValue("更新内容は消さないでください");
    await button("キャンセル").click();
    await expect(detail).toContainText("進行中");
    await expect(detail).not.toContainText("更新内容は消さない");
    await expect(button("依頼を編集")).toHaveCount(0);
    await expect(detail).toContainText("Codex");
    expect(errors).toEqual([]);
  } finally {
    await mcp.close();
  }
});
