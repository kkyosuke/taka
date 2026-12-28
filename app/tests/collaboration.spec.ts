import { chooseOption } from "./board-choice";
import { expect, test } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { login, registerAgent, agentClient } from "./task-client";
import { readable, setDarkMode } from "./contrast";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.208" } });

const deleteOnly = process.env.TAKA_PREVIEW_ATTACHMENT_POLICY === "1";

test("Todoだけで分解・引き継ぎを判断し、成果物を読んで返信できる", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await login(page, "loop-owner@example.test");
  const origin = new URL(page.url()).origin;
  await page.request.patch("/api/tasks/notifications", {
    headers: { origin },
    data: { topic: "question", enabled: false },
  });
  const a = await registerAgent(page, "設計係");
  const b = await registerAgent(page, "制作係");
  const api = agentClient(page, a.token);
  const { id } = await api("", { title: "新しい案内ページ" }, 201);
  const path = "/api/tasks/" + id + "/attachments";
  const upload = (policy: boolean) => page.request.post(path, {
    headers: { origin, "content-type":"text/html", "x-attachment-name":"demo.html", "x-attachment-share":"assigned",
      ...(policy ? {"x-attachment-policy":"delete-only-v1"} : {}) },
    data:"<h1>合成資料</h1>",
  });
  expect((await upload(!deleteOnly)).status()).toBe(409); // Stale browser in either direction.
  const original = await upload(deleteOnly);
  expect(original.status()).toBe(201);
  const fileId = (await original.json()).id;
  const link = path + "/" + fileId;
  const clients = [new Client({ name: "one", version: "1" }), new Client({ name: "two", version: "1" })];
  const call = async (index: number, name: string, args: object) => {
    const result = await clients[index].callTool({ name, arguments: { task_id: id, ...args } });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent;
  };
  try {
    for (const [index, worker] of [a, b].entries())
      await clients[index].connect(
        new StreamableHTTPClientTransport(new URL("/mcp", origin), {
          requestInit: { headers: { authorization: "Bearer " + worker.token } },
        }),
      );
    const read = (index: number) => clients[index].callTool({
      name: "get_attachment", arguments: { task_id:id, attachment_id:fileId },
    });
    expect((await read(0)).isError).toBe(true);
    await api("/" + id + "/claim", { assignedOnly: false });
    expect((await read(0)).structuredContent).toMatchObject({ html:expect.stringContaining("合成資料") });
    expect((await read(1)).isError).toBe(true);
    await call(0, "propose_task_plan", {
      version: 1,
      reason: "2工程に分けます",
      steps: [
        { title: "見出しの確認", description: "短い文にする" },
        { title: "レイアウト", description: "スマホ対応" },
      ],
    });
    await setDarkMode(page);
    await page.goto("/app?plan#todo");
    const card = page.locator("#cards .deck:not(.outgoing) article.card");
    await expect(page.locator("#work-inbox")).toBeHidden();
    await expect(card.locator(".todo-perched-bird")).toBeVisible();
    await expect(card).toContainText("2工程に分けます");
    await expect(card).toHaveCSS("background-color", "rgb(24, 42, 74)");
    await readable(card.locator("li p").first());
    await capture(page, "proposal");
    await expect(card.locator("li")).toHaveCount(2);
    await expect(card.locator("script")).toHaveCount(0);
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("plan.png") });
    await card.getByText("承認して分解").click();
    await expect(page.locator("#todo-greeting-replay")).toBeVisible();
    expect((await api("/" + id)).childIds).toHaveLength(2);
    await call(0, "request_handoff", {
      version: 1,
      target_id: b.id,
      reason: "構成は確定、残りは制作です",
    });
    await page.reload();
    await expect(card).toContainText("制作係");
    await expect(card.locator(".todo-perched-bird")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("handoff.png") });
    await card.getByText("承認して引き継ぐ").click();
    await expect(page.locator("#todo-greeting-replay")).toBeVisible();
    expect(
      (
        await clients[1].callTool({
          name: "list_tasks",
          arguments: { mine_only: true, status: "in_progress" },
        })
      ).structuredContent,
    ).toMatchObject({ tasks: [{ id, controlKind: "handoff" }] });
    expect(await call(0, "get_task", {})).toMatchObject({ isAssignee: false });
    expect(await call(1, "get_task", {})).toMatchObject({
      agentId: b.id,
      isAssignee: true,
      version: 2,
      controls: [{ note: "構成は確定、残りは制作です" }],
    });
    expect((await read(0)).isError).toBe(true);
    expect((await read(1)).structuredContent).toMatchObject({ html:expect.stringContaining("合成資料") });
    await page.goto("/app#tasks/" + id);
    const detail = page.locator("#w02");
    page.on("dialog", (d) => d.accept());
    await detail.getByRole("button", { name: "一時停止", exact: true }).click();
    await expect(detail.getByRole("button", { name: "作業を再開", exact: true })).toBeVisible();
    expect(await call(1, "get_task", {})).toMatchObject({ paused: true });
    expect((await read(1)).isError).toBe(true);
    const file = detail.getByLabel("ファイルを選ぶ");
    await file.setInputFiles({
      name: "資料.html",
      mimeType: "text/html",
      buffer: Buffer.from("<h1>依頼仕様</h1>"),
    });
    // A refresh of the same task must not discard the selected file.
    await detail.getByRole("button", { name: "作業を再開", exact: true }).click();
    await expect(detail.getByRole("button", { name: "一時停止", exact: true })).toBeVisible();
    expect((await read(1)).isError).toBeFalsy();
    expect((await page.request.delete(link, {headers:{origin}})).status()).toBe(204);
    expect((await page.request.get(link)).status()).toBe(404);
    expect((await read(1)).isError).toBe(true);
    expect(await call(1, "list_attachments", {})).toMatchObject({ attachments:[] });
    await expect(detail.locator(".attachment-selection")).toContainText("資料.html");
    await detail.getByText(deleteOnly ? "担当AI・引き継ぎ先と共有して保存" : "添付する", { exact: true }).click();
    await expect(detail.getByRole("button", { name: /AI に共有/ })).toHaveCount(0);
    await detail.getByRole("button", { name:"資料.html をプレビュー" }).click();
    const share = detail.getByRole("checkbox", { name:"資料.html の担当 AI への共有" });
    if (deleteOnly) {
      await expect(share).toHaveCount(0);
    } else {
      await expect(share).toBeChecked();
      expect(await call(1, "list_attachments", {})).toMatchObject({ attachments: [{ name:"資料.html" }] });
      await share.uncheck();
      await expect(share).toBeEnabled();
      expect(await call(1, "list_attachments", {})).toMatchObject({ attachments: [] });
      await share.check();
      await expect(share).toBeEnabled();
    }
    const list = (await call(1, "list_attachments", {})) as { attachments: { id: string }[] };
    expect(await call(1, "get_attachment", { attachment_id: list.attachments[0].id })).toMatchObject({
      html: expect.stringContaining("依頼仕様"),
    });
    await call(1, "submit_artifact", {
      version: 4,
      name: "確認用.html",
      html: "<h1>完成しました</h1><script>alert(1)</script>",
    });
    await call(1, "report_progress", {
      version: 4,
      status: "waiting_for_input",
      message: "案内ページを確認してください",
    });
    await page.goto("/app?preview#todo");
    const artifacts = page.locator("#cards").getByText(/成果物を見る/);
    await expect(artifacts).toBeVisible();
    await page.locator("#cards textarea").fill("文字を大きく");
    await page.locator("#cards textarea").blur();
    await page.screenshot({ path: test.info().outputPath("review.png") });
    await artifacts.click();
    const preview = page.getByRole("dialog", { name: "成果物" });
    await expect(preview.frameLocator("iframe").getByRole("heading")).toHaveText("完成しました");
    await expect(preview.frameLocator("iframe").locator("script")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("preview.png") });
    await preview.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(page.locator("#cards textarea")).toHaveValue("文字を大きく");
    await page.locator("#cards").getByRole("button", { name: "送信" }).click();
    await expect(page.locator("#cards textarea")).toHaveCount(0);
    await expect(page.locator("#work-queue")).toContainText("制作係");
    expect(await call(1, "get_task", {})).toMatchObject({
      latestKind: "reply",
      message: "文字を大きく",
      reviewDecision: null,
    });
  } finally {
    await Promise.all(clients.map((c) => c.close()));
  }
});

