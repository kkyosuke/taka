import { expect, test } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { capture, setup } from "./workflow";
import { setDarkMode } from "./contrast";

test.use({ hasTouch: true });

for (const width of [390, 1280]) {
  test("個人設定のHook一覧・詳細とMCP自動同封で指示を共有し、変更の競合を履歴から確認する " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { agent } = await setup(page, "instructions-" + width);
    if (width === 390) await setDarkMode(page);
    else await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));
    if (width === 390) await page.evaluate(() => {
      const key = "taka.display.v1";
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) || "{}"), textSize: "largest" }));
    });
    const url = new URL("/mcp", page.url());
    const ai = new Client({ name: "test-client", version: "1" });
    await ai.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization: "Bearer " + agent.token } },
    }));
    const call = (name: string, args: Record<string, unknown> = {}) => ai.callTool({ name, arguments: args });
    try {
      expect(ai.getInstructions()).toContain("get_instructions");
      expect((await call("get_instructions")).structuredContent).toMatchObject({
        hook: "on_claim", version: 0, instructions: "", can_update: false,
      });
      const response = await page.request.post("/api/tasks/projects", {
        headers: { origin: url.origin }, data: { name: "読書アプリ", color: "#2555dd" },
      });
      expect(response.ok()).toBe(true);
      const project = await response.json();
      await page.goto("/app?rules#tasks");
      await page.locator("#profile").click();
      await page.locator("#settings-menu").getByRole("link", { name: "AIへの指示" }).click();
      await expect(page).toHaveURL(/#instructions$/);
      const rules = page.locator("#board-instructions");
      const scope = rules.getByRole("combobox", { name: "適用先" });
      await expect(scope).toBeEnabled();
      await expect(scope).toHaveAttribute("aria-haspopup", "listbox");
      await expect(scope).toHaveAccessibleDescription("ボード全体");
      await expect(rules.locator("select")).toBeHidden();

      // 一覧はコンパクトに設定有無のみを表示し、MCPツール名や本文は出さない
      const hookRows = rules.locator("button.rules-hook-row");
      await expect(hookRows).toHaveCount(6);
      for (const id of ["on_pick", "on_claim", "on_resume", "before_review", "on_intake", "on_complete"]) {
        await expect(rules.locator(`button[data-hook="${id}"] .rules-hook-status`)).toHaveText("未設定");
      }

      const { boardId } = await (await page.request.get("/api/tasks/instructions")).json();
      const update = (version: number, instructions: string, project_id?: string, hook?: string) =>
        page.request.patch("/api/tasks/instructions", {
          headers: { origin: url.origin },
          data: { boardId, version, instructions, project_id, hook },
        });
      const first = "進捗報告は日本語で、結論から書く。";
      const next = first + "\n画面を変更したら、スクリーンショットを添える。";
      const pickRule = "返信待ちを優先し、自分宛てのタスクだけ引き受ける。";
      const resumeRule = "修正後は再テストし、承認後に完了を記録する。";
      const reviewRule = "確認依頼では検証結果と確認ポイントを添える。";
      const completeRule = "残課題があればフォローアップ提案を使う。";

      expect((await update(0, first)).ok()).toBe(true);
      expect((await update(1, pickRule, undefined, "on_pick")).ok()).toBe(true);
      await page.reload();
      await expect(rules.locator("[data-board-version]")).toHaveText("v2");
      await expect(rules.locator('button[data-hook="on_pick"] .rules-hook-status')).toHaveText("設定あり");
      await expect(rules.locator('button[data-hook="on_claim"] .rules-hook-status')).toHaveText("設定あり");
      await expect(rules.locator('button[data-hook="on_resume"] .rules-hook-status')).toHaveText("未設定");
      // 一覧表示中はツール名や本文プレビューを出さない
      const listText = await rules.locator('[data-view="list"]').textContent();
      expect(listText).not.toContain("claim_task");
      expect(listText).not.toContain("get_pending_actions");
      expect(listText).not.toContain(first);
      expect(listText).not.toContain(pickRule);

      expect((await call("get_instructions")).structuredContent).toMatchObject({ hook: "on_claim", version: 2, instructions: first });
      expect((await call("update_instructions", { version: 2, instructions: next })).isError).toBe(true);

      await page.goto("/app?rules#mcp/" + agent.id);
      const permission = page.getByRole("switch", { name: /指示の更新を許可/ });
      await expect(permission).not.toBeChecked();
      await permission.check();
      await expect(page.locator("#instructions-permission-status")).toHaveText("許可しました。");
      await permission.scrollIntoViewIfNeeded();
      await capture(page, "instructions-permission-" + width);

      // MCPから各Hookの指示を登録
      expect((await call("update_instructions", { version: 2, instructions: next })).structuredContent)
        .toMatchObject({ version: 3, hook: "on_claim", changed: true });
      expect((await call("update_instructions", { hook: "on_resume", version: 3, instructions: resumeRule })).structuredContent)
        .toMatchObject({ version: 4, hook: "on_resume", changed: true });
      expect((await call("update_instructions", { hook: "before_review", version: 4, instructions: reviewRule })).structuredContent)
        .toMatchObject({ version: 5, hook: "before_review", changed: true });
      expect((await call("update_instructions", { hook: "on_complete", version: 5, instructions: completeRule })).structuredContent)
        .toMatchObject({ version: 6, hook: "on_complete", changed: true });
      expect((await update(2, "古い版からの変更")).status()).toBe(409);

      const normal = (await call("list_projects")).structuredContent;
      expect(normal).toMatchObject({ agent_inbox: { instructions_version: 6 } });
      expect(JSON.stringify(normal)).not.toContain(first);

      // 一覧画面で設定状況を確認・撮影
      await page.goto("/app?rules#instructions");
      await expect(rules.locator("[data-board-version]")).toHaveText("v6");
      await expect(rules.locator(".rules-group-head small").first()).toHaveText("4 / 4 件設定");
      await expect(rules.locator(".rules-group-head small").nth(1)).toHaveText("1 / 2 件設定");
      await capture(page, "instructions-list-" + width);

      // 「タスクを始めるとき」をクリックして詳細画面へ
      await rules.locator('button[data-hook="on_claim"]').click();
      const field = rules.getByRole("textbox");
      await expect(field).toBeEnabled();
      await expect(field).toHaveJSProperty("readOnly", true);
      await expect(field).toHaveValue(next);
      await expect(rules.locator("[data-version]")).toHaveText("v6");
      await expect(rules.locator("[data-hook-tools]")).toHaveCount(0);
      await expect(rules.locator("[data-consult]")).toBeEnabled();
      await capture(page, "instructions-detail-" + width);

      // 変更履歴ダイアログを確認
      await rules.getByRole("button", { name: "変更履歴" }).click();
      await expect(rules.getByRole("dialog", { name: "変更履歴" })).toBeVisible();
      await expect(rules.locator("#rule-history")).toContainText("ボード全体 / タスクを始めるとき");
      await expect(rules.locator("#rule-history")).toContainText("Codex");
      await expect(rules.locator("#rule-history")).toContainText("自分");
      await expect(rules.locator("#rule-history")).toContainText(first);
      await capture(page, "instructions-history-" + width);
      await page.keyboard.press("Escape");

      // 一覧へ戻る
      await rules.getByRole("button", { name: /タイミング一覧/ }).click();
      await expect(rules.locator('[data-view="list"]')).toBeVisible();
      await expect(rules.locator('button[data-hook="on_claim"]')).toBeFocused();

      // 共通コンボボックスでプロジェクト「読書アプリ」に切替
      await expect(scope).toBeEnabled();
      await scope.press("ArrowDown");
      const list = rules.getByRole("listbox");
      await expect(list).toBeVisible();
      await scope.press("Escape");
      await expect(scope).toBeFocused();
      await expect(scope).toHaveAccessibleDescription("ボード全体");
      if (width === 390) await scope.tap();
      else await scope.press("Enter");
      await expect(scope).toHaveAttribute("aria-expanded", "true");
      const option = list.getByRole("option", { name: "読書アプリ" });
      await expect(option).toBeVisible();
      await capture(page, "scope-" + width);
      if (width === 390) await option.tap();
      else {
        await scope.press("End");
        await scope.press("Enter");
      }
      await expect(scope).toHaveAccessibleDescription("読書アプリ");
      await expect(scope).toHaveAttribute("aria-expanded", "false");
      await expect(rules.locator('button[data-hook="on_pick"] .rules-hook-status')).toHaveText("全体のみ");
      await expect(rules.locator('button[data-hook="on_claim"] .rules-hook-status')).toHaveText("全体適用");

      // プロジェクト固有の on_claim を登録して詳細とボード全体継承表示を確認
      const projectRule = "レビュー時には検索結果の並び順も確認する。";
      expect((await update(6, projectRule, project.id, "on_claim")).ok()).toBe(true);
      expect((await call("get_instructions", { project_id: project.id })).structuredContent)
        .toMatchObject({ hook: "on_claim", version: 7, board_instructions: next, instructions: projectRule });

      // プロジェクト画面の最新サマリーと詳細（ボード全体継承含む）を確認
      await page.reload();
      await expect(scope).toBeEnabled();
      await scope.click();
      await rules.getByRole("option", { name: "読書アプリ" }).click();
      await expect(rules.locator('button[data-hook="on_claim"] .rules-hook-status')).toHaveText("設定あり");
      await capture(page, "instructions-project-list-" + width);

      await rules.locator('button[data-hook="on_claim"]').click();
      await expect(field).toHaveValue(projectRule);
      const inherited = rules.locator("[data-inherited]");
      await expect(inherited).toBeVisible();
      await inherited.locator("summary").click();
      await expect(inherited).toContainText(next);

      // ボード全体限定の Hook（on_pick）をプロジェクト選択中に開いたときの案内
      await rules.getByRole("button", { name: /タイミング一覧/ }).click();
      await rules.locator('button[data-hook="on_pick"]').click();
      await expect(rules.locator("[data-board-only]")).toBeVisible();
      await expect(field).toHaveValue(pickRule);
      await rules.getByRole("button", { name: /タイミング一覧/ }).click();

      // MCP 実フローで各タイミングの自動同封（appliedInstructions）を検証
      const reqResp = await page.request.post("/api/tasks/requests", {
        headers: { origin: url.origin },
        data: {
          requestId: crypto.randomUUID(),
          title: "Hook自動送信の確認タスク",
          description: "一連のMCP操作でHook指示が届くこと",
          projectId: project.id,
          assignedAgentId: agent.id,
        },
      });
      expect(reqResp.ok()).toBe(true);
      const created = await reqResp.json();

      const pending = (await call("get_pending_actions")).structuredContent as Record<string, unknown>;
      expect(pending.appliedInstructions).toMatchObject({ hook: "on_pick", board: pickRule });

      const listed = (await call("list_tasks", { assigned_only: true })).structuredContent as Record<string, unknown>;
      expect(listed.appliedInstructions).toMatchObject({ hook: "on_pick", board: pickRule });

      const claimed = (await call("claim_task", { task_id: created.id, assigned_only: true })).structuredContent as Record<string, unknown>;
      expect(claimed.appliedInstructions).toMatchObject({ hook: "on_claim", board: next, project: projectRule });

      const artifact = (await call("submit_artifact", {
        task_id: created.id, version: 1, name: "check.html", html: "<p>確認済み</p>",
      })).structuredContent as Record<string, unknown>;
      expect(artifact.appliedInstructions).toMatchObject({ hook: "before_review", board: reviewRule });

      const asked = (await call("report_progress", {
        task_id: created.id, version: 1, status: "waiting_for_input",
        message: "確認をお願いします。", question_type: "review", review_required: true,
      })).structuredContent as { version: number; latestEventId: string };
      expect((await page.request.post(`/api/tasks/${created.id}/replies`, {
        headers: { origin: url.origin },
        data: { questionId: asked.latestEventId, version: asked.version, message: "承認します。", reviewDecision: "approve" },
      })).ok()).toBe(true);

      // 別セッション想定で get_task を呼ぶと on_resume が自動同封される
      const afterReply = (await call("get_task", { task_id: created.id })).structuredContent as Record<string, unknown>;
      expect(afterReply.appliedInstructions).toMatchObject({ hook: "on_resume", board: resumeRule });

      const resumed = (await call("report_progress", {
        task_id: created.id, version: Number(afterReply.version), status: "in_progress", message: "承認を確認しました。",
      })).structuredContent as Record<string, unknown>;
      expect(resumed.appliedInstructions).toMatchObject({ hook: "on_resume", board: resumeRule });

      const completed = (await call("complete_task", {
        task_id: created.id, version: Number(resumed.version), summary: "完了しました。",
      })).structuredContent as Record<string, unknown>;
      expect(completed.appliedInstructions).toMatchObject({ hook: "on_complete", board: completeRule });

      if (width === 390) {
        await page.setViewportSize({ width: 320, height: 700 });
        await expect(rules.locator("[data-consult-overview]")).toBeVisible();
        await scope.tap();
        await expect(scope).toHaveCSS("font-size", "19.84px");
        await expect(list).toBeVisible();
        expect((await list.boundingBox())!.width).toBeLessThanOrEqual(320);
        await capture(page, "scope-320");
        await scope.press("Escape");
        expect(await rules.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }

      await page.goto("/app?rules#mcp/" + agent.id);
      const batch = {project_id:project.id,version:7,changes:[
        {hook:"on_resume",instructions:"再確認"},{hook:"on_complete",instructions:"結果を共有"},
      ]};
      expect((await call("update_instructions_batch",batch)).structuredContent)
        .toMatchObject({version:8,changed_hooks:["on_resume","on_complete"]});
      expect((await call("list_instruction_history",{project_id:project.id,hook:"on_complete"})).structuredContent)
        .toMatchObject({history:[{version:8,instructions:"結果を共有"}]});
      await permission.uncheck();
      await expect(page.locator("#instructions-permission-status")).toHaveText("許可を取り消しました。");
      expect((await call("update_instructions", { version: 8, instructions: "変更不可" })).isError).toBe(true);
      expect((await call("update_instructions_batch",{...batch,version:8})).isError).toBe(true);
    } finally {
      await ai.close();
    }
  });
}
