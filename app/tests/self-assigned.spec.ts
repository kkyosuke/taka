import { expect, test } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { readable, setDarkMode } from "./contrast";
import { agentClient, loginByAPI, registerAgent } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.186" } });

test("AI エージェント0件でも自分担当の定期タスクを作成し、予定時刻の Todo と詳細から完了できる", async ({ page }) => {
  await loginByAPI(page.request, "owner-solo@example.test");
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.goto("/app#schedules");

  // 0-AI-agent user opens schedule editor and sees "自分" selected by default with steps hidden.
  await page.locator("#new-plan").click();
  const dialog = page.getByRole("dialog", { name: "定期予定を追加" });
  await expect(dialog).toBeVisible();
  const assignee = dialog.getByRole("combobox", { name: "担当" });
  await expect(assignee).toHaveAttribute("data-value", "__owner__");
  await expect(dialog.locator(".plan-owner-hint")).toBeVisible();
  await expect(dialog.locator(".plan-steps")).toBeHidden();

  await dialog.getByLabel("タイトル").fill("毎朝のメール確認");
  await chooseOption(dialog.locator("[name=frequency]"), "daily");
  await dialog.locator("[name=clock]").fill("09:00");
  await dialog.locator("[name=goal]").fill("見落とし防止");
  await dialog.locator("[name=work]").fill("重要な連絡を確認して整理する");
  await dialog.locator("[name=done]").fill("対応が必要な項目を把握した");
  await expect(dialog.locator(".plan-next")).toContainText(/次回 \d+月/);
  await capture(page, "self-schedule-editor-pc");

  const created = page.waitForResponse(
    (res) => res.url().endsWith("/api/tasks/schedules") && res.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "保存する" }).click();
  expect((await created).status()).toBe(200);
  await expect(dialog).toBeHidden();

  // Schedule detail displays "新規実行の担当 · 自分" (non-link) and no AI agent links.
  await page.locator(".plan.plan-summary").first().click();
  const ownerBadge = page.locator(".plan-agent-owner");
  await expect(ownerBadge).toContainText("新規実行の担当 · 自分");
  await expect(ownerBadge).toContainText("予定時刻に Todo へ表示");
  await capture(page, "self-schedule-detail-pc");

  // Create a one-off self-assigned task via the request form (visible immediately in Todo).
  await page.goto("/app#tasks");
  await page.getByRole("button", { name: "依頼する", exact: true }).click();
  const reqDialog = page.getByRole("dialog", { name: "AI にタスクを依頼" });
  await reqDialog.getByLabel("タイトル").fill("請求書の振込確認");
  await reqDialog.getByLabel(/作業内容/).fill("今月分の請求書を銀行口座で確認し、完了メモに日付を残す。");
  await chooseOption(reqDialog.getByRole("combobox", { name: "担当" }), "__owner__");
  await reqDialog.getByRole("button", { name: "依頼を登録" }).click();
  await expect(page).toHaveURL(/#tasks\//);
  const detail = page.locator("#w02");
  await expect(detail.getByRole("button", { name: /担当予定: 自分/ })).toBeVisible();
  await expect(detail.getByRole("button", { name: "完了にする" })).toBeVisible();

  // Go to PC Todo: self-assigned task appears with distinct owner styling & completion form.
  await page.goto("/app#todo");
  const card = page.locator("#cards .card-owner-todo");
  await expect(card).toBeVisible();
  await expect(card).toContainText("請求書の振込確認");
  await expect(card).toContainText("自分");
  await readable(card.locator(".owner-complete-submit"));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await capture(page, "self-todo-pc");

  // Inspect mobile 390px light & dark mode + 320px width for overflow and readability.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));
  await page.reload();
  const mobileCard = page.locator("#cards .deck .card-owner-todo");
  await expect(mobileCard).toBeVisible();
  await expect(page.locator("#mobile-sky")).not.toHaveAttribute("data-light", "night");
  await expect(mobileCard.locator(".owner-todo-label")).toContainText("自分のタスク");
  await readable(mobileCard.locator(".owner-todo-label"));
  await readable(mobileCard.locator(".owner-complete-submit"));
  await expect(mobileCard.locator(".owner-complete-submit")).toHaveCSS(
    "background-color",
    "rgb(11, 122, 97)",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await capture(page, "self-todo-mobile-light");

  await setDarkMode(page);
  await page.reload();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await readable(mobileCard.locator(".owner-todo-label"));
  await readable(mobileCard.locator(".owner-complete-submit"));
  await expect(mobileCard.locator(".owner-complete-submit")).toHaveCSS(
    "background-color",
    "rgb(11, 122, 97)",
  );
  await capture(page, "self-todo-mobile-night");
  await page.evaluate(() => localStorage.removeItem("taka.display.v1"));
  await page.reload();

  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // Complete from Todo with a memo and verify it moves to completed in #tasks & detail.
  await page.setViewportSize({ width: 1280, height: 840 });
  const memo = card.locator("textarea");
  await memo.fill("みずほ口座で振込完了を確認しました");
  await card.getByRole("button", { name: "完了にする" }).click();
  await expect(page.locator("#cards .card-owner-todo")).toHaveCount(0);

  await page.goto("/app#tasks");
  const filterBar = page.locator("#task-filter-options");
  await chooseOption(filterBar.getByRole("combobox", { name: "担当" }), "owner");
  await expect(page.locator("#board").getByText("請求書の振込確認")).toBeVisible();
  await page.locator("#board").getByRole("link", { name: /請求書の振込確認/ }).click();
  await expect(detail.getByText("完了", { exact: true }).first()).toBeVisible();
  await expect(detail.locator(".w-summary").getByText("みずほ口座で振込完了を確認しました")).toBeVisible();
  await expect(detail.locator(".w-feed").getByText("みずほ口座で振込完了を確認しました")).toBeVisible();
  await expect(detail.getByText("添付ファイルはありません。")).toBeVisible();
  await capture(page, "self-detail-completed-pc");
});

test("担当変更・定期予定の AI⇄自分 切替・詳細からの完了・AI 引き受け拒否を検証する", async ({ page }) => {
  await loginByAPI(page.request, "owner-hybrid@example.test");
  const agent = await registerAgent(page, "作業AI");
  const api = agentClient(page, agent.token);
  const task = await api("", { title: "公開チェックリストの確認", description: "リリース前に確認する" }, 201);

  // Reassign pending task from unassigned -> 自分 via picker on PC tasks board.
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.goto("/app#tasks");
  await page.getByRole("button", { name: /担当をつける.*公開チェックリストの確認/ }).filter({ visible: true }).click();
  const picker = page.getByRole("dialog", { name: "担当を選ぶ" });
  const ownRadio = picker.getByRole("radio", { name: "自分", exact: true });
  await expect(ownRadio).toBeVisible();
  await ownRadio.check();
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(picker).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /担当予定: 自分.*公開チェックリストの確認/ }).filter({ visible: true }),
  ).toBeVisible();

  // AI cannot claim the self-assigned task (409) and does not see it in claimable_only.
  const claimable = await api("?claimable_only=true");
  expect(claimable.tasks.some((item: { id: string }) => item.id === task.id)).toBe(false);
  await api("/" + task.id + "/claim", {}, 409);

  // Open task detail and complete directly from detail view.
  await page.getByRole("link", { name: /公開チェックリストの確認/ }).filter({ visible: true }).click();
  const detail = page.locator("#w02");
  await expect(detail.locator(".owner-complete-form")).toBeVisible();
  await expect(detail.getByText("添付ファイルはありません。")).toBeVisible();
  await capture(page, "self-detail-pending-pc");
  await detail.locator(".owner-complete-form textarea").fill("全項目OK");
  await detail.getByRole("button", { name: "完了にする" }).click();
  await expect(detail.locator(".owner-complete-form")).toHaveCount(0);
  await expect(detail.locator(".w-summary").getByText("全項目OK")).toBeVisible();
  await expect(detail.locator(".w-feed").getByText("全項目OK")).toBeVisible();

  // Create an AI recurring schedule, then edit its assignee to "自分" and verify badge updates.
  await page.goto("/app#schedules");
  await page.locator("#new-plan").click();
  const dialog = page.getByRole("dialog", { name: "定期予定を追加" });
  await expect(dialog.getByRole("combobox", { name: "担当" })).toHaveAttribute("data-value", agent.id);
  await dialog.getByLabel("タイトル").fill("週次レポート確認");
  await chooseOption(dialog.locator("[name=frequency]"), "weekly");
  await dialog.locator("[name=clock]").fill("10:00");
  await dialog.locator("[name=goal]").fill("週次状況把握");
  await dialog.locator("[name=work]").fill("数値の異常がないか確認");
  await dialog.locator("[name=done]").fill("確認完了");
  await dialog.getByRole("button", { name: "保存する" }).click();
  await expect(dialog).toBeHidden();

  await page.locator(".plan.plan-summary").first().click();
  await expect(page.locator(".plan-agent")).toContainText("新規実行の担当 · 作業AI");
  await page.getByRole("button", { name: "予定を編集" }).click();
  const editDialog = page.getByRole("dialog", { name: "定期予定を編集" });
  await chooseOption(editDialog.getByRole("combobox", { name: "担当" }), "__owner__");
  await expect(editDialog.locator(".plan-owner-hint")).toBeVisible();
  await expect(editDialog.locator(".plan-steps")).toBeHidden();
  await editDialog.getByRole("button", { name: "保存する" }).click();
  await expect(editDialog).toBeHidden();
  await expect(page.locator(".plan-agent-owner")).toContainText("新規実行の担当 · 自分");
});
