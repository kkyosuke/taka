import { expect, test } from "@playwright/test";
import { readable, seedDisplay, setDarkMode } from "./contrast";
import { openHayateShortcut } from "./hayate-quick";
import { localOrigin, loginByAPI } from "./task-client";
import { capture, setup } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.88" } });

test("各種メニューに統一アイコンタイルとインラインアイコンが表示され、ライト／ダーク・狭幅・PCで崩れず操作できる", async ({
  page,
}) => {
  await loginByAPI(page.request, "menu-icons-design@example.test");
  const headers = { origin: localOrigin() };

  // プロジェクトと AI エージェントを作成
  const projRes = await page.request.post("/api/tasks/projects", {
    headers,
    data: { name: "デザイン刷新", color: "#205bda" },
  });
  expect(projRes.ok()).toBe(true);
  const proj = (await projRes.json()) as { id: string; name: string };

  const agentRes = await page.request.post("/api/tasks/agents", {
    headers,
    data: { name: "Codex" },
  });
  expect(agentRes.ok()).toBe(true);
  const agent = (await agentRes.json()) as { id: string };

  // 1) PC 1280px: アカウント設定メニュー・通知設定テーブル・プロジェクト詳細共有＆通知タブ・MCP権限・依存関係・AIへの指示
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/app#account");
  await expect(page.locator("#account-controls .account-plan-link[data-account-icon='plan'] > svg:first-child")).toBeVisible();
  await expect(page.locator("#account-controls .account-group[data-account-icon='key'] > summary > svg:first-child")).toBeVisible();
  await expect(page.locator("#account-controls .account-group[data-account-icon='routing'] > summary > svg:first-child")).toBeVisible();
  await expect(page.locator("#account-controls .account-group[data-account-icon='history'] > summary > svg:first-child")).toBeVisible();
  await expect(page.locator("#account-controls .account-support[data-account-icon='support'] > svg:first-child")).toBeVisible();
  await readable(page.locator("#account-controls .account-plan-link"));
  await capture(page, "menu-icons-account-pc-1280");

  // 通知設定テーブル（チャンネル見出し + 6 トピックにアイコン）
  await page.goto("/app#notifications");
  await expect(page.locator("#notices .channel-th-label svg")).toHaveCount(2);
  await expect(page.locator("#notices .notice-topic-head .menu-icon-tile svg")).toHaveCount(6);
  await expect(page.locator(".project-pref-row .menu-icon-tile svg")).toHaveCount(3);
  await capture(page, "menu-icons-notifications-pc-1280");

  // プロジェクト詳細：共有タブ（招待方法タブ2件にアイコン）＆通知タブ（トグル3件＋ガイドリンクにアイコン）
  await page.goto(`/app#project/${proj.id}/share`);
  const sharePanel = page.locator("#project-panel-share");
  await expect(sharePanel.locator("#share-tab-email svg")).toBeVisible();
  await expect(sharePanel.locator("#share-tab-link svg")).toBeVisible();
  await expect(sharePanel.getByRole("tab", { name: "メールで招待" })).toBeVisible();
  await expect(sharePanel.getByRole("tab", { name: "招待リンクを発行" })).toBeVisible();
  await capture(page, "menu-icons-project-share-pc-1280");

  await page.getByRole("tab", { name: "通知設定" }).click();
  await expect(page.locator("#project-panel-notify .project-pref-row .menu-icon-tile svg")).toHaveCount(3);
  await expect(page.locator("#project-panel-notify .project-global-notices-link .menu-icon-tile svg")).toBeVisible();
  await capture(page, "menu-icons-project-notify-pc-1280");

  // AIエージェント管理のガイドリンク＆MCP詳細の権限4行にアイコンタイル
  await page.goto("/app#agents");
  await expect(page.locator(".s-guide-link .menu-icon-tile svg")).toBeVisible();
  await page.goto(`/app#mcp/${agent.id}`);
  await expect(page.locator(".mcp-permissions .menu-icon-tile svg")).toHaveCount(4);

  // AIへの指示：自動学習モード選択肢3件にモードアイコン
  await page.goto("/app#instructions");
  await expect(page.locator("#board-instructions .rules-learning-mode-icon svg")).toHaveCount(3);

  // 依存関係ページの表示切替・フィルタボタンにインラインアイコン
  await page.goto("/app#dependencies");
  await expect(page.locator("#page-dependencies .dependency-controls .menu-inline-icon")).toHaveCount(3);

  // 2) モバイル 390px（ダーク）：MCP権限メニュー・通知設定・アカウントログアウトアイコン
  await page.setViewportSize({ width: 390, height: 844 });
  await setDarkMode(page);
  await page.goto(`/app?menu-dark#mcp/${agent.id}`);
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await expect(page.locator(".mcp-permissions .menu-icon-tile svg")).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await capture(page, "menu-icons-mcp-dark-390");

  await page.goto("/app?menu-dark-notif#notifications");
  await expect(page.locator("#email-topics .topic-choice-label .menu-icon-tile svg")).toHaveCount(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await capture(page, "menu-icons-notifications-dark-390");

  // モバイル 320px 狭幅でもアカウント設定（ログアウトアイコン含む）が横溢れしない
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/app?menu-narrow#account");
  await expect(page.locator("#account-controls .account-plan-link[data-account-icon='plan'] > svg:first-child")).toBeVisible();
  await expect(page.locator("#account-controls .account-exit[data-account-icon='logout'] > svg:first-child")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("Todoのあとで確認メニュー・絞り込みシート・チャットコンテキストタブにアイコンが表示され操作できる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { ask } = await setup(page, "menu-icons-later");
  await seedDisplay(page, { theme: "light" });
  await ask("デザイン確認の質問に回答する");

  // モバイル 390px ライトで Todo「あとで」ポップアップを開く
  await page.goto("/app?menu-later-light#todo");
  await expect(page.locator("#cards .later-trigger")).toBeVisible();
  await page.locator("#cards .later-trigger").click();
  const laterPopup = page.locator("dialog.later-popup[open]");
  await expect(laterPopup).toBeVisible();
  await expect(laterPopup.locator("h2 .later-icon")).toBeVisible();
  const optionCount = await laterPopup.locator(".hayate-choices button").count();
  expect(optionCount).toBeGreaterThanOrEqual(2);
  await expect(laterPopup.locator(".hayate-choices button .later-icon")).toHaveCount(optionCount);
  await capture(page, "menu-icons-later-light-390");
  await laterPopup.getByRole("button", { name: "閉じる" }).click();

  // タスク一覧の絞り込みシートにアイコンが表示される
  await page.goto("/app?menu-filter#tasks");
  await page.locator(".task-filter-bar__toggle").click();
  const filterSheet = page.locator("#task-filter-sheet[open]");
  await expect(filterSheet).toBeVisible();
  await expect(filterSheet.locator(".menu-inline-icon")).toHaveCount(4);
  await filterSheet.getByRole("button", { name: "キャンセル" }).click();

  // チャットコンテキストピッカーのタブ（タスク / 画像 / AIへの指示）にアイコンが表示される
  await openHayateShortcut(page);
  const askDialog = page.locator(".hayate-ask[open]");
  await expect(askDialog).toBeVisible();
  await askDialog.locator(".hayate-context-button").click();
  const picker = askDialog.locator(".hayate-context-picker");
  await expect(picker).toBeVisible();
  await expect(picker.locator(".hayate-ctx-picker-tabs [role='tab'] svg")).toHaveCount(3);
});
