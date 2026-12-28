import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { agentClient, loginByAPI, registerAgent } from "./task-client";

const evidenceDir = process.env.CAPTURE_EVIDENCE
  ? resolve(process.cwd(), "../docs/pr-evidence/parallel-workflows")
  : "";

test("並列分岐＆AND合流（Fan-out/Fan-in）の作成・DAG表示・段階的完了合流・モバイル昼夜・CLS<0.001を検証する", async ({
  page,
}) => {
  if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
  await loginByAPI(page.request, "parallel-wf@example.test");
  const agentA = await registerAgent(page, "フロントAI");
  const agentB = await registerAgent(page, "API検証AI");
  const callA = agentClient(page, agentA.token);
  const callB = agentClient(page, agentB.token);

  // 1. Desktop 1280px: Create a parallel workflow via UI stage editor
  await page.setViewportSize({ width: 1280, height: 860 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app?pc#tasks");
  await page.getByRole("button", { name: "依頼する" }).click();

  const composer = page.locator("#request-editor");
  await expect(composer).toBeVisible();
  await composer.locator('input[name="title"]').fill("v3.0 並列リリース検証");
  await composer
    .locator('textarea[name="description"]')
    .fill("フロントとAPIを並列で検証し、両方完了したら統合リリース判定を行う。");

  // Select parent assignee = フロントAI via BoardChoice combobox
  const assigneeCombo = composer.locator('[name="assignedAgentId"] + .taka-select [role="combobox"]');
  await assigneeCombo.click();
  await page.getByRole("option", { name: "フロントAI" }).click();

  // Open workflow section and build Stage 1 (2 parallel lanes) + Stage 2 (1 merge lane)
  const wfDetails = composer.locator(".task-workflow");
  await wfDetails.locator("summary").click();
  await wfDetails.getByRole("button", { name: "＋ 子タスクを追加" }).click();
  await wfDetails.getByRole("textbox", { name: "子タスク 1", exact: true }).fill("フロントUIテスト");

  // Add parallel lane inside Stage 1
  await wfDetails.getByRole("button", { name: "子タスク 1 に並列工程を追加" }).click();
  await expect(wfDetails.locator(".step-parallel-badge")).toBeVisible();
  await wfDetails.getByRole("textbox", { name: "子タスク 1-2", exact: true }).fill("バックエンドAPIテスト");
  await wfDetails.getByRole("combobox", { name: "子タスク 1-2の担当" }).click();
  await page.getByRole("option", { name: "API検証AI" }).click();

  // Add Stage 2 (merge stage)
  await wfDetails.getByRole("button", { name: "＋ 子タスクを追加" }).click();
  await wfDetails.getByRole("textbox", { name: "子タスク 2", exact: true }).fill("統合リリース判定");
  await expect(wfDetails.locator("[data-step-count]")).toContainText("3 / 20件");

  if (evidenceDir) {
    await wfDetails.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(evidenceDir, "editor-pc-1280.png") });
  }

  await composer.getByRole("button", { name: "依頼を登録" }).click();
  await expect(composer).toBeHidden();

  // Find created parent task via AI A and claim it -> spawns Stage 1 (2 parallel lanes)
  const listed = await callA("?assigned_only=true");
  const parent = listed.tasks.find((t: { title: string }) => t.title === "v3.0 並列リリース検証");
  expect(parent).toBeTruthy();
  await callA(`/${parent.id}/claim`, { version: 0, assignedOnly: true });

  // Complete lane 1 (フロントUIテスト) and claim lane 2 (in_progress) so DAG shows live 1/2 AND-merge state
  const afterClaimA = await callA("?assigned_only=true");
  const laneA = afterClaimA.tasks.find((t: { title: string }) => t.title === "フロントUIテスト");
  expect(laneA).toBeTruthy();
  await callA(`/${laneA.id}/claim`, { version: 0, assignedOnly: true });
  await callA(`/${laneA.id}/complete`, { version: 1, message: "フロントテスト合格" });

  const afterClaimB = await callB("?assigned_only=true");
  const laneB = afterClaimB.tasks.find((t: { title: string }) => t.title === "バックエンドAPIテスト");
  expect(laneB).toBeTruthy();
  await callB(`/${laneB.id}/claim`, { version: 0, assignedOnly: true });

  // 2. Desktop 1280px W02 DAG view (half-complete AND merge waiting 1/2) + CLS check
  await page.goto("/app?dag1#tasks/" + parent.id);
  const dag = page.locator(".detail-workflow-dag");
  await expect(dag).toBeVisible();
  await expect(page.locator(".detail-workflow")).toContainText("並列・AND合流");
  await expect(page.locator(".detail-workflow-progress")).toContainText("1/3工程");
  await expect(dag).toContainText("合流待ち 1/2 · すべて完了で次へ");
  await expect(dag).toContainText("フロントUIテスト");
  await expect(dag).toContainText("バックエンドAPIテスト");
  await expect(dag).toContainText("統合リリース判定");

  const clsValue = await page.evaluate(async () => {
    let cls = 0;
    const obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
        if (!shift.hadRecentInput) cls += shift.value ?? 0;
      }
    });
    obs.observe({ type: "layout-shift", buffered: false });
    await new Promise((r) => setTimeout(r, 250));
    obs.disconnect();
    return cls;
  });
  expect(clsValue).toBeLessThan(0.001);

  if (evidenceDir) {
    await page.locator(".detail-workflow").scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(evidenceDir, "dag-pc-1280.png") });
  }

  // 3. Mobile 390px Day & Night screenshots + zero overflow check
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light", sky: "day" });
  await page.goto("/app?mday#tasks/" + parent.id);
  await expect(page.locator(".detail-workflow-dag")).toBeVisible();
  const dayOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(dayOverflow).toBe(false);
  if (evidenceDir) {
    await page.locator(".detail-workflow").scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(evidenceDir, "dag-mobile-day-390.png") });
  }

  await seedDisplay(page, { theme: "dark", sky: "night" });
  await page.goto("/app?mnight#tasks/" + parent.id);
  await expect(page.locator(".detail-workflow-dag")).toBeVisible();
  const nightOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(nightOverflow).toBe(false);
  if (evidenceDir) {
    await page.locator(".detail-workflow").scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(evidenceDir, "dag-mobile-night-390.png") });
  }

  // 4. Complete lane 2 -> Stage 2 ("統合リリース判定") auto-spawns & DAG shows 合流完了（2/2）
  await callB(`/${laneB.id}/complete`, { version: 1, message: "APIテスト合格" });
  await page.setViewportSize({ width: 1280, height: 860 });
  await seedDisplay(page, { theme: "light", sky: "off" });
  await page.goto("/app?dag2#tasks/" + parent.id);
  await expect(page.locator(".detail-workflow-dag")).toContainText("合流完了（2/2）");
  await expect(page.locator(".detail-workflow-progress")).toContainText("2/3工程");
  // Stage 2 node is now a clickable link!
  const mergeLink = page.locator(".detail-workflow-dag a.dag-node", { hasText: "統合リリース判定" });
  await expect(mergeLink).toBeVisible();
  await mergeLink.click();
  await expect(page.locator("#w02 h1")).toContainText("統合リリース判定");
});