test("作成画面は初期表示でテンプレートを自動取得せず、レシピ選択時に保存済みデータを読み込める", async ({ page }) => {
  await login(page, "templates@example.test");
  const templates = "/api/tasks/templates";
  const response = await page.request.post(templates, {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "週報", quick: true, description: "今週のまとめを作る", priority: "normal" },
  });
  expect(response.status()).toBe(201);
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(templates)) requests.push(request.url());
  });
  await page.goto("/app#create");
  const form = page.locator("#create-editor");
  await form.getByLabel("タイトル").fill("テスト");
  expect(requests).toEqual([]);
  await form.getByRole("button", { name: "レシピから入力" }).click();
  const dialog = page.getByRole("dialog", { name: "テンプレート（定型レシピ）" });
  await expect(dialog.getByText("週報")).toBeVisible();
  expect(requests.length).toBe(1);
  await dialog.getByRole("button", { name: "閉じる" }).click();
  expect((await (await page.request.get(templates)).json()).templates[0].name).toBe("週報");
  expect((await (await page.request.get("/api/tasks")).json()).tasks).toEqual([]);
});

test("PCで却下した案は登録せず、回答後に担当を変更しても会話を保持する", async ({ page }) => {
  await page.setViewportSize({ width: 1150, height: 830 });
  await login(page, "loop-desktop@example.test");
  const actor = await registerAgent(page, "調査係");
  const second = await registerAgent(page, "集計係");
  const api = agentClient(page, actor.token);
  const { id } = await api("", { title: "集計の依頼" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  const url = new URL("/mcp", page.url());
  const client = new Client({ name: "desktop", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization: "Bearer " + actor.token } },
      }),
    );
    const result = await client.callTool({
      name: "propose_task_plan",
      arguments: {
        task_id: id,
        version: 1,
        reason: "<script>分解</script>",
        steps: [
          { title: "下調べ", description: "出典を集める" },
          { title: "集計", description: "結果を表に" },
        ],
      },
    });
    expect(result.isError).not.toBe(true);
  } finally {
    await client.close();
  }
  await page.goto("/app?owner#todo");
  await page.locator("#work-inbox").getByText("提案を見る").click();
  const card = page.getByRole("dialog", { name: "提案を確認" });
  await expect(card).toContainText("<script>分解</script>");
  await expect(card.locator("script")).toHaveCount(0);
  await card.getByRole("button", { name: "却下" }).click();
  await expect(page.locator("#work-inbox")).toBeHidden();
  expect((await api("/" + id)).childIds).toHaveLength(0);
  await page.request.patch("/api/tasks/notifications", {
    headers: { origin: url.origin },
    data: { topic: "question", enabled: false },
  });
  const q = await api("/" + id + "/questions", { version: 1, message: "日本語でよいですか？" });
  expect(
    (
      await page.request.post("/api/tasks/" + id + "/replies", {
        headers: { origin: url.origin },
        data: { version: 2, questionId: q.latestEventId, message: "はい" },
      })
    ).ok(),
  ).toBe(true);
  await page.goto("/app?replied#tasks/" + id);
  const controls = page.locator("[data-work-controls]");
  await controls.getByText("担当を引き継ぐ").click();
  await chooseOption(controls.getByLabel("次の担当 AI"), second.id);
  await controls.getByLabel("引き継ぎメモ").fill("表を作成してください");
  page.once("dialog", (d) => d.accept());
  await controls.getByText("引き継ぎを確定").click();
  await expect(page.locator("#w02 .w-feed")).toContainText("表を作成してください");
  const resumed = await agentClient(page, second.token)("/" + id + "/resume", {
    version: 4,
    message: "再開します",
  });
  expect(resumed.events.find((e: { kind: string }) => e.kind === "reply").body).toBe("はい");
});
