import { expect, test } from "@playwright/test";
import { readable, setDarkMode } from "./contrast";
import { confirmAsk, stubHayate } from "./hayate-provider";
import { capture, setup } from "./workflow";

test.use({ hasTouch: true });

for (const [width, dark] of [[390, false], [390, true], [1280, false]] as const) {
  test(`AIへの指示とタスクをインラインコンテキストで送り、履歴と全画面モーダルで確認する ${width}${dark ? " 夜" : ""}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { agent } = await setup(page, `ctx-flow-${width}-${dark ? "night" : "day"}`);
    if (dark) await setDarkMode(page);
    else await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));

    const origin = new URL(page.url()).origin;
    const headers = { origin };
    const project = await (await page.request.post("/api/tasks/projects", {
      headers,
      data: { name: "モバイルアプリ", color: "#2555dd" },
    })).json();
    const { boardId } = await (await page.request.get("/api/tasks/instructions")).json();
    const boardRule = "進捗報告は日本語で、結論から短く書く。\n画面変更時は390pxと1280pxの画像を添える。";
    const reviewRule = "確認依頼の前に lint とテスト件数を記載する。";
    expect((await page.request.patch("/api/tasks/instructions", {
      headers, data: { boardId, version: 0, hook: "on_claim", instructions: boardRule },
    })).ok()).toBe(true);
    expect((await page.request.patch("/api/tasks/instructions", {
      headers, data: { boardId, version: 1, hook: "before_review", instructions: reviewRule },
    })).ok()).toBe(true);

    const createdTask = await (await page.request.post("/api/tasks/requests", {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        title: "認証トークンのリフレッシュ排他制御",
        description: "同時リクエスト時に意図せずログアウトしないよう排他制御を入れる。",
        projectId: project.id,
        assignedAgentId: agent.id,
        priority: "high",
        dueOn: "2026-12-28",
      },
    })).json();

    const queries: unknown[] = [];
    const sent = await stubHayate(
      page,
      (question) => ({
        text: question.includes("排他制御") || question.includes("タスク")
          ? "添付されたタスクとルールを確認しました。UI変更を伴わない修正はスクショ不要と追記できます。"
          : "「タスクを始めるとき（v2）」を確認しました。どの条件を見直しましょうか？",
      }),
      (query) => queries.push(query),
    );

    await page.goto("/app?chat-contexts#instructions");
    const rules = page.locator("#board-instructions");
    await expect(rules.locator('button[data-hook="on_claim"] .rules-hook-status')).toHaveText("設定あり");
    await rules.locator('button[data-hook="on_claim"]').click();
    const consult = rules.locator("[data-consult]");
    await expect(consult).toBeEnabled();

    // 1. 「ハヤテに相談」押下時のフライトアニメーションを確認（動きあり）
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await consult.click();
    const dialog = page.locator(".hayate-ask[open]");
    await expect(dialog).toBeVisible();
    const flightSeen = await dialog.evaluate((el) =>
      el.getAnimations({ subtree: true }).some((a) => a.id === "hayate-context-flight"),
    );
    expect(flightSeen).toBe(true);
    // フライト完了後にゴーストが消え、コンテキストブロックが入力欄内に着地している
    await expect(dialog.locator(".hayate-ctx-ghost")).toHaveCount(0);
    const draftChip = dialog.locator(".hayate-context-inline .hayate-ctx-chip[data-kind=instruction]");
    await expect(draftChip).toBeVisible();
    await expect(draftChip).toContainText("タスクを始めるとき");
    await expect(draftChip).toContainText("v2");
    await readable(draftChip.locator(".hayate-ctx-label"));
    const field = dialog.locator(".ask-message textarea");
    await expect(field).toHaveValue("");
    await expect(field).not.toBeFocused();
    await capture(page, `ctx-composer-${width}-${dark ? "night" : "day"}`);

    // 2. 入力中のコンテキストブロックをクリックして全画面モーダルで閲覧
    await draftChip.locator(".hayate-ctx-open").click();
    const modal = dialog.locator("dialog.hayate-context-modal[open]");
    await expect(modal).toBeVisible();
    await expect.poll(async () => Math.round((await modal.boundingBox())!.width)).toBe(width);
    expect((await modal.boundingBox())!.height).toBeGreaterThanOrEqual(800);
    await expect(modal).toContainText("タスクを始めるとき");
    await expect(modal).toContainText(boardRule);
    await expect(modal).toContainText("claim_task");
    await readable(modal.locator(".hayate-ctx-pre").first());
    await capture(page, `ctx-modal-instruction-${width}-${dark ? "night" : "day"}`);
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await expect(dialog).toBeVisible();

    // 3. 1ターン目送信（AIへの指示コンテキスト + 質問文）
    await field.fill("画面変更がないときの条件を短くしたい");
    await field.press("Control+Enter");
    await confirmAsk(dialog);
    await expect(dialog.locator(".hayate-answer")).toContainText("タスクを始めるとき（v2）");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      question: "画面変更がないときの条件を短くしたい",
      contexts: [{ kind: "instruction", hook: "on_claim" }],
    });
    // サーバー側で指示本文が Gemini へ渡され、内部 ID は渡されない
    expect(JSON.stringify(queries[0])).toContain("進捗報告は日本語で、結論から短く書く。");

    // 送信済みバブルにインラインコンテキストブロックが表示されている
    const currentChip = dialog.locator("section > .hayate-chat-prompt button.hayate-ctx-history");
    await expect(currentChip).toHaveCount(1);
    await expect(currentChip).toContainText("タスクを始めるとき");

    // 4. 2ターン目でチャット内からタスクと別の指示をコンテキスト追加して送信
    const addContextBtn = dialog.locator(".hayate-context-button");
    await addContextBtn.click();
    const picker = dialog.locator(".hayate-context-picker");
    await expect(picker).toBeVisible();
    if (width === 390 && !dark) {
      await capture(page, "ctx-picker-390-day");
    }
    await picker.getByRole("option", { name: /認証トークンのリフレッシュ排他制御/ }).click();
    await expect(picker).toBeHidden();
    await expect(dialog.locator(".hayate-context-inline .hayate-ctx-chip[data-kind=task]")).toContainText("#1");

    // 「@」入力でピッカーを開き、AIへの指示タブからもう1件追加
    await field.focus();
    await field.type("@");
    await expect(picker).toBeVisible();
    await picker.getByRole("tab", { name: "AIへの指示" }).click();
    await picker.getByRole("option", { name: /確認依頼・報告するとき/ }).click();
    await expect(picker).toBeHidden();
    await expect(dialog.locator(".hayate-context-inline .hayate-ctx-chip")).toHaveCount(2);
    await expect(field).toHaveValue("");

    await field.fill("このタスクのようなロジック修正ではスクショ不要にしたい");
    await field.press("Control+Enter");
    await confirmAsk(dialog);
    await expect(dialog.locator(".hayate-answer")).toContainText("UI変更を伴わない修正");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      contexts: [
        { kind: "task", taskId: createdTask.id },
        { kind: "instruction", hook: "before_review" },
      ],
    });
    expect(JSON.stringify(queries[1])).toContain("認証トークンのリフレッシュ排他制御");
    expect(JSON.stringify(queries[1])).toContain(reviewRule);
    expect(JSON.stringify(queries[1])).not.toContain(createdTask.id);
    await capture(page, `ctx-history-${width}-${dark ? "night" : "day"}`);

    // 5. 過去ターン（.hayate-chat-history）のコンテキストチップをクリックして全画面モーダルで確認
    const pastChip = dialog.locator(".hayate-chat-history button.hayate-ctx-history");
    await expect(pastChip).toHaveCount(1);
    await expect(pastChip).toContainText("タスクを始めるとき");
    await pastChip.click();
    await expect(modal).toBeVisible();
    await expect(modal).toContainText(boardRule);
    await modal.getByRole("button", { name: "チャットに戻る" }).click();
    await expect(modal).toHaveCount(0);

    // 6. 最新ターンのタスクチップをクリックして全画面モーダルでタスク詳細を確認
    const taskHistoryChip = dialog.locator("section > .hayate-chat-prompt button.hayate-ctx-history[data-kind=task]");
    await expect(taskHistoryChip).toBeVisible();
    await taskHistoryChip.click();
    await expect(modal).toBeVisible();
    await expect.poll(async () => Math.round((await modal.boundingBox())!.width)).toBe(width);
    await expect(modal).toContainText("認証トークンのリフレッシュ排他制御");
    await expect(modal).toContainText("同時リクエスト時に意図せずログアウトしないよう排他制御を入れる。");
    await capture(page, `ctx-modal-task-${width}-${dark ? "night" : "day"}`);
    await modal.getByRole("button", { name: "閉じる" }).click();
    await expect(modal).toHaveCount(0);

    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
}

test("タスク詳細からハヤテに相談でき、削除・コンテキスト単体送信・失敗再試行・動き軽減を守る", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { agent } = await setup(page, "ctx-task-detail-320");
  const origin = new URL(page.url()).origin;
  const created = await (await page.request.post("/api/tasks/requests", {
    headers: { origin },
    data: {
      requestId: crypto.randomUUID(),
      title: "通知ダイアログの説明文を整える",
      description: "初回起動時に3行以内で要点が伝わる文言にする。",
      assignedAgentId: agent.id,
    },
  })).json();

  const sent = await stubHayate(page, () => ({ text: "このタスクの文言案を整理しました。" }));
  let failOnce = true;
  await page.route("**/api/tasks/ask", async (route) => {
    if (failOnce) {
      failOnce = false;
      return route.fulfill({ status: 503, json: { error: "一時障害" } });
    }
    return route.fallback();
  });

  await page.goto(`/app?ctx-detail#tasks/${created.id}`);
  const detail = page.locator("#w02");
  const taskConsult = detail.locator("[data-task-consult]");
  await expect(taskConsult).toBeVisible();
  const returnBox = (await detail.locator(".w-return").boundingBox())!;
  const consultBox = (await taskConsult.boundingBox())!;
  const contextBox = (await detail.locator(".w-context").boundingBox())!;
  expect(consultBox.height).toBeGreaterThanOrEqual(44);
  expect(consultBox.width).toBeGreaterThanOrEqual(44);
  // 320px 幅でもタスク詳細ヘッダーが2行に折り返さず、下部の返信候補を押し下げない
  expect(Math.abs(consultBox.y - returnBox.y)).toBeLessThanOrEqual(2);
  expect(contextBox.height).toBeLessThanOrEqual(48);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await capture(page, "ctx-task-detail-320");

  await taskConsult.click();
  const dialog = page.locator(".hayate-ask[open]");
  await expect(dialog).toBeVisible();
  // reducedMotion 時はフライトアニメーションを実行しない
  const flightCount = await dialog.evaluate((el) =>
    el.getAnimations({ subtree: true }).filter((a) => a.id === "hayate-context-flight").length,
  );
  expect(flightCount).toBe(0);
  const taskChip = dialog.locator(".hayate-context-inline .hayate-ctx-chip[data-kind=task]");
  await expect(taskChip).toContainText("#1");
  await expect(taskChip).toContainText("通知ダイアログの説明文を整える");

  // 本文なし（コンテキスト単体）でも送信ボタンが有効になり、503 失敗時にチップが復元されて再送できる
  const submit = dialog.locator("form button[type=submit]");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(dialog.locator(".hayate-answer")).toContainText("回答を取得できませんでした");
  await expect(taskChip).toBeVisible();
  await submit.click();
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toContainText("文言案を整理しました");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ question: "", contexts: [{ kind: "task", taskId: created.id }] });

  // コンテキスト追加後に Backspace / × ボタンで外せる
  await dialog.locator(".hayate-context-button").click();
  await dialog.locator(".hayate-context-picker").getByRole("option", { name: /通知ダイアログの説明文を整える/ }).click();
  await expect(taskChip).toBeVisible();
  const field = dialog.locator(".ask-message textarea");
  await field.focus();
  await field.press("Backspace");
  await expect(taskChip).toHaveCount(0);

  await dialog.locator(".hayate-context-button").click();
  await dialog.locator(".hayate-context-picker").getByRole("option", { name: /通知ダイアログの説明文を整える/ }).click();
  await expect(taskChip).toBeVisible();
  await taskChip.locator(".hayate-ctx-remove").click();
  await expect(taskChip).toHaveCount(0);

  // 空欄・コンテキストなしなら確認ダイアログを出さず閉じる
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
