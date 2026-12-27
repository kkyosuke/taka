import { fetchUnconditional } from "./workflow";
import { chooseOption } from "./board-choice";
import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { openHayate, openProposal, proposeQuick } from "./hayate-quick";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

test.beforeEach(async ({page}) => { await stubHayate(page); });

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.155" } });

const routingToggle = (page: import("@playwright/test").Page) =>
  page.getByRole("switch", { name: "ハヤテに自動で割り振ってもらう" });

async function enableRouting(page: import("@playwright/test").Page) {
  await page.goto("/account");
  const toggle = routingToggle(page);
  await expect(toggle).toBeEnabled();
  await toggle.check();
  await expect(toggle).toBeChecked();
  await page.goto("/app#tasks");
}

test("アカウントの一つのスイッチで自動振り分けと同一ボードの外部許可を切り替える", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.248" });
  await page.setViewportSize({ width: 320, height: 844 });
  await login(page, "hayate-setting@example.test");
  const agent = await registerAgent(page, "表示担当");
  const db = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite", { readOnly: true });
  const boardId = db.prepare("SELECT board_id FROM agent WHERE id=?").get(agent.id)!.board_id;
  db.close();
  // Simulate feature availability only. The local server never calls a provider.
  let visibleBoard: typeof boardId | undefined = boardId;
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    await route.fulfill({ response, json: { ...await response.json(), geminiBoardId: visibleBoard, hayateUsesGemini: true } });
  });
  const dialog = page.getByRole("dialog", { name: "ハヤテに聞く" });
  const key = "taka:hayate-routing:v1:" + boardId;
  await page.evaluate(({boardId}) => {
    localStorage.setItem("taka:gemini:v1:" + boardId, "yes");
    localStorage.setItem("taka:hayate-routing:v1:other-board", "gemini");
  }, {boardId});
  let visit = 0;
  const open = async () => {
    // A fresh document guarantees the latest mocked board availability is read.
    await page.goto("/app?routing-test=" + ++visit + "#tasks");
    await expect(page.locator(".search select option").filter({ hasText: "表示担当" }).first()).toBeAttached();
    await openHayate(page);
    await expect(dialog.getByRole("textbox")).toHaveCount(1);
    await expect(dialog.getByRole("checkbox").or(dialog.getByRole("switch"))).toHaveCount(0);
    const picker = dialog.getByRole("combobox", { name: /^プロジェクト/ });
    await expect(picker).toHaveText("未設定");
    await expect(picker).toHaveAttribute("aria-expanded", "false");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  };
  const submit = async () => {
    await proposeQuick(dialog, "画面を確認してください");
    const saved = page.waitForResponse((r) => r.url().endsWith("/api/tasks/requests") && r.request().method() === "POST");
    await dialog.getByRole("button", { name: "タスクを作成", exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    await dialog.getByRole("link", { name: "作成したタスクを見る" }).click();
    await expect(page.locator("#w02")).toBeVisible();
    return { payload: response.request().postDataJSON(), task: await response.json() };
  };
  await page.goto("/account");
  const card = page.getByRole("region", {name: "ざっくり依頼の振り分け"});
  await expect(routingToggle(page)).toBeEnabled();
  await expect(routingToggle(page)).not.toBeChecked();
  await expect(card.getByRole("switch")).toHaveCount(1);
  await expect(card.getByRole("checkbox")).toHaveCount(0);
  await expect(card).toContainText("依頼本文や名前は送りません");
  await card.screenshot({ path: test.info().outputPath("account-off.png"), animations: "disabled" });
  await open();
  await page.screenshot({ path: test.info().outputPath("quick-text.png"), animations: "disabled" });
  const off = await submit();
  expect(off.payload).toHaveProperty("autoAssign", false);
  expect(off.payload).not.toHaveProperty("geminiBoardId");
  expect(off.task).toMatchObject({ hayate: null, projectId: null, assignedAgentId: null });

  await page.evaluate((key) => localStorage.setItem(key, "local"), key);
  await open();
  expect((await submit()).payload).toMatchObject({ autoAssign: false });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/account");
  await expect(routingToggle(page)).not.toBeChecked();
  await expect(routingToggle(page)).toBeEnabled();
  await routingToggle(page).press("Space");
  await expect(routingToggle(page)).toBeChecked();
  await page.reload();
  await expect(routingToggle(page)).toBeChecked();
  await card.screenshot({ path: test.info().outputPath("account-on.png"), animations: "disabled" });
  visibleBoard = undefined;
  await open();
  const on = await submit();
  expect(on.payload).toHaveProperty("autoAssign", true);
  expect(on.payload).not.toHaveProperty("geminiBoardId");

  // A different board cannot use the same consent.
  visibleBoard = "other-board";
  await open();
  expect((await submit()).payload).not.toHaveProperty("geminiBoardId");
  visibleBoard = boardId;
  await open();
  expect((await submit()).payload).toMatchObject({ autoAssign: true, geminiBoardId: boardId });
  await expect(page.locator("#w02 .hayate-result")).toContainText("Gemini 利用不可");

  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto("/account");
  await expect(routingToggle(page)).toBeChecked();
  // Previous dual opt-in uses this same saved value, unlike previous local-only.
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe("gemini");
  await routingToggle(page).uncheck();
  await expect(routingToggle(page)).not.toBeChecked();
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBeNull();
  await page.setViewportSize({ width: 390, height: 844 });
  await open();
  const disabled = await submit();
  expect(disabled.payload).toHaveProperty("autoAssign", false);
  expect(disabled.payload).not.toHaveProperty("geminiBoardId");
});

