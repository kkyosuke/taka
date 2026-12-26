import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { localDatabase } from "../src/server/db/local.ts";
import { decideInstructionProposal } from "../src/server/tasks/instruction-learning.ts";
import { taskErrorStatus } from "../src/server/tasks/validation.ts";
import { agentClient, login, registerAgent } from "./task-client";
import { capture } from "./workflow";
import { setDarkMode } from "./contrast";

test.use({ hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.238" } });

for (const width of [390, 1280]) {
  test("Premium の修正依頼自動学習設定と、お知らせ限定の方針承認（AI同期反映）・却下・取消フローを検証する " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await login(page, `learning-${width}@example.test`);
    const origin = new URL(page.url()).origin;
    const headers = { origin };
    if (width === 390) {
      await setDarkMode(page);
      await page.evaluate(() => {
        const key = "taka.display.v1";
        localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) || "{}"), textSize: "largest" }));
      });
    } else {
      await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));
    }

    const agent = await registerAgent(page, "開発AI");
    const aiApi = agentClient(page, agent.token);
    const projRes = await page.request.post("/api/tasks/projects", {
      headers,
      data: { name: "決済アプリ", color: "#205bda" },
    });
    expect(projRes.ok()).toBe(true);
    const project = await projRes.json();

    // 初期のルールを1つ登録
    const { boardId } = await (await page.request.get("/api/tasks/instructions")).json();
    expect((await page.request.patch("/api/tasks/instructions", {
      headers,
      data: { boardId, version: 0, hook: "before_review", instructions: "結論を先に書く。" },
    })).ok()).toBe(true);

    // セキュリティ検証：Free での auto/confirm 拒否、AI キー拒否、別オリジン拒否、不正値拒否
    expect((await page.request.patch("/api/tasks/instructions/learning", {
      headers,
      data: { boardId, mode: "confirm" },
    })).status()).toBe(403);
    expect((await page.request.patch("/api/tasks/instructions/learning", {
      headers: { origin: "https://evil.example.test" },
      data: { boardId, mode: "off" },
    })).status()).toBe(403);
    expect((await page.request.get("/api/tasks/instructions/learning", {
      headers: { authorization: "Bearer " + agent.token },
    })).status()).toBe(403);
    expect((await page.request.patch("/api/tasks/instructions/learning", {
      headers,
      data: { boardId, mode: "invalid" },
    })).status()).toBe(400);

    // 1) Free プランで「個人設定 → AIへの指示」を開き、Premium 限定案内を確認
    await page.goto("/app?learning-free#instructions");
    const rules = page.locator("#board-instructions");
    const panel = rules.locator("[data-learning-panel]");
    await expect(panel).toBeVisible();
    await expect(panel.locator('input[value="off"]')).toBeChecked();
    await expect(panel.locator('input[value="confirm"]')).toBeDisabled();
    await expect(panel.locator('input[value="auto"]')).toBeDisabled();
    await expect(panel.locator("[data-learning-upsell]")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await capture(page, "instruction-learning-free-" + width);

    // 2) プラン画面で Premium の特典表記を確認して Premium へ変更
    await panel.locator("[data-learning-upsell] a").click();
    await expect(page).toHaveURL(/#plan$/);
    await page.getByRole("button", { name: "プランを選択" }).click();
    const planDialog = page.locator("dialog.plan-dialog[open]");
    await expect(planDialog).toContainText("修正依頼からのAIへの指示 自動学習");
    await planDialog.locator('input[value="premium"]').check();
    await planDialog.getByRole("button", { name: "プランを変更" }).click();
    await expect(planDialog).toHaveCount(0);

    // 3) AIへの指示画面に戻って 都度確認 → 自動反映 を切り替え・永続化確認
    await page.goto("/app?learning-premium#instructions");
    await expect(panel.locator("[data-learning-upsell]")).toBeHidden();
    await expect(panel.locator('input[value="confirm"]')).toBeEnabled();
    await panel.locator("label").filter({ hasText: "都度確認" }).click();
    await expect(panel.locator("[data-learning-status]")).toContainText("「都度確認」に保存しました");
    await panel.locator("label").filter({ hasText: "自動反映" }).click();
    await expect(panel.locator("[data-learning-status]")).toContainText("「自動反映」に保存しました");
    await page.reload();
    await expect(panel.locator('input[value="auto"]')).toBeChecked();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await capture(page, "instruction-learning-premium-" + width);

    // 4) 完了タスクを作成し、テスト用 DB に「都度確認（方針）2 件」と「自動反映 1 件」を登録
    const taskRes = await aiApi("", { title: "確認画面のレイアウト改善", projectId: project.id }, 201);
    await aiApi("/" + taskRes.id + "/claim", { assignedOnly: false });
    await aiApi("/" + taskRes.id + "/complete", { version: 1, message: "完了しました。" });

    const boardProposalId = randomUUID();
    const projectProposalId = randomUUID();
    const autoProposalId = randomUUID();
    const now = Date.now();
    const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
    try {
      sqlite.prepare(`
        INSERT INTO instruction_revision (board_id, version, project_id, agent_id, instructions, created_at, hook, source)
        VALUES (?, 2, ?, NULL, '修正依頼の再開時は差分とテストを必ず確認する。', ?, 'on_resume', 'learning_auto')
      `).run(boardId, project.id, now - 2000);
      sqlite.prepare(`
        INSERT INTO instruction_learning_proposal
          (id, board_id, task_id, project_id, hook, reason, policy, previous_instructions, applied_instructions, base_version, applied_version, status, created_at)
        VALUES (?, ?, ?, NULL, 'before_review', '確認依頼に検証結果の記載漏れが指摘された。', '確認依頼を出すときは実行したテスト件数と検証結果を必ず添えるルールを追加する。', NULL, NULL, 1, NULL, 'pending', ?)
      `).run(boardProposalId, boardId, taskRes.id, now);
      sqlite.prepare(`
        INSERT INTO instruction_learning_proposal
          (id, board_id, task_id, project_id, hook, reason, policy, previous_instructions, applied_instructions, base_version, applied_version, status, created_at)
        VALUES (?, ?, ?, ?, 'on_claim', '決済金額は税込表記にする指摘があった。', '金額表示は必ず税込表記を添える前提をプロジェクト指示へ追記する。', NULL, NULL, 1, NULL, 'pending', ?)
      `).run(projectProposalId, boardId, taskRes.id, project.id, now - 1000);
      sqlite.prepare(`
        INSERT INTO instruction_learning_proposal
          (id, board_id, task_id, project_id, hook, reason, policy, previous_instructions, applied_instructions, base_version, applied_version, status, created_at)
        VALUES (?, ?, ?, ?, 'on_resume', '再開時の差分確認を徹底するよう指摘された。', '修正依頼で再開するときは差分とテストを必ず確認する項目を追加する。', '', '修正依頼の再開時は差分とテストを必ず確認する。', 1, 2, 'auto_applied', ?)
      `).run(autoProposalId, boardId, taskRes.id, project.id, now - 2000);
    } finally {
      sqlite.close();
    }

    // 承認時の AI 同期反映テスト用トランスポート（hayate-provider.ts と同じ実 DB・実サーバー実行方式）
    let simulateApproveFailOnce = true;
    let releaseSlowApprove: () => void = () => {};
    let slowApproveStarted: () => void = () => {};
    const slowApproveReady = new Promise<void>((resolve) => { slowApproveStarted = resolve; });
    let holdFirstApprove = true;
    const expectedAppliedRule = "結論を先に書く。\n確認依頼には検証結果とテスト件数を必ず添える。";
    await page.route("**/api/tasks/instructions/learning/proposals/*/decision", async (route) => {
      const input = route.request().postDataJSON();
      if (input?.decision !== "approve") {
        await route.continue();
        return;
      }
      if (holdFirstApprove) {
        holdFirstApprove = false;
        slowApproveStarted();
        await new Promise<void>((resolve) => { releaseSlowApprove = resolve; });
      }
      const match = route.request().url().match(/proposals\/([^/]+)\/decision/);
      const proposalId = decodeURIComponent(match?.[1] || "");
      const dbConn = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
      try {
        const ownerRow = dbConn.prepare("SELECT owner_id FROM board WHERE id = ?").get(boardId) as { owner_id: string };
        const shouldFail = simulateApproveFailOnce;
        simulateApproveFailOnce = false;
        const result = await decideInstructionProposal(
          localDatabase(dbConn),
          { boardId, userId: ownerRow.owner_id },
          proposalId,
          input,
          {
            TAKA_STAGE: "dev",
            INTAKE_GATEWAY: "taka-intake-dev",
            GEMINI_API_KEY: "test-key",
            AI_LIMIT: { limit: async () => ({ success: true }) },
            AI: {
              gateway: () => ({
                run: async (request) => {
                  if (shouldFail) return Response.json({ error: "temporary" }, { status: 500 });
                  const query = request.query as { contents?: { parts?: { text?: string }[] }[] } | undefined;
                  const payload = JSON.parse(query?.contents?.[0]?.parts?.[0]?.text || "{}") as {
                    currentInstructions: string;
                    policy: string;
                  };
                  expect(payload.currentInstructions).toBe("結論を先に書く。");
                  expect(payload.policy).toContain("テスト件数");
                  return Response.json({
                    candidates: [
                      {
                        finishReason: "STOP",
                        content: {
                          parts: [{ text: JSON.stringify({ instructions: expectedAppliedRule }) }],
                        },
                      },
                    ],
                  });
                },
              }),
            },
          },
        );
        await route.fulfill({ status: 200, json: result });
      } catch (error) {
        const status = taskErrorStatus(error) ?? 500;
        const message = error instanceof Error ? error.message : "反映できませんでした。";
        await route.fulfill({ status, json: { error: message } });
      } finally {
        dbConn.close();
      }
    });

    // 元タスク詳細には修正方針カードを出さない（「お知らせにだけ出す」）
    await page.goto("/app?learning-detail#tasks/" + taskRes.id);
    await expect(page.locator("#w02")).toBeVisible();
    await expect(page.locator("#w02")).not.toContainText("AIへの指示の修正方針");

    // お知らせを開く（スマホは専用タブ、PC は Todo のお知らせ枠）
    const noticesRegion = page.locator("#todo-notices");
    if (width <= 800) {
      await page.goto("/app?learning-notices#todo");
      await expect(page.locator("#mobile-notice-count")).toHaveText("3");
      await page.locator("#mobile-notices-link").click();
      await expect(noticesRegion).toBeVisible();
    } else {
      await page.goto("/app?learning-notices#todo");
      await expect(noticesRegion.locator("summary")).toContainText("3");
      await noticesRegion.locator("summary").click();
    }

    const boardNoticeRow = noticesRegion.locator(`li[data-notice-key="instruction_proposal:${taskRes.id}:${boardProposalId}"]`);
    const projectNoticeRow = noticesRegion.locator(`li[data-notice-key="instruction_proposal:${taskRes.id}:${projectProposalId}"]`);
    const autoNoticeRow = noticesRegion.locator(`li[data-notice-key="instruction_auto_applied:${taskRes.id}:${autoProposalId}"]`);
    await expect(boardNoticeRow).toBeVisible();
    await expect(projectNoticeRow).toBeVisible();
    await expect(autoNoticeRow).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await capture(page, "instruction-learning-notices-" + width);

    // 5) ボード全体の修正方針ダイアログ（タスク画面と統一された .review-decision 2択UIと送信ボタン）を確認
    await boardNoticeRow.locator("button[data-instruction-review]").click();
    const dialog = page.locator("#instruction-learning-dialog[open]");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("AIへの指示の修正方針");
    await expect(dialog).toContainText("ボード全体");
    await expect(dialog).toContainText("確認依頼・報告するとき");
    await expect(dialog).toContainText("確認依頼に検証結果の記載漏れが指摘された。");
    await expect(dialog).not.toContainText("現在のルール");
    const textarea = dialog.locator("textarea#learning-policy-text");
    await expect(textarea).toHaveValue("確認依頼を出すときは実行したテスト件数と検証結果を必ず添えるルールを追加する。");

    const decisionGroup = dialog.getByRole("group", { name: "方針の確認", exact: true });
    const rejectRadio = decisionGroup.getByRole("radio", { name: "却下" });
    const approveRadio = decisionGroup.getByRole("radio", { name: "承認" });
    const submitBtn = dialog.locator('button[type="submit"]');
    await expect(rejectRadio).not.toBeChecked();
    await expect(approveRadio).not.toBeChecked();
    await expect(submitBtn).toBeDisabled();
    await expect(submitBtn).toHaveAccessibleName("送信");
    for (const label of await decisionGroup.locator("label").all()) {
      const box = (await label.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
    }

    // 承認を選ぶとボタンが「承認する」になり有効化（タスク画面と同一挙動）
    await decisionGroup.locator("label").filter({ hasText: "承認" }).click();
    await expect(approveRadio).toBeChecked();
    await expect(submitBtn).toBeEnabled();
    await expect(submitBtn).toHaveAccessibleName("承認する");
    const approveBox = await submitBtn.boundingBox();
    const dialogBox = await dialog.boundingBox();
    expect(approveBox && dialogBox && approveBox.y + approveBox.height <= dialogBox.y + dialogBox.height + 1).toBe(true);
    await capture(page, "instruction-learning-confirm-dialog-" + width);

    // Esc で閉じてから再オープンし、方針を編集 → 処理中スピナー（サイズ不変＋Esc抑止）→ 初回エラー時に下書き＆選択保持 → 再押下でAI反映成功
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await boardNoticeRow.locator("button[data-instruction-review]").click();
    await expect(dialog).toBeVisible();
    const editedPolicy = "確認依頼には検証結果とテスト件数を必ず添えるルールを追記する。";
    await textarea.fill(editedPolicy);
    await decisionGroup.locator("label").filter({ hasText: "承認" }).click();
    const beforeBusyBox = (await submitBtn.boundingBox())!;
    const beforeDialogBox = (await dialog.boundingBox())!;

    await submitBtn.click();
    await slowApproveReady;
    await expect(submitBtn).toHaveAttribute("data-busy", "true");
    await expect(submitBtn).toHaveAttribute("aria-busy", "true");
    await expect(submitBtn).toBeDisabled();
    await expect(approveRadio).toBeDisabled();
    await expect(rejectRadio).toBeDisabled();
    await expect(textarea).toBeDisabled();
    await expect(dialog.locator("[data-learning-progress]")).toContainText("AIが方針に合わせてルールを更新しています…");

    // 処理中もボタン・ダイアログの寸法が変わらない（CLSゼロ）かつ Esc で閉じない
    const duringBusyBox = (await submitBtn.boundingBox())!;
    const duringDialogBox = (await dialog.boundingBox())!;
    expect(Math.abs(duringBusyBox.width - beforeBusyBox.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(duringBusyBox.height - beforeBusyBox.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(duringDialogBox.height - beforeDialogBox.height)).toBeLessThanOrEqual(1);
    await capture(page, "instruction-learning-busy-dialog-" + width);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();

    releaseSlowApprove();
    await expect(dialog.locator("[data-learning-error]")).toBeVisible();
    await expect(submitBtn).toHaveAttribute("data-busy", "false");
    await expect(submitBtn).toBeEnabled();
    await expect(submitBtn).toHaveAccessibleName("承認する");
    await expect(approveRadio).toBeChecked();
    await expect(textarea).toHaveValue(editedPolicy);

    await submitBtn.click();
    await expect(dialog).toHaveCount(0);
    await expect(boardNoticeRow).toHaveCount(0);

    // 6) プロジェクト別の修正方針を却下（他案に影響しない）
    await projectNoticeRow.locator("button[data-instruction-review]").click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("決済アプリ");
    await expect(dialog).toContainText("タスクを始めるとき");
    await expect(submitBtn).toBeDisabled();
    await decisionGroup.locator("label").filter({ hasText: "却下" }).click();
    await expect(rejectRadio).toBeChecked();
    await expect(submitBtn).toBeEnabled();
    await expect(submitBtn).toHaveAccessibleName("却下する");
    await submitBtn.click();
    await expect(dialog).toHaveCount(0);
    await expect(projectNoticeRow).toHaveCount(0);

    // 7) 自動反映通知の内容（方針＋更新前後）を確認して取り消す
    await autoNoticeRow.locator("button[data-instruction-review]").click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("AIへの指示の自動更新");
    await expect(dialog).toContainText("適用した修正方針");
    await expect(dialog).toContainText("修正依頼の再開時は差分とテストを必ず確認する。");
    const ackBox = await dialog.getByRole("button", { name: "確認済みにする" }).boundingBox();
    const autoDialogBox = await dialog.boundingBox();
    expect(ackBox && autoDialogBox && ackBox.y + ackBox.height <= autoDialogBox.y + autoDialogBox.height + 1).toBe(true);
    await capture(page, "instruction-learning-auto-dialog-" + width);
    await dialog.getByRole("button", { name: "この反映を取り消す" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(autoNoticeRow).toHaveCount(0);

    // 8) AIへの指示画面でAI反映結果と履歴（source ラベル）を確認
    await page.goto("/app?learning-verify#instructions");
    await rules.locator('button[data-hook="before_review"]').click();
    await expect(rules.getByRole("textbox")).toHaveValue(expectedAppliedRule);
    await rules.locator("[data-history]").click();
    const historyDialog = rules.locator("#rule-history[open]");
    await expect(historyDialog).toContainText("自分（ルール案から反映）");
    await page.keyboard.press("Escape");

    // プロジェクト側の on_resume は取消で空に戻り、履歴に「自動反映」と「自動反映を取消」が残る
    await rules.locator("[data-back]").click();
    const scope = rules.getByRole("combobox", { name: "適用先" });
    await scope.click();
    await rules.getByRole("option", { name: "決済アプリ" }).click();
    await rules.locator('button[data-hook="on_resume"]').click();
    await expect(rules.getByRole("textbox")).toHaveValue("");
    await rules.locator("[data-history]").click();
    await expect(historyDialog).toContainText("自分（自動反映を取消）");
    await expect(historyDialog).toContainText("相棒AI（自動反映）");
  });
}

test("Freeプラン時の未処理方針モーダルでは承認ラジオのみ無効化され、320px狭幅でも却下でき、タスク詳細の送信ローディングと統一される", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "learning-blocked-320@example.test");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));

  const agent = await registerAgent(page, "確認AI");
  const aiApi = agentClient(page, agent.token);
  const { boardId } = await (await page.request.get("/api/tasks/instructions")).json();

  const taskRes = await aiApi("", { title: "狭幅での方針却下確認" }, 201);
  await aiApi("/" + taskRes.id + "/claim", { assignedOnly: false });
  await aiApi("/" + taskRes.id + "/questions", { version: 1, questionType: "review", message: "確認をお願いします。" });

  const proposalId = randomUUID();
  const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    sqlite.prepare(`
      INSERT INTO instruction_learning_proposal
        (id, board_id, task_id, project_id, hook, reason, policy, previous_instructions, applied_instructions, base_version, applied_version, status, created_at)
      VALUES (?, ?, ?, NULL, 'before_review', 'プラン変更前の未処理方針。', '変更前の方針を保持する。', NULL, NULL, 0, NULL, 'pending', ?)
    `).run(proposalId, boardId, taskRes.id, Date.now());
  } finally {
    sqlite.close();
  }

  // 1) タスク側の承認送信でも .taka-busy-btn スピナーと幅不変を確認
  await page.goto("/app?blocked-todo#todo");
  const todoSubmit = page.locator('#cards .reply button[type="submit"]');
  await page.locator("#cards .review-decision__choices label").filter({ hasText: "承認" }).click();
  await expect(todoSubmit).toBeEnabled();
  const todoBeforeBox = (await todoSubmit.boundingBox())!;
  let releaseTodoReply: () => void = () => {};
  let todoReplyHit: () => void = () => {};
  const todoReplyWait = new Promise<void>((resolve) => { todoReplyHit = resolve; });
  await page.route("**/api/tasks/" + taskRes.id + "/replies", async (route) => {
    todoReplyHit();
    await new Promise<void>((resolve) => { releaseTodoReply = resolve; });
    await route.continue();
  }, { times: 1 });
  await todoSubmit.click();
  await todoReplyWait;
  await expect(todoSubmit).toHaveAttribute("data-busy", "true");
  const todoDuringBox = (await todoSubmit.boundingBox())!;
  expect(Math.abs(todoDuringBox.width - todoBeforeBox.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(todoDuringBox.height - todoBeforeBox.height)).toBeLessThanOrEqual(1);
  releaseTodoReply();
  await expect(page.locator("#cards form.reply")).toHaveCount(0);

  // 2) お知らせから320pxライトで開いた修正方針モーダル（Freeプラン）
  await page.locator("#mobile-notices-link").click();
  const row = page.locator(`#todo-notices li[data-notice-key="instruction_proposal:${taskRes.id}:${proposalId}"]`);
  await expect(row).toBeVisible();
  await row.locator("button[data-instruction-review]").click();
  const dialog = page.locator("#instruction-learning-dialog[open]");
  await expect(dialog).toBeVisible();
  const group = dialog.getByRole("group", { name: "方針の確認", exact: true });
  await expect(group.getByRole("radio", { name: "承認" })).toBeDisabled();
  await expect(group.getByRole("radio", { name: "却下" })).toBeEnabled();
  await expect(dialog.locator('button[type="submit"]')).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await group.locator("label").filter({ hasText: "却下" }).click();
  await expect(dialog.locator('button[type="submit"]')).toBeEnabled();
  await expect(dialog.locator('button[type="submit"]')).toHaveAccessibleName("却下する");
  await capture(page, "instruction-learning-blocked-light-320");
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0);
});
