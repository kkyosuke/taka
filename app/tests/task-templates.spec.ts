import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { loginByAPI, registerAgent } from "./task-client";

const evidenceDir = process.env.CAPTURE_EVIDENCE
  ? resolve(process.cwd(), "../docs/pr-evidence/task-templates")
  : "";

test("タスク・ワークフローテンプレートの保存・検索・1タップ反映・編集削除・W02からの保存とCLS<0.001を検証する", async ({
  page,
  baseURL,
}) => {
  if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
  await loginByAPI(page.request, "task-recipes@example.test");
  const agent = await registerAgent(page, "レシピ担当AI");
  const origin = new URL(baseURL!).origin;

  // Create project + tag + a task with workflow so we can save directly from W02!
  const projRes = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "製品開発", color: "#205bda" },
  });
  expect(projRes.status()).toBe(200);
  const project = await projRes.json();

  const tagRes = await page.request.post(`/api/tasks/projects/${project.id}/tags`, {
    headers: { origin },
    data: { name: "リリース", color: "#09977d" },
  });
  expect(tagRes.status()).toBe(201);
  const tag = await tagRes.json();

  // Seed one shared recipe via API so both 個人 / 共有 tabs have real data
  const seedShared = await page.request.post("/api/tasks/templates", {
    headers: { origin },
    data: {
      name: "週次定例チェック",
      title: "週次メトリクスと障害振り返り",
      description: "KPI集計と未解決インシデントの棚卸しを実施する。",
      priority: "normal",
      projectId: project.id,
      shared: true,
      tagIds: [tag.id],
      workflow: { steps: ["数値集計", "振り返り作成"] },
    },
  });
  expect(seedShared.status()).toBe(201);

  // Create an existing task with workflow & tag
  const reqRes = await page.request.post("/api/tasks/requests", {
    headers: { origin },
    data: {
      title: "v2.4 リリース準備",
      description: "変更点の確認と告知案を作成し、リリースを完了する。",
      priority: "high",
      projectId: project.id,
      tagIds: [tag.id],
      assignedAgentId: agent.id,
      workflow: { steps: ["影響範囲チェック", "告知文作成", "本番反映"] },
      requestId: crypto.randomUUID(),
    },
  });
  expect(reqRes.status()).toBe(201);
  const createdTask = await reqRes.json();

  // 1. Desktop 1280px: Save existing task as a recipe from W02 detail
  await page.setViewportSize({ width: 1280, height: 840 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app?pc#tasks/" + createdTask.id);
  const saveFromDetail = page.getByRole("button", { name: "レシピとして保存" });
  await expect(saveFromDetail).toBeVisible();
  await saveFromDetail.click();

  const saveDialog = page.getByRole("dialog", { name: "レシピとして保存" });
  await expect(saveDialog).toBeVisible();
  await saveDialog.locator('input[name="name"]').fill("リリース定型レシピ");
  await expect(saveDialog).toContainText("ワークフロー工程（3工程");
  await expect(saveDialog).toContainText("設定中のタグ（1件）");
  if (evidenceDir) {
    await page.screenshot({ path: resolve(evidenceDir, "save-from-w02-pc-1280.png") });
  }
  await saveDialog.getByRole("button", { name: "レシピを保存" }).click();
  await expect(saveDialog).toBeHidden();
  await expect(page.locator(".task-actions [role=alert]")).toContainText("レシピ「リリース定型レシピ」を保存しました。");

  // 2. Desktop composer: Open recipe picker, search/filter, apply 1-tap, verify workflow & tags filled + CLS < 0.001
  await page.goto("/app?pc2#tasks");
  await page.getByRole("button", { name: "依頼する" }).click();
  const composer = page.locator("#request-editor");
  await expect(composer).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as { __cls: number }).__cls = 0;
    const obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
        if (!shift.hadRecentInput) {
          (window as unknown as { __cls: number }).__cls += shift.value ?? 0;
        }
      }
    });
    obs.observe({ type: "layout-shift", buffered: false });
  });

  await composer.getByRole("button", { name: "レシピから入力" }).click();
  const picker = page.getByRole("dialog", { name: "テンプレート（定型レシピ）" });
  await expect(picker).toBeVisible();
  await expect(picker.locator(".template-card")).toHaveCount(2);

  if (evidenceDir) {
    await page.screenshot({ path: resolve(evidenceDir, "picker-pc-1280.png") });
  }

  // Scope filter & search
  await picker.getByRole("button", { name: "共有" }).click();
  await expect(picker.locator(".template-card")).toHaveCount(1);
  await picker.getByRole("button", { name: "すべて" }).click();
  await picker.getByRole("searchbox", { name: "レシピを検索" }).fill("リリース定型");
  await expect(picker.locator(".template-card")).toHaveCount(1);

  // 1-tap apply
  await picker.getByRole("button", { name: "このレシピを使う" }).click();
  await expect(picker).toBeHidden();
  await expect(composer.locator('input[name="title"]')).toHaveValue("v2.4 リリース準備");
  await expect(composer.locator('textarea[name="description"]')).toHaveValue("変更点の確認と告知案を作成し、リリースを完了する。");
  await expect(composer.locator(".task-workflow .plan-steps li")).toHaveCount(3);
  await expect(composer.locator('input[name="tagIds"]:checked')).toHaveCount(1);
  await expect(composer.locator(".template-bar-status")).toContainText("レシピ「リリース定型レシピ」を反映しました。");

  const pcCls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
  expect(pcCls).toBeLessThan(0.001);
  await composer.getByRole("button", { name: "キャンセル" }).click();

  // 3. Mobile 390px Day & Night screenshots on #create + picker
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app?day#create");
  const mobileForm = page.locator("#create-editor");
  await expect(mobileForm.getByRole("button", { name: "レシピから入力" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await mobileForm.getByRole("button", { name: "レシピから入力" }).click();
  const mobilePicker = page.getByRole("dialog", { name: "テンプレート（定型レシピ）" });
  await expect(mobilePicker.locator(".template-card")).toHaveCount(2);
  if (evidenceDir) {
    await page.screenshot({ path: resolve(evidenceDir, "picker-mobile-day-390.png") });
  }
  await mobilePicker.getByRole("button", { name: "閉じる" }).click();

  await seedDisplay(page, { theme: "dark", sky: "off" });
  await page.goto("/app?night#create");
  await expect(page.locator("#create-editor").getByRole("button", { name: "レシピから入力" })).toBeVisible();
  await page.locator("#create-editor").getByRole("button", { name: "レシピから入力" }).click();
  const nightPicker = page.getByRole("dialog", { name: "テンプレート（定型レシピ）" });
  await expect(nightPicker.locator(".template-card")).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (evidenceDir) {
    await page.screenshot({ path: resolve(evidenceDir, "picker-mobile-night-390.png") });
  }

  // Edit and delete inside picker
  await nightPicker.locator(".template-card").filter({ hasText: "週次定例チェック" }).getByRole("button", { name: "編集" }).click();
  const editDlg = page.getByRole("dialog", { name: "レシピを編集" });
  await editDlg.locator('input[name="name"]').fill("週次定例チェック改");
  await editDlg.getByRole("button", { name: "変更を保存" }).click();
  await expect(nightPicker).toContainText("週次定例チェック改");

  page.once("dialog", (d) => d.accept());
  await nightPicker.locator(".template-card").filter({ hasText: "週次定例チェック改" }).getByRole("button", { name: "削除" }).click();
  await expect(nightPicker.locator(".template-card")).toHaveCount(1);
});