test("320pxの追加は詳細専用。ハヤテだけをリセットし、権限のあるAIだけが実績で未分類依頼を分類する", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await login(page, "quick-create@example.test");
  await enableRouting(page);
  const origin = new URL(page.url()).origin;
  const headers = { origin };
  const submit = (path: string, data: object) => page.request.post("/api/tasks/" + path, { headers, data });
  const project = async (name: string) => {
    const response = await submit("projects", { name, color: "#2255aa" });
    expect(response.ok()).toBe(true);
    return (await response.json()).id as string;
  };
  const web = await project("Web");
  const wrong = await project("別分類");
  const triage = await registerAgent(page, "受付担当");
  const api = agentClient(page, triage.token);
  const past = await api("", { title: "スマホの検索欄を改善", projectId: web }, 201);
  await api("/" + past.id + "/claim", { assignedOnly: false });
  await api("/" + past.id + "/complete", { version: 1, message: "完了" });
  await page.reload();

  const add = page.getByRole("link", { name: "タスクを追加" });
  const editor = page.locator("#page-create");
  const title = editor.getByRole("textbox", { name: "タイトル" });
  const requests: Record<string, unknown>[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/tasks/requests") requests.push(req.postDataJSON());
  });
  await page.goto("/app#todo");
  const beforeCreate = page.url();
  await add.click();
  await expect(editor.getByRole("heading", { name: "作成", exact: true })).toBeFocused();
  await expect(page).toHaveURL(/#create$/);
  await expect(add).toHaveAttribute("aria-current", "page");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(title).toBeVisible();
  await expect(title).not.toBeFocused();
  await expect(editor.getByRole("textbox", { name: "やりたいこと" })).toHaveCount(0);
  await editor.screenshot({ path: test.info().outputPath("mobile-detailed.png"), animations: "disabled" });
  await title.fill("送っていない詳細下書き");
  await chooseOption(editor.getByLabel("プロジェクト"), wrong);
  await page.goBack();
  await expect(page).toHaveURL(beforeCreate);
  const hayate = await openHayate(page);
  const brief = "スマホで検索したあと、一覧に戻っても検索条件を残してほしい";
  const expectedTitle = "スマホの一覧で検索条件を保持";
  const expectedDescription = "スマホで検索結果を開いたあと、一覧に戻っても同じ条件で結果を確認できるようにする。";
  await proposeQuick(hayate, brief);
  await expect(hayate.locator(".hayate-task-snapshot dd")).toHaveText([expectedTitle, expectedDescription]);
  await hayate.getByRole("button", {name:"チャットに戻る"}).click();
  await hayate.getByRole("button", { name: "閉じる" }).click();
  await expect(hayate).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(/#create$/);
  await expect(title).toHaveValue("送っていない詳細下書き");
  await expect(editor.getByLabel("プロジェクト")).toHaveAttribute("data-value", wrong);
  await page.goBack();
  await openHayate(page);
  await expect(hayate.getByRole("textbox")).toHaveValue("");
  await proposeQuick(hayate, brief);
  expect(requests).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("mobile-confirmation.png"), animations: "disabled" });
  await hayate.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await hayate.getByRole("link", { name: "作成したタスクを見る" }).click();
  const detail = page.locator("#w02");
  await expect(detail.getByRole("heading", { name: expectedTitle, exact: true })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ title: expectedTitle, quickText: expectedDescription, autoAssign: true });
  expect(requests[0]).not.toHaveProperty("projectId");
  const task_id = new URL(page.url()).hash.split("/")[1];

  const client = new Client({ name: "quick-test-stub", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", origin), {
      requestInit: { headers: { authorization: "Bearer " + triage.token } },
    }));
    const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    expect((await call("list_intake")).isError).toBe(true);
    const allowed = await page.request.patch("/api/tasks/agents/" + triage.id, { headers, data: { routeIntake: true } });
    expect(allowed.ok()).toBe(true);
    const list = await call("list_intake");
    expect(list.structuredContent).toMatchObject({
      requests: [expect.objectContaining({ id: task_id, quickProjectOpen: true, projectId: null, description: expectedDescription })],
      projects: expect.arrayContaining([{ id: web, name: "Web" }, { id: wrong, name: "別分類" }]),
    });
    const [entry] = (list.structuredContent as { requests: { assignmentVersion: number; requestVersion: number }[] }).requests;
    const route = {
      task_id, reason: "同じ検索の完了実績", project_id: web, project_evidence_task_id: past.id,
      project_confidence: "high", assignment_version: entry.assignmentVersion, request_version: entry.requestVersion,
    };
    expect((await call("route_intake", { ...route, project_confidence: "low" })).isError).toBe(true);
    expect((await call("route_intake", { ...route, project_id: wrong })).isError).toBe(true);
    const done = await call("route_intake", route);
    expect(done.isError).not.toBe(true);
    expect(done.structuredContent).toMatchObject({
      status: "pending", assignedAgentId: null, projectId: web, quickProjectReason: route.reason, events: [],
    });
    expect((await call("route_intake", route)).isError).toBe(true);
    const replay = await submit("requests", requests[0]);
    expect(replay.ok()).toBe(true);
    expect(await replay.json()).toMatchObject({ id: task_id, projectId: web, description: expectedDescription });
    expect((await submit("requests", { ...requests[0], quickText: "変更した本文" })).status()).toBe(409);

    await page.reload();
    await expect(detail.getByText(route.reason, { exact: true })).toBeVisible();
    await detail.getByRole("button", { name: "依頼を編集" }).click();
    const edit = page.locator("#request-editor");
    await expect(edit.getByRole("heading", { name: "依頼を編集" })).toBeFocused();
    await expect(edit.getByLabel("タイトル")).not.toBeFocused();
    await edit.getByRole("combobox", { name: /^プロジェクト/ }).click();
    await edit.getByRole("option", { name: "別分類" }).click();
    await expect(edit.locator("select[name=projectId]")).toHaveValue(wrong);
    await expect(edit.getByRole("combobox", { name: /^プロジェクト/ })).toHaveText("別分類");
    await expect(edit.getByLabel("タイトル")).not.toBeFocused();
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const priority = await edit.getByRole("combobox", { name: "優先度" }).boundingBox();
      const deadline = await edit.locator("input[name=dueOn]").boundingBox();
      expect(Math.abs(priority!.y - deadline!.y)).toBeLessThan(1);
      expect(priority!.height).toBe(deadline!.height);
      expect(await edit.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await edit.getByRole("button", { name: "変更を保存" }).click();
    await expect(detail.getByText("別分類", { exact: true })).toBeVisible();
    await expect(detail.getByText(route.reason, { exact: true })).toHaveCount(0);
    const current = await call("list_intake");
    expect(current.structuredContent).toMatchObject({
      requests: [expect.objectContaining({ id: task_id, projectId: wrong, quickProjectOpen: false })],
    });
  } finally { await client.close(); }
  await page.goto("/app#tasks");
  const listCta = page.getByRole("button", { name: "依頼する", exact: true });
  await expect(listCta).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 850 });
  await expect(listCta).toBeVisible();
  await listCta.click();
  const desktop = page.getByRole("dialog", { name: "AI にタスクを依頼" });
  await expect(desktop.getByRole("textbox", { name: "タイトル" })).toBeFocused();
  await expect(desktop.getByRole("textbox", { name: "やりたいこと" })).toHaveCount(0);
});

