import { expect, test } from "@playwright/test";
import { loginByAPI } from "./task-client";

const GENERIC_LIST_ICON = "M4 6h2M10 6h10M4 12h2M10 12h10M4 18h2M10 18h10";

test("表示と振動・共有・フィルタ・依頼作成の各セレクトに項目と選択肢に合ったアイコンが表示される", async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginByAPI(page.request, "choice-icons-audit@example.test");
  const origin = new URL(baseURL!).origin;
  const projectRes = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "アイコン確認プロジェクト", color: "#205bda" },
  });
  expect(projectRes.ok()).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app#display");
  await expect(page.locator("#display-settings")).toBeVisible();

  const triggerIconPath = async (label: RegExp | string) => {
    const trigger = page.getByRole("combobox", { name: label });
    await expect(trigger).toBeVisible();
    return await trigger.locator(".ask-project-icon svg path").getAttribute("d");
  };

  // 表示と振動の全セレクトが汎用リストアイコンではないこと
  const displayFields: Array<RegExp | string> = [
    "設定画面の背景",
    "スマホの配色",
    "空の天気",
    "利き手モード（スマホ操作）",
    "端末を振ったときの動作（シェイク）",
  ];
  for (const field of displayFields) {
    const path = await triggerIconPath(field);
    expect(path, `${String(field)} must not use generic list icon`).not.toBe(GENERIC_LIST_ICON);
    expect(path, `${String(field)} must have SVG path`).toBeTruthy();
  }

  // 「スマホの配色」は時刻・ライト・ダークでそれぞれ異なるアイコンになる
  const themeTrigger = page.getByRole("combobox", { name: "スマホの配色" });
  const autoThemeIcon = await themeTrigger.locator(".ask-project-icon svg path").getAttribute("d");
  await themeTrigger.click();
  const themeOptions = page.locator('[role="listbox"]:not([hidden]) [role="option"]');
  const lightOptionIcon = await themeOptions.filter({ hasText: "ライト" }).locator(".ask-project-icon svg path").getAttribute("d");
  const darkOptionIcon = await themeOptions.filter({ hasText: "ダーク" }).locator(".ask-project-icon svg path").getAttribute("d");
  expect(new Set([autoThemeIcon, lightOptionIcon, darkOptionIcon]).size).toBe(3);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/choice-icons-display-theme-open-390.png` });
  }
  await themeOptions.filter({ hasText: "ダーク" }).click();
  expect(await themeTrigger.locator(".ask-project-icon svg path").getAttribute("d")).toBe(darkOptionIcon);

  // 「空の天気」で「地域の予報に合わせる」を選ぶと「予報の地域」にもピンアイコンが表示される
  const skyTrigger = page.getByRole("combobox", { name: "空の天気" });
  await skyTrigger.click();
  const skyOptions = page.locator('[role="listbox"]:not([hidden]) [role="option"]');
  const forecastIcon = await skyOptions.filter({ hasText: "地域の予報に合わせる" }).locator(".ask-project-icon svg path").getAttribute("d");
  const rainIcon = await skyOptions.filter({ hasText: "雨" }).locator(".ask-project-icon svg path").getAttribute("d");
  const snowIcon = await skyOptions.filter({ hasText: "雪" }).locator(".ask-project-icon svg path").getAttribute("d");
  expect(new Set([forecastIcon, rainIcon, snowIcon]).size).toBe(3);
  await skyOptions.filter({ hasText: "地域の予報に合わせる" }).click();
  const regionIcon = await triggerIconPath("予報の地域");
  expect(regionIcon).not.toBe(GENERIC_LIST_ICON);

  // 「利き手モード」は右手と左手でアイコンが切り替わる
  const handTrigger = page.getByRole("combobox", { name: "利き手モード（スマホ操作）" });
  const rightHandIcon = await handTrigger.locator(".ask-project-icon svg path").getAttribute("d");
  await handTrigger.click();
  const handOptions = page.locator('[role="listbox"]:not([hidden]) [role="option"]');
  const leftHandIcon = await handOptions.filter({ hasText: "左手" }).locator(".ask-project-icon svg path").getAttribute("d");
  expect(leftHandIcon).not.toBe(rightHandIcon);
  expect(leftHandIcon).not.toBe(GENERIC_LIST_ICON);
  await handOptions.filter({ hasText: "左手" }).click();
  expect(await handTrigger.locator(".ask-project-icon svg path").getAttribute("d")).toBe(leftHandIcon);
  await page.getByRole("button", { name: "この端末に保存" }).click();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await page.goto("/app#display");
  await expect(page.locator("#display-settings")).toBeVisible();
  await page.getByRole("combobox", { name: "利き手モード（スマホ操作）" }).scrollIntoViewIfNeeded();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/choice-icons-display-mobile-dark-390.png` });
  }

  // ライトに戻して PC 画面でも「表示と振動」を確認
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light", sky: "forecast", handedness: "right" }));
  });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.reload();
  await expect(page.locator("#display-settings")).toBeVisible();
  await page.getByRole("combobox", { name: "端末を振ったときの動作（シェイク）" }).scrollIntoViewIfNeeded();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/choice-icons-display-desktop-1280.png` });
  }

  // 詳細の共有タブ（権限・有効期限・利用回数上限）も汎用アイコンでないこと
  await page.goto("/app#projects");
  await page.getByRole("link", { name: /アイコン確認プロジェクト/ }).click();
  const detail = page.locator("#project-detail");
  await detail.getByRole("tab", { name: /^共有/ }).click();
  const sharePanel = detail.locator("#project-panel-share");
  await expect(sharePanel).toBeVisible();
  const inviteRolePath = await sharePanel.getByRole("combobox", { name: "招待する権限" }).locator(".ask-project-icon svg path").getAttribute("d");
  expect(inviteRolePath).not.toBe(GENERIC_LIST_ICON);
  await sharePanel.getByRole("tab", { name: "招待リンクを発行" }).click();
  const expiryPath = await sharePanel.getByRole("combobox", { name: "リンクの有効期限" }).locator(".ask-project-icon svg path").getAttribute("d");
  const maxUsesPath = await sharePanel.getByRole("combobox", { name: "利用回数上限" }).locator(".ask-project-icon svg path").getAttribute("d");
  expect(expiryPath).not.toBe(GENERIC_LIST_ICON);
  expect(maxUsesPath).not.toBe(GENERIC_LIST_ICON);
  expect(new Set([inviteRolePath, expiryPath, maxUsesPath]).size).toBe(3);
  await page.getByRole("link", { name: "プロジェクト管理に戻る" }).click();
  await expect(page).toHaveURL(/#projects$/);

  // タスク作成画面（優先度・親タスク・受付方法）も汎用アイコンでないこと
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app#create");
  await expect(page.locator("#create-editor form")).toBeVisible();
  const priorityPath = await page.locator("#create-editor").getByRole("combobox", { name: "優先度" }).locator(".ask-project-icon svg path").getAttribute("d");
  const intakePath = await page.locator("#create-editor").getByRole("combobox", { name: "受付方法" }).locator(".ask-project-icon svg path").getAttribute("d");
  expect(priorityPath).not.toBe(GENERIC_LIST_ICON);
  expect(intakePath).not.toBe(GENERIC_LIST_ICON);
  await page.locator("#create-editor details.task-links summary").click();
  const parentPath = await page.locator("#create-editor").getByRole("combobox", { name: "親タスク" }).locator(".ask-project-icon svg path").getAttribute("d");
  expect(parentPath).not.toBe(GENERIC_LIST_ICON);

  // モバイルのタスク絞り込みシート（ステータス）も汎用アイコンでないこと
  await page.goto("/app#tasks");
  await page.locator(".task-filter-bar__toggle").click();
  const filterSheet = page.locator("#task-filter-sheet");
  await expect(filterSheet).toBeVisible();
  const stagePath = await filterSheet.getByRole("combobox", { name: "ステータス" }).locator(".ask-project-icon svg path").getAttribute("d");
  expect(stagePath).not.toBe(GENERIC_LIST_ICON);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/choice-icons-filter-sheet-390.png` });
  }
});
