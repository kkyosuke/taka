import { expect, test, type Locator } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { openHayate } from "./hayate-quick";
import { call, stubHayate } from "./hayate-provider";
import { capture, setup } from "./workflow";
import { registerAgent } from "./task-client";
import { readable, setDarkMode } from "./contrast";

test.use({ reducedMotion: "reduce", hasTouch: true });

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

async function ask(chat: Locator, question: string) {
  const field = chat.locator(".ask-message textarea");
  await field.fill(question);
  await field.press("Control+Enter");
}

for (const width of [390, 1280]) {
  test("詳細の表示依頼、本人の判断、通知からの再相談 " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { api } = await setup(page, "dialog-review-" + width + "-" + test.info().repeatEachIndex);
    const title = "春のイベントの告知文";
    const { id } = await api("", { title, description: "開催日と会場を確認して、告知文を仕上げます。" }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
    await api("/" + id + "/questions", { version: 1, questionType: "review", message: "日程と会場を追記しました。この内容でよいですか？" });
    const posts = await stubHayate(page, q => q.includes("開いて") ?
      call("show_task", { number: q.includes("99") ? 99 : 1 }) : { text: "判断を確認しました。" });
    await page.goto("/app");
    const chat = await openHayate(page, false);
    const panel = chat.locator(".hayate-task-dialog:modal");
    const receipt = chat.locator(".hayate-decision");
    await ask(chat, "#99を開いて");
    await expect(chat.locator(".hayate-answer")).toContainText("見つかりません");
    await expect(panel).toHaveCount(0);
    await ask(chat, "#1の詳細を開いて");
    await expect(panel.getByRole("heading", { name: title })).toBeVisible();
    await expect(panel).toContainText("日程と会場を追記");
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, "task-dialog-" + width);
    await panel.getByText("承認・修正依頼").click();
    const confirm = page.locator(".hayate-action-dialog[open]");
    await expect(confirm.locator("input:checked")).toHaveCount(0);
    await confirm.getByText("承認", { exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(receipt).toHaveCount(0);
    expect((await api("/" + id)).latestKind).toBe("question");
    await panel.getByText("承認・修正依頼").click();
    await confirm.getByText("承認", { exact: true }).click();
    await confirm.locator("textarea").fill("確認用の私信");
    await confirm.getByText("この内容で返信").click();
    await expect(panel).toHaveCount(0);
    await expect(receipt).toHaveText("成果を承認しました#1 " + title);
    await expect(chat.locator(".hayate-result")).toContainText("再開待ち");
    await capture(page, "approved-" + width);
    expect(posts).toHaveLength(2);
    await ask(chat, "判断の結果は？");
    await expect(chat.locator(".hayate-answer")).toHaveText("判断を確認しました。");
    expect(posts[2]).toMatchObject({ contexts: [{ kind: "task", taskId: id }] });
    expect(posts[2].history?.at(-1)).toEqual({ question: "（画面での判断）", answer: "#1 成果を承認しました。" });
    expect(JSON.stringify(posts[2].history)).not.toContain("確認用の私信");
    await expect(chat.locator(".hayate-chat-history .hayate-decision")).toHaveCount(1);
    await receipt.click();
    await expect(panel.locator(".review-badge")).toHaveText("承認");
    await expect(panel.getByText("承認・修正依頼")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(chat).toBeVisible();
    await chat.locator(".hayate-chat-history .hayate-result").click();
    await expect(panel.locator(".review-badge")).toHaveText("承認");
    await panel.getByText("チャットに戻る").click();
    await expect(receipt).toHaveCount(1);
  });
}

test("操作案からの拒否は保存後に1通だけ残り、次の応答で消えない", async ({ page }) => {
  const { api } = await setup(page, "dialog-deny-" + test.info().repeatEachIndex);
  const { id } = await api("", { title: "案内メールの配信" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  await api("/" + id + "/questions", { version: 1, questionType: "permission", message: "全員に送ってよいですか？" });
  const sent = await stubHayate(page, q => q === "一覧" ? call("search_tasks", {}) :
    q === "返信したい" ? call("propose_action", { action: "reply" }) : { text: "了解しました。" });
  await page.goto("/app");
  const chat = await openHayate(page, false);
  await ask(chat, "一覧");
  await chat.locator(".hayate-result").click();
  await chat.getByText("チャットに戻る").click();
  await ask(chat, "返信したい");
  await chat.locator(".hayate-action-proposal").click();
  const form = page.locator(".hayate-action-dialog[open]");
  await form.getByText("拒否", { exact: true }).click();
  await form.getByText("この内容で返信").click();
  await expect(chat.locator(".hayate-decision")).toHaveText("実行を拒否しました#1 案内メールの配信");
  await expect(chat.locator(".hayate-action-proposal")).toHaveCount(0);
  expect((await api("/" + id)).events.at(-1)).toMatchObject({ permissionDecision: "deny" });
  await capture(page, "denied-390");
  await ask(chat, "ありがとう");
  await expect(chat.locator(".hayate-answer")).toHaveText("了解しました。");
  expect(sent.at(-1)?.history?.at(-1)?.answer).toBe("#1 実行を拒否しました。");
  await expect(chat.locator(".hayate-decision")).toHaveCount(1);
});

test("分解・引き継ぎ・追加タスクの提案もチャットから承認または却下できる", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const { api, agent, origin } = await setup(page, "dialog-proposals-" + test.info().repeatEachIndex);
  const other = await registerAgent(page, "制作係");
  const { id } = await api("", { title: "告知ページの制作" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  const client = new Client({ name: "chat-dialog-test", version: "1" });
  const propose = async (name: string, args: object) => {
    const result = await client.callTool({ name, arguments: { task_id: id, ...args } });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  };
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", origin), {
      requestInit: { headers: { authorization: "Bearer " + agent.token } },
    }));
    await propose("propose_task_plan", { version: 1, reason: "文章と画像を分けて進めます。", steps: [
      { title: "見出しの確認", description: "日付と場所を確認します。" },
      { title: "画像の選定", description: "掲載候補を2枚選びます。" },
    ] });
    await setDarkMode(page);
    await stubHayate(page, () => call("show_task", { number: 1 }));
    await page.goto("/app");
    const chat = await openHayate(page, false);
    await ask(chat, "#1を開いて");
    const panel = chat.locator(".hayate-task-dialog:modal");
    const decisions = chat.locator(".hayate-decision strong");
    await expect(panel.getByText("承認して分解")).toBeVisible();
    await readable(panel.locator(".work-card li p").first());
    await capture(page, "task-plan-1280");
    await panel.getByText("承認して分解").click();
    await expect(decisions).toHaveText(["タスク分解案を承認しました"]);
    expect((await api("/" + id)).childIds).toHaveLength(2);
    await propose("request_handoff", { version: 1, target_id: other.id, reason: "制作を引き継ぎます。" });
    await chat.locator(".hayate-result").click();
    await expect(panel.getByText("承認して引き継ぐ")).toBeVisible();
    await panel.getByText("却下").click();
    await expect(decisions).toHaveText(["タスク分解案を承認しました", "引き継ぎ案を却下しました"]);
    expect((await api("/" + id)).agentId).toBe(agent.id);
    await propose("propose_followup_task", { title: "告知後の振り返り", description: "閲覧数を集計", reason: "公開後に確認するため" });
    await page.setViewportSize({ width: 390, height: 844 });
    await chat.locator(".hayate-result").click();
    await expect(panel.getByText("承認して作成")).toBeVisible();
    await readable(panel.locator(".followup-card h3"));
    await readable(panel.locator(".followup-card dd").first());
    await readable(panel.locator(".followup-meta").first());
    await capture(page, "task-followup-390");
    await panel.getByText("承認して作成").click();
    await expect(decisions).toHaveText(["タスク分解案を承認しました", "引き継ぎ案を却下しました", "追加タスクの提案を承認しました"]);
    const result = await (await page.request.get("/api/tasks/" + id)).json();
    expect(result.followupProposals[0].createdTaskId).toBeTruthy();
  } finally {
    await client.close();
  }
});

test("最初の発話前でも添付したタスクで許可でき、下書きを保って通知を読む", async ({ page }) => {
  const { api } = await setup(page, "dialog-before-send-" + test.info().repeatEachIndex);
  const { id } = await api("", { title: "会場を予約" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  await api("/" + id + "/questions", { version: 1, questionType: "permission", message: "会場を予約しますか？" });
  const sent = await stubHayate(page);
  await page.goto("/app");
  const chat = await openHayate(page, false);
  const field = chat.locator(".ask-message textarea");
  await field.fill("当日の準備も相談したい");
  await chat.locator(".hayate-context-button").click();
  await chat.getByRole("option", { name: /会場を予約/ }).click();
  await chat.locator(".hayate-ctx-open").click();
  await chat.getByText("許可・拒否").click();
  const form = page.locator(".hayate-action-dialog[open]");
  await form.getByText("許可", { exact: true }).click();
  await form.getByText("この内容で返信").click();
  await expect(chat.locator(".hayate-decision")).toHaveText("実行を許可しました#1 会場を予約");
  await expect(field).toHaveValue("当日の準備も相談したい");
  expect((await api("/" + id)).events.at(-1)).toMatchObject({ permissionDecision: "allow" });
  expect(sent).toHaveLength(0);
});