test("PCでも普段の質問はそのまま。意図の確認と再送は明示する", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await loginByAPI(page.request, "quick-independent@example.test");
  await page.goto("/app#todo");
  const dialog = await openHayate(page, false);
  const field = dialog.getByRole("textbox");
  const create = dialog.getByRole("button", { name: "タスクを作成", exact: true });
  const optOut = dialog.getByRole("button", { name: "今回は作らない" });
  const registration = dialog.getByRole("dialog", { name: "タスク案の確認" }).getByRole("status");
  const release = Promise.withResolvers<void>();
  const payloads: object[] = [];
  let requestAttempts = 0;
  const providerTraffic: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname.endsWith("/ask")) providerTraffic.push(req.url());
  });
  await page.route("**/api/tasks/requests", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    payloads.push(route.request().postDataJSON());
    if (++requestAttempts === 1) {
      // Server committed but response did not reach the browser: preserve the id on retry.
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await release.promise;
      return route.abort("failed");
    }
    return route.continue();
  });
  await field.fill("朝のレポート");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toContainText("おはようございます");
  await expect(create).toHaveCount(0);
  await field.fill("タスクはどうやって作成できますか？");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toBeVisible();
  await expect(create).toHaveCount(0);
  await proposeQuick(dialog, "公開前にリンクを確認して");
  await optOut.click();
  await expect(create).toHaveCount(0);
  await expect(dialog.locator(".hayate-answer")).not.toContainText("この内容でタスクを作成しますか？");
  await proposeQuick(dialog, "公開前にリンクを確認して");
  await page.keyboard.press("Escape");
  await field.fill("来週の案内を準備したい");
  await expect(create).toBeHidden();
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-task-snapshot dd")).toHaveText(["来週の案内を準備", "来週使う案内を用意する。"]);
  expect(payloads).toHaveLength(0);
  expect(providerTraffic).toHaveLength(5);
  await openProposal(dialog);
  await page.screenshot({ path: test.info().outputPath("desktop-confirmation.png"), animations: "disabled" });
  await create.click();
  try {
    await expect(registration).toContainText("登録中");
  } finally {
    release.resolve();
  }
  await expect(registration).toContainText("通信に失敗");
  await expect(dialog.locator(".hayate-task-snapshot dd")).toHaveText(["来週の案内を準備", "来週使う案内を用意する。"]);
  await page.keyboard.press("Escape");
  await field.fill("タイトルを変えよう");
  await field.clear();
  await openProposal(dialog);
  await expect(create).toBeVisible();
  await create.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(dialog.getByRole("status").locator('[data-outcome="created"]')).toContainText("タスクを作成しました");
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual(payloads[0]);
  expect(payloads[1]).toMatchObject({ title: "来週の案内を準備", quickText: "来週使う案内を用意する。", autoAssign: false });
  await dialog.getByRole("link", { name: "作成したタスクを見る" }).click();
  await expect(page.locator("#w-title")).toHaveText("来週の案内を準備");
  await page.goBack();
  await expect(page).toHaveURL(/#todo$/);
  expect(providerTraffic).toHaveLength(5);
});

