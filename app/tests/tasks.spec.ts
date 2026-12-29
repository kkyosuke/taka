import { chooseOption } from "./board-choice";
import { test, expect } from "@playwright/test";
import { agentClient, registerAgent, login } from "./task-client";

// Give this browser its own client address for Better Auth's per-IP OTP limit.
test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.42" } });

test("スマホでキーを発行し、タスクの質問に返信。PC で履歴と成果物を確認する", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  expect((await page.request.get("/api/tasks")).status()).toBe(401);
  await login(page, "tasks@example.test");
  await expect(page.locator(".home-icon")).toHaveAttribute("data-flight", "rest");
  await page.getByText("AI エージェントを登録する").click();
  await page.getByRole("button", { name: "エージェントを追加" }).click();
  await page.getByLabel("エージェント名").fill("Codex");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(
    page.locator("#settings-content .s-code code").first(),
  ).toHaveText(new URL(page.url()).origin + "/mcp");
  await page.screenshot({ path: test.info().outputPath("mcp-settings.png") });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "MCP の URL をコピー" }).click();
  await expect(page.locator(".taka-toast")).toContainText(
    "URL をコピーしました。",
  );
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    new URL(page.url()).origin + "/mcp",
  );
  await page.getByText("API キーを発行").click();
  const code = page.locator("#key-result code");
  await expect(code).toBeVisible();
  const token = await code.innerText();
  const api = agentClient(page, token);
  await page.getByRole("link", { name: "タスク一覧" }).click();
  await expect(code).toHaveCount(0);
  const origin = new URL(page.url()).origin;
  expect(
    (
      await page.request.post("/api/tasks/agents", {
        headers: { origin: "https://invalid.example" },
        data: { name: "NG" },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await page.request.get("/api/tasks", {
        headers: { authorization: "Bearer invalid" },
      })
    ).status(),
  ).toBe(401);
  const project = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "鷹", color: "#205bda" },
  });
  expect(project.status()).toBe(200);
  const { id: projectId } = await project.json();
  expect((await api("/projects")).projects[0].id).toBe(projectId);
  await api("/board", undefined, 403);
  const task = await api(
    "",
    { title: "レビュー", description: "対象のファイルを確認", projectId },
    201,
  );
  const id = "/" + task.id;
  await api(id, { title: "日次レビュー", status: "completed" }, 400, "PATCH");
  await api(id, { title: "日次レビュー" }, 200, "PATCH");
  expect((await api("?claimable_only=true&q=日次")).tasks).toHaveLength(1);
  await api(id + "/claim", { assignedOnly: false });
  await api(id + "/claim", { assignedOnly: false }, 409);
  await api(id + "/resume", { version: 1, message: "未回答" }, 409);
  await api(id + "/progress", { message: "12 件のうち 8 件確認", version: 1 });
  const asked = await api(id + "/questions", {
    message: "残りの自動生成ファイルも対象に含めますか？",
    version: 2,
  });
  await api(
    id + "/replies",
    { version: 3, questionId: asked.latestEventId, message: "代理" },
    403,
  );
  await page.locator("nav .home").click();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const deck = page.locator("#cards .deck");
  await expect(deck).toContainText("8 件確認");
  await expect(page.locator(".home-icon")).toHaveAttribute("data-flight", "hover");
  await expect(deck).toContainText("残りの自動生成ファイル");
  await page.screenshot({ path: test.info().outputPath("mobile.png") });
  await deck.getByRole("button", { name: "スキップ" }).click();
  await page.getByText("もう一度表示").click();
  const next = await api("", { title: "次の仕事" }, 201);
  await api("/" + next.id + "/claim", { assignedOnly: false });
  await api("/" + next.id + "/questions", {
    version: 1,
    message: "次に進みますか？",
  });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("#badge")).toHaveText("2");
  await deck.getByRole("textbox").fill("除外してください");
  await page.route("**/replies", (route) => route.abort(), { times: 1 });
  await deck.getByRole("button", { name: "送信" }).click();
  await expect(page.locator(".taka-toast[role=alert]")).toBeVisible();
  await expect(deck.getByRole("textbox")).toHaveValue("除外してください");
  await deck.getByRole("button", { name: "送信" }).click();
  await expect(page.locator("#badge")).toHaveText("1");
  await expect(page.locator("#cards .deck:not(.outgoing) h1")).toHaveText(
    "次の仕事",
  );
  await expect(page.getByRole("button", { name: /返信履歴|返信済み/ })).toHaveCount(0);
  await page.reload();
  await page.setViewportSize({ width: 1366, height: 920 });
  await page.getByRole("button", { name: "返信済み 1", exact: true }).click();
  await expect(page.locator("#cards .mine")).toContainText("除外してください");
  const detail = await api(id);
  expect(detail.status).toBe("waiting_for_input");
  expect(detail.events.at(-1).questionId).toBe(asked.latestEventId);
  await api(id + "/resume", { version: detail.version, message: "除外します" });
  await api(id + "/questions", { version: 5, message: "公開しますか？" });
  await page.setViewportSize({ width: 1366, height: 920 });
  await page.goto("/app#tasks");
  await page.reload();
  await page.getByLabel("タスクを検索").fill("日次");
  await chooseOption(page.locator("#task-filter-options").getByRole("combobox", { name: "プロジェクト", exact: true }), projectId);
  await page.locator("#board .card").click();
  await expect(page.locator("#w02")).toContainText("除外します");
  await page.locator("#w02 textarea").fill("お願いします");
  await page.locator("#w02 .reply button[type=submit]").click();
  await expect(page.locator("#w02 .awaiting")).toBeVisible();
  await api(id + "/resume", { version: 7, message: "公開しました" });
  await api(
    id + "/complete",
    { version: 8, message: "完了", artifactUrl: "javascript:alert(1)" },
    400,
  );
  await api(id + "/complete", {
    version: 8,
    message: "レビュー完了",
    artifactUrl: "https://example.org/report",
  });
  await page.reload();
  await expect(
    page.getByRole("link", { name: /成果物を開く/ }),
  ).toHaveAttribute("href", "https://example.org/report");
  await expect(page.locator("#w02 .mine")).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath("desktop.png") });
  await page.getByRole("button", { name: "タスク一覧に戻る" }).click();
  await api("", { title: '<img src=x> "タスク"' }, 201);
  await page.reload();
  await expect(page.locator("#board")).toContainText("<img src=x>");
  await expect(page.locator("#board img[src=x]")).toHaveCount(0);
  const workerOne = await registerAgent(page, "Codex");
  const other = agentClient(page, workerOne.token);
  const fresh = await api("", { title: "同時引き受け" }, 201);
  const concurrent = await Promise.all(
    [api, other].map((client) => client("/" + fresh.id)),
  );
  expect(concurrent.map((item) => item.version)).toEqual([0, 0]);
  const claim = (token: string) =>
    page.request.post("/api/tasks/" + fresh.id + "/claim", {
      headers: { authorization: "Bearer " + token },
      data: { assignedOnly: false },
    });

  const responses = await Promise.all([claim(workerOne.token), claim(token)]);
  expect(responses.map((r) => r.status()).sort()).toEqual([200, 409]);
  expect((await api("/" + fresh.id)).events).toHaveLength(1);
  expect(errors).toEqual([]);
});
