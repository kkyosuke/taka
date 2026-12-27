import { expect, test } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { localOrigin, loginByAPI } from "./task-client";
import { capture } from "./workflow";

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

test("スマホでタグを作成して依頼に複数指定し、PCで編集・検索・解除・削除する", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await loginByAPI(page.request, "project-tags@example.test");
  const headers = { origin: localOrigin() };
  const createProject = async (name: string) => {
    const response = await page.request.post("/api/tasks/projects", {
      headers, data: { name, color: "#205bda" },
    });
    expect(response.status()).toBe(200);
    return (await response.json()).id as string;
  };
  const projectId = await createProject("春の展示会");
  const other = await createProject("商品企画");
  await page.goto("/app#projects");
  await page.getByRole("link", { name: /春の展示会/ }).tap();
  const tab = page.getByRole("tab", { name: "タグ", exact: true });
  const panel = page.locator("#project-panel-tags");
  const modal = page.locator("#edit-setting");
  const tagName = modal.getByRole("textbox", { name: "タグ名" });
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
  // Measure tab changes and tag updates once the project detail has opened.
  await page.evaluate(() => {
    const state = window as typeof window & { tagShift: number };
    state.tagShift = 0;
    new PerformanceObserver(entries => {
      for (const entry of entries.getEntries()) {
        const shift = entry as PerformanceEntry & { hadRecentInput: boolean; value: number };
        if (!shift.hadRecentInput) state.tagShift += shift.value;
      }
    }).observe({ type: "layout-shift" });
  });
  const position = await tab.boundingBox();
  await tab.tap();
  await expect(panel).toContainText("タグはまだありません");
  const add = panel.getByRole("button", { name: "タグを追加" });
  const submit = modal.getByRole("button", { name: "追加", exact: true });
  await add.tap();
  await tagName.fill("要確認");
  await modal.getByRole("radio", { name: "紫" }).tap();
  await submit.tap();
  await expect(panel.locator(".task-tag")).toHaveText("要確認");
  await add.tap();
  await tagName.fill("要確認");
  await submit.tap();
  await expect(modal.getByRole("alert")).toContainText("同じ名前");
  await expect(tagName).toHaveValue("要確認");
  await tagName.fill("デザイン");
  await submit.tap();
  await expect(modal).toBeHidden();
  await expect(panel.locator(".task-tag")).toHaveCount(2);
  expect(await tab.boundingBox()).toEqual(position);
  expect(await page.evaluate(() => (window as typeof window & { tagShift: number }).tagShift)).toBeLessThan(0.001);
  await capture(page, "tags-mobile");
  await page.reload();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await page.goto("/app#create");
  const form = page.locator("#create-editor");
  const project = form.getByRole("combobox", { name: /プロジェクト/ });
  await form.getByLabel("タイトル", { exact: true }).fill("展示パネルの初稿を確認");
  await chooseOption(project, projectId);
  await form.getByRole("checkbox", { name: "デザイン" }).tap();
  await chooseOption(project, other);
  await expect(form.getByRole("checkbox", { name: "デザイン" })).toHaveCount(0);
  await chooseOption(project, projectId);
  await expect(form.getByRole("checkbox", { name: "デザイン" })).not.toBeChecked();
  await form.getByRole("checkbox", { name: "要確認" }).tap();
  await form.getByRole("button", { name: /タグを作成/ }).tap();
  await tagName.fill("印刷");
  await modal.getByRole("radio", { name: "緑", exact: true }).tap();
  await submit.tap();
  await expect(modal).toBeHidden();
  await expect(form.getByRole("checkbox", { name: "印刷" })).toBeChecked();
  await expect(form.getByRole("checkbox", { name: "要確認" })).toBeChecked();
  await capture(page, "tags-create-mobile");
  await form.getByRole("button", { name: "依頼を登録" }).tap();
  const detail = page.locator("#w02");
  await expect(detail.locator(".detail-task-tags .task-tag")).toHaveText(["印刷", "要確認"]);
  await capture(page, "tags-detail-mobile");
  const taskUrl = page.url();
  const taskId = new URL(taskUrl).hash.split("/")[1];
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.reload();
  await detail.getByRole("button", { name: "依頼を編集" }).click();
  const editor = page.locator("#request-editor");
  await expect(editor.getByRole("checkbox", { name: "印刷" })).toBeChecked();
  await editor.getByRole("checkbox", { name: "デザイン" }).check();
  await editor.getByRole("button", { name: "変更を保存" }).click();
  await expect(detail.locator(".detail-task-tags .task-tag")).toHaveCount(3);
  await detail.getByRole("button", { name: "タグを編集" }).click();
  const picker = page.getByRole("dialog", { name: "タグを編集" });
  await picker.getByRole("checkbox", { name: "印刷" }).uncheck();
  await picker.getByRole("button", { name: "保存" }).click();
  await expect(detail.locator(".detail-task-tags .task-tag")).toHaveText(["デザイン", "要確認"]);
  await page.goto("/app#project/" + projectId);
  await page.getByRole("tab", { name: "編集", exact: true }).press("End");
  await expect(tab).toBeFocused();
  await panel.getByRole("button", { name: "要確認を編集" }).click();
  await expect(modal.getByRole("radio", { name: "紫" })).toBeChecked();
  await tagName.fill("校正待ち");
  await modal.getByRole("radio", { name: "オレンジ" }).check();
  await modal.getByRole("button", { name: "保存" }).click();
  await expect(panel.locator(".project-tag-row").filter({ hasText: "校正待ち" })).toContainText("1件のタスク");
  await expect(modal).toBeHidden();
  await capture(page, "tags-desktop");
  await page.goto("/app#tasks");
  const search = page.getByRole("searchbox", { name: "タスクを検索" });
  await search.fill("印刷");
  await expect(page.locator("#board .task-list-card")).toHaveCount(0);
  await search.fill("校正待ち");
  await expect(page.locator("#board .task-list-card .task-tag")).toHaveText(["デザイン", "校正待ち"]);
  await capture(page, "tags-board-desktop");
  await page.goto("/app#project/" + projectId + "/tags");
  await panel.getByRole("button", { name: "校正待ちを削除" }).click();
  await modal.getByRole("button", { name: "キャンセル" }).click();
  await expect(panel).toContainText("校正待ち");
  await panel.getByRole("button", { name: "校正待ちを削除" }).click();
  const confirm = modal.getByRole("button", { name: "削除する" });
  const deletion = Promise.withResolvers<void>();
  await page.route("**/api/tasks/projects/" + projectId + "/tags/*", async route => {
    await deletion.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await confirm.click();
    await expect(confirm).toBeDisabled();
    await expect(confirm).toHaveAttribute("aria-busy", "true");
    await expect(modal.getByRole("button", { name: "キャンセル" })).toBeDisabled();
  } finally {
    deletion.resolve();
  }
  await expect(panel).not.toContainText("校正待ち");
  const task = await (await page.request.get("/api/tasks/" + taskId)).json();
  expect(task.title).toBe("展示パネルの初稿を確認");
  expect(task.tags.map((tag: { name: string }) => tag.name)).toEqual(["デザイン"]);
  // Archived projects are absent from the board's list of available projects.
  await page.route("**/api/tasks/board", async route => {
    const response = await route.fetch();
    const board = await response.json();
    await route.fulfill({ response, json: { ...board, projects: [] } });
  });
  await page.goto(taskUrl);
  await page.reload();
  await detail.getByRole("button", { name: "依頼を編集" }).click();
  await expect(editor.locator(".task-tag-picker")).toBeHidden();
  await editor.getByLabel("タイトル", { exact: true }).fill("タイトルだけ変更");
  await editor.getByRole("button", { name: "変更を保存" }).click();
  await expect(detail).toContainText("タイトルだけ変更");
  await expect(detail.locator(".detail-task-tags .task-tag")).toHaveText(["デザイン"]);
  expect(errors).toEqual([]);
});