test("ハヤテが新しいざっくり依頼だけを分類し、実績のある AI に未着手で渡す", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "hayate-board@example.test");
  await enableRouting(page);
  const ai = await registerAgent(page, "デザイン担当");
  const api = agentClient(page, ai.token);
  const project = await (await page.request.post("/api/tasks/projects", {
    headers: { origin: new URL(page.url()).origin }, data: { name: "モバイル開発", color: "#2255aa" },
  })).json();
  for (const title of ["モバイルの一覧画面を改善", "設定画面のボタン配置"]) {
    const past = await api("", { title, projectId: project.id }, 201);
    await api("/" + past.id + "/claim", { assignedOnly: false });
    await api("/" + past.id + "/complete", { version: 1, message: "確認済み" });
  }
  await page.reload();
  const hayate = await openHayate(page);
  await proposeQuick(hayate, "スマホの検索画面を改善したい");
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/tasks/requests") && r.request().method() === "POST");
  await hayate.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await hayate.getByRole("link", { name: "作成したタスクを見る" }).click();
  const initial = await (await saved).json();
  expect(initial).toMatchObject({ hayate: "classifying", assignedAgentId: null, status: "pending" });
  const detail = page.locator("#w02");
  await expect(detail.getByRole("button", { name: /担当予定: デザイン担当/ })).toBeVisible();
  await expect(detail.getByText("モバイル開発", { exact: true })).toBeVisible();
  await expect(detail.locator(".hayate-result")).toContainText("Gemini オフ");
  await expect(detail.locator(".hayate-result")).toContainText("2件中2件");
  const assigned = await api("/" + initial.id);
  expect(assigned).toMatchObject({ assignedAgentId: ai.id, projectId: project.id, status: "pending", events: [] });
  expect(assigned).not.toHaveProperty("hayateDecision");
  await page.goto("/app#tasks");
  await page.reload();
  await expect(page.locator("#list").getByRole("button", { name: /担当予定: デザイン担当/ })).toBeVisible();
});
