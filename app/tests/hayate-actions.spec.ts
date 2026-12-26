import { expect, test } from "@playwright/test";
import { openHayate } from "./hayate-quick";
import { call, stubHayate } from "./hayate-provider";
import { capture, setup } from "./workflow";
import { registerAgent } from "./task-client";

test.use({ reducedMotion: "reduce", hasTouch: true });

// A save can close the dialog before the intercepted board refresh has finished.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

for (const width of [390, 1280]) {
  test(`操作案からの担当変更と成果確認には本人の確定が必要 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { api, agent, origin } = await setup(page, "workspace-action-" + width + "-" + test.info().repeatEachIndex);
    const pending = await (await page.request.post("/api/tasks/requests", {
      headers: { origin }, data: { title: "告知文の校正", requestId: crypto.randomUUID() },
    })).json();
    const review = await api("", { title: "掲載する写真を確認" }, 201);
    await api("/" + review.id + "/claim", { assignedOnly: false });
    await api("/" + review.id + "/questions", { version: 1, questionType: "review", message: "この写真で進めてよいですか？" });
    await stubHayate(page, q => q === "一覧" ? call("search_tasks", {}) :
      call("propose_action", { action: "assign", agent: "Codex" }));
    await page.goto("/app");
    const chat = await openHayate(page, false);
    const field = chat.locator(".ask-message textarea");
    const send = async (text: string) => {
      await field.fill(text);
      await field.press("Control+Enter");
    };
    await send("一覧");
    const panel = chat.locator(".hayate-workspace[open]");
    const card = chat.locator(".hayate-result").filter({ hasText: "校正" });
    await card.click();
    await expect(panel.getByText("担当を変更")).toBeVisible();
    if (width < 960) await panel.getByText("チャットに戻る").click();
    await send("これをCodexにお願い");
    const proposal = chat.locator(".hayate-action-proposal");
    await expect(proposal).toBeVisible();
    await capture(page, "action-proposal-" + width);
    await proposal.click();
    const assign = page.locator(".assignment-dialog[open]");
    await expect(assign.locator("input:checked")).toHaveValue(agent.id);
    await assign.getByText("キャンセル").click();
    expect((await api("/" + pending.id)).assignedAgentId).toBeFalsy();
    await proposal.click();
    await assign.getByText("保存").click();
    await expect(card).toContainText("Codex");
    expect((await api("/" + pending.id)).assignedAgentId).toBe(agent.id);
    await chat.locator(".hayate-result").filter({ hasText: "写真" }).click();
    await panel.getByText("承認・修正依頼").click();
    const box = page.locator(".hayate-action-dialog[open]");
    await expect(box).toContainText("#2 掲載する写真を確認");
    await expect(box).toContainText("この写真で進めてよいですか");
    await expect(box.locator("input:checked")).toHaveCount(0);
    const save = box.getByRole("button", { name: "この内容で返信" });
    await save.click();
    expect((await api("/" + review.id)).latestKind).toBe("question");
    await box.getByText("修正依頼", { exact: true }).click();
    await box.locator("textarea").fill("明るさを調整してください");
    await capture(page, "action-review-" + width);
    await page.route("**/api/tasks/" + review.id + "/replies",
      route => route.fulfill({ status: 503, json: { error: "一時エラー" } }), { times: 1 });
    await save.click();
    await expect(box.getByRole("alert")).toContainText("再試行");
    await expect(chat.locator(".hayate-decision")).toHaveCount(0);
    await expect(box.locator("textarea")).toHaveValue("明るさを調整してください");
    await save.click();
    await expect(box).toHaveCount(0);
    await expect(panel).toContainText("明るさを調整してください");
    await expect(chat.locator(".hayate-decision")).toHaveText("成果の修正を依頼しました#2 掲載する写真を確認");
    const result = await api("/" + review.id);
    expect(result.events.at(-1)).toMatchObject({ kind: "reply", reviewDecision: "request_changes" });
    await expect(chat).toBeVisible();
  });
}

test("進行中は確認後に一時停止、再開、担当の引き継ぎができる", async ({ page }) => {
  const { api } = await setup(page, "workspace-transfer-" + test.info().repeatEachIndex);
  const other = await registerAgent(page, "Claude");
  const { id } = await api("", { title: "画像を調整" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  await stubHayate(page, () => call("search_tasks", {}));
  await page.goto("/app");
  const chat = await openHayate(page, false);
  await chat.getByRole("textbox").fill("一覧");
  await chat.getByRole("textbox").press("Control+Enter");
  await chat.locator(".hayate-result").click();
  const panel = chat.locator(".hayate-workspace[open]");
  const box = page.locator(".hayate-action-dialog[open]");
  await panel.getByText("一時停止", { exact: true }).click();
  await box.getByText("一時停止する").click();
  await panel.getByText("作業を再開").click();
  await box.getByText("再開する").click();
  await panel.getByText("担当を引き継ぐ").click();
  await box.getByRole("combobox").click();
  await box.getByRole("option", { name: "Claude" }).click();
  await box.getByLabel("引き継ぎメモ").fill("残りの画像もお願いします");
  await capture(page, "action-handoff-390");
  await box.getByText("引き継ぎを確定").click();
  await expect(panel).toContainText("担当: Claude");
  expect((await (await page.request.get("/api/tasks/" + id)).json()).agentId).toBe(other.id);
});

for (const [type, choice, expected] of [
  ["review", "承認", { reviewDecision: "approve" }],
  ["permission", "許可", { permissionDecision: "allow" }],
] as const) {
  test("選ぶまで確定できず質問の種類ごとに判断を送る " + type, async ({ page }) => {
    const { api } = await setup(page, "workspace-decision-" + type + "-" + test.info().repeatEachIndex);
    const { id } = await api("", { title: "告知を確認" }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
    await api("/" + id + "/questions", { version: 1, questionType: type, message: "公開してよいですか？" });
    await stubHayate(page, () => call("search_tasks", {}));
    await page.goto("/app");
    const chat = await openHayate(page, false);
    await chat.getByRole("textbox").fill("一覧");
    await chat.getByRole("textbox").press("Control+Enter");
    await chat.locator(".hayate-result").click();
    await chat.getByText(type === "review" ? "承認・修正依頼" : "許可・拒否", { exact: true }).click();
    const box = page.locator(".hayate-action-dialog[open]");
    await expect(box).toContainText("#1 告知を確認");
    const save = box.getByRole("button", { name: "この内容で返信" });
    await save.click();
    await expect(box.locator("input:checked")).toHaveCount(0);
    await box.getByText(choice, { exact: true }).click();
    await save.click();
    await expect(box).toHaveCount(0);
    expect((await api("/" + id)).events.at(-1)).toMatchObject({ kind: "reply", ...expected });
  });
}