test("夜間の幅320pxでも長いタグの名前と操作が画面内に収まる", async ({ page }) => {
  await loginByAPI(page.request, "project-tags-night@example.test");
  const headers = { origin: localOrigin() };
  const { id } = await (await page.request.post("/api/tasks/projects", {
    headers, data: { name: "デザイン", color: "#205bda" },
  })).json();
  const name = "A".repeat(48);
  const { id: tag } = await (await page.request.post("/api/tasks/projects/" + id + "/tags", {
    headers, data: { name, color: "#ffffff" },
  })).json();
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark" })));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/app#project/" + id + "/tags");
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await expect(page.getByRole("button", { name: name + "を削除" })).toBeInViewport({ ratio: 1 });
  await capture(page, "tags-night");
  const fits = async (selector: string) => {
    const target = page.locator(selector);
    await expect(target).toBeVisible();
    expect(await target.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  };
  await fits("#project-panel-tags .project-tag-row");
  await fits(".project-detail-tabs");
  await page.goto("/app#create");
  await chooseOption(page.locator("#create-editor").getByRole("combobox", { name: /プロジェクト/ }), id);
  await page.locator('input[value="' + tag + '"]').check();
  await fits(".tag-choices label");
  await page.locator("#create-editor").getByLabel("タイトル", { exact: true }).fill("検証");
  await page.getByRole("button", { name: "依頼を登録" }).tap();
  await fits("#w02 .detail-task-tags");
  await fits("#w02 .task-tag");
  await capture(page, "tags-detail-night");
});
