import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { loginByAPI, registerAgent } from "./task-client";

const evidenceDir = process.env.CAPTURE_EVIDENCE
  ? resolve(process.cwd(), "../docs/pr-evidence/bulk-task-actions")
  : "";

test("タスク一覧の一括操作（長押し開始・案Aハイライト・カプセルドック・クイックポップオーバー・BoardChoice・昼夜モバイル・CLS<0.001）を検証する", async ({
  page,
  baseURL,
}) => {
  if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
  await loginByAPI(page.request, "bulk-actions@example.test");
  const agent = await registerAgent(page, "バルク担当AI");
  const origin = new URL(baseURL!).origin;

  // Create two projects + tags
  const proj1Res = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "リリース管理", color: "#205bda" },
  });
  expect(proj1Res.status()).toBe(200);
  const proj1 = await proj1Res.json();

  const proj2Res = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "デザイン刷新", color: "#09977d" },
  });
  expect(proj2Res.status()).toBe(200);
  const proj2 = await proj2Res.json();

  const tagRes = await page.request.post(`/api/tasks/projects/${proj1.id}/tags`, {
    headers: { origin },
    data: { name: "優先対応", color: "#d14357" },
  });
  expect(tagRes.status()).toBe(201);

  // Create 3 tasks in proj1 (2 pending + 1 owner-completed)
  const createTask = async (title: string, extra: Record<string, unknown> = {}) => {
    const res = await page.request.post("/api/tasks/requests", {
      headers: { origin },
      data: {
        title,
        description: `${title} の確認作業`,
        priority: "normal",
        projectId: proj1.id,
        requestId: crypto.randomUUID(),
        ...extra,
      },
    });
    expect(res.status()).toBe(201);
    return await res.json();
  };

  const t1 = await createTask("週次メトリクス集計");
  const t2 = await createTask("障害ポストモーテム整理");
  const t3 = await createTask("先月の請求チェック", { assignedToOwner: true });
  const compRes = await page.request.post(`/api/tasks/${t3.id}/owner-complete`, {
    headers: { origin },
    data: { assignmentVersion: t3.assignmentVersion, message: "確認済み" },
  });
  expect(compRes.status()).toBe(200);

  // AI key cannot call /api/tasks/bulk
  const aiBulk = await page.request.post("/api/tasks/bulk", {
    headers: { authorization: `Bearer ${agent.token}` },
    data: { action: "priority", taskIds: [t1.id], priority: "high" },
  });
  expect(aiBulk.status()).toBe(403);

  // PC 1280px: observe CLS on #tasks + bulk selection toggle
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    (window as unknown as { __cls: number }).__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
          if (!shift.hadRecentInput) {
            (window as unknown as { __cls: number }).__cls += shift.value ?? 0;
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      /* ignore */
    }
  });

  await page.goto("/app#tasks");
  const card1 = page.locator(`#board .task-list-card[data-task-id="${t1.id}"]`);
  const card2 = page.locator(`#board .task-list-card[data-task-id="${t2.id}"]`);
  const card3 = page.locator(`#board .task-list-card[data-task-id="${t3.id}"]`);
  await expect(card1).toBeVisible();

  // Wait for layout settle and verify CLS < 0.001
  const clsBefore = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
  expect(clsBefore).toBeLessThan(0.001);

  const toggleBtn = page.locator("#bulk-select-toggle");
  const bar = page.locator("#bulk-action-bar");
  const popover = page.locator("#bulk-popover");
  await expect(toggleBtn).toBeVisible();

  // Verify moving during a press cancels long-press (does not hijack drag/scroll)
  const box1 = await card1.boundingBox();
  expect(box1).not.toBeNull();
  await page.mouse.move(box1!.x + box1!.width / 2, box1!.y + 24);
  await page.mouse.down();
  await page.waitForTimeout(140);
  await page.mouse.move(box1!.x + box1!.width + 40, box1!.y + 24);
  await page.waitForTimeout(360);
  await page.mouse.up();
  await expect(page).toHaveURL(/#tasks$/);
  await expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
  await expect(bar).toBeHidden();

  // Enter selection mode by long-pressing (press-in) card 1
  await page.mouse.move(box1!.x + box1!.width / 2, box1!.y + 24);
  await page.mouse.down();
  await page.waitForTimeout(140);
  await expect(card1).toHaveClass(/is-bulk-pressing/);
  await page.waitForTimeout(340);
  await expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
  await expect(bar).toBeVisible();
  await expect(bar.locator(".bulk-bar-count")).toHaveText("1件選択");
  await expect(card1).toHaveAttribute("data-bulk-selected", "true");
  await page.mouse.up();
  // Release after long-press must stay on #tasks and keep card1 selected
  await expect(page).toHaveURL(/#tasks$/);
  await expect(card1).toHaveAttribute("data-bulk-selected", "true");

  // Pattern A: NO checkboxes rendered inside task cards, top-right badge visible on selected card
  await expect(page.locator('#board .task-list-card input[type="checkbox"]')).toHaveCount(0);
  await expect(card1.locator(":scope > .bulk-selected-badge")).toBeVisible();

  // Select the other 2 tasks by clicking directly
  await card2.click();
  await card3.click();
  await expect(bar.locator(".bulk-bar-count")).toHaveText("3件選択");
  await expect(bar.locator(".bulk-bar-badge")).toHaveText("3");

  // Verify no left-edge stripe on selected card (symmetric border)
  const cardEdge = await card3.evaluate((el) => {
    const st = getComputedStyle(el);
    return { left: st.borderLeftWidth, right: st.borderRightWidth, top: st.borderTopWidth };
  });
  expect(cardEdge.left).toBe(cardEdge.right);
  expect(cardEdge.left).toBe(cardEdge.top);

  if (evidenceDir) {
    await page.waitForTimeout(220);
    await page.screenshot({ path: resolve(evidenceDir, "bulk-bar-pc-1280.png") });
  }

  // Open Priority 1-tap quick popover above the dark capsule dock
  await bar.locator('[data-bulk-action="priority"]').click();
  await expect(popover).toBeVisible();
  if (evidenceDir) {
    await page.waitForTimeout(220);
    await page.screenshot({ path: resolve(evidenceDir, "bulk-popover-pc-1280.png") });
  }
  await popover.locator('[data-priority-value="high"]').click();

  // Partial failure: 2 pending updated, 1 completed skipped and kept selected
  await expect(popover).toBeHidden();
  await expect(bar.locator(".bulk-bar-feedback")).toContainText("2件を更新、1件はスキップされました");
  await expect(bar.locator(".bulk-bar-count")).toHaveText("1件選択");

  // Clear card3 and select the 2 pending tasks for Tags
  await card3.click();
  await card1.click();
  await card2.click();
  await expect(bar.locator(".bulk-bar-count")).toHaveText("2件選択");

  // Bulk tag add via dock popover + BoardChoice combobox
  await bar.locator('[data-bulk-action="tags"]').click();
  await expect(popover).toBeVisible();
  await expect(popover.getByRole("combobox", { name: "操作方法" })).toBeVisible();
  await popover.locator('input[name="tagIds"]').first().check();
  await popover.getByRole("button", { name: "タグを反映" }).click();
  await expect(popover).toBeHidden();
  await expect(page.locator("#bulk-success-toast")).toContainText("2件のタスクを更新しました");

  // Verify tags persisted on both t1 and t2
  const t1After = await (await page.request.get(`/api/tasks/${t1.id}`)).json();
  const t2After = await (await page.request.get(`/api/tasks/${t2.id}`)).json();
  expect(t1After.priority).toBe("high");
  expect(t2After.priority).toBe("high");
  expect(t1After.tags.length).toBe(1);
  expect(t2After.tags.length).toBe(1);

  // Enter via Shift+Click on t1 and assign to AI agent via BoardChoice combobox
  await card1.click({ modifiers: ["Shift"] });
  await expect(bar).toBeVisible();
  await expect(bar.locator(".bulk-bar-count")).toHaveText("1件選択");
  await bar.locator('[data-bulk-action="assign"]').click();
  await expect(popover).toBeVisible();
  await popover.getByRole("combobox", { name: "変更先の担当" }).click();
  await page.getByRole("option", { name: "バルク担当AI" }).click();
  await popover.getByRole("button", { name: "担当を変更" }).click();
  await expect(popover).toBeHidden();
  expect((await (await page.request.get(`/api/tasks/${t1.id}`)).json()).assignedAgentId).toBe(
    agent.id,
  );

  // Enter via toolbar toggle, select t2, and move to proj2 via BoardChoice combobox
  await toggleBtn.click();
  await card2.click();
  await bar.locator('[data-bulk-action="project"]').click();
  await expect(popover).toBeVisible();
  await popover.getByRole("combobox", { name: "移動先プロジェクト" }).click();
  await page.getByRole("option", { name: "デザイン刷新" }).click();
  await popover.getByRole("button", { name: "プロジェクトを変更" }).click();
  await expect(popover).toBeHidden();
  expect((await (await page.request.get(`/api/tasks/${t2.id}`)).json()).projectId).toBe(proj2.id);

  // Mobile 390px Day & Night + 320px overflow check
  await page.setViewportSize({ width: 390, height: 844 });
  await seedDisplay(page, { theme: "light" });
  await page.reload();
  const mobileCard1 = page.locator(`#list .task-list-card[data-task-id="${t1.id}"]`);
  const mobileCard2 = page.locator(`#list .task-list-card[data-task-id="${t2.id}"]`);
  await expect(mobileCard1).toBeVisible();

  // Long-press on mobile card 1 enters selection mode directly
  const mBox1 = await mobileCard1.boundingBox();
  expect(mBox1).not.toBeNull();
  await page.mouse.move(mBox1!.x + mBox1!.width / 2, mBox1!.y + 24);
  await page.mouse.down();
  await page.waitForTimeout(480);
  await page.mouse.up();
  await expect(bar).toBeVisible();
  await expect(mobileCard1).toHaveAttribute("data-bulk-selected", "true");
  await expect(page.locator('#list .task-list-card input[type="checkbox"]')).toHaveCount(0);

  await mobileCard2.click();
  await expect(bar.locator(".bulk-bar-count")).toHaveText("2件選択");

  const mobileOverflow390 = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(mobileOverflow390).toBe(false);

  if (evidenceDir) {
    await page.waitForTimeout(220);
    await page.screenshot({ path: resolve(evidenceDir, "bulk-mobile-day-390.png") });
  }

  // Night sky (reload so sky theme applies cleanly)
  await seedDisplay(page, { theme: "dark" });
  await page.reload();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await expect(mobileCard1).toBeVisible();
  await page.locator("#bulk-select-toggle").click();
  await mobileCard1.click();
  await expect(bar.locator(".bulk-bar-count")).toHaveText("1件選択");
  if (evidenceDir) {
    await page.waitForTimeout(220);
    await page.screenshot({ path: resolve(evidenceDir, "bulk-mobile-night-390.png") });
  }

  // 320px no horizontal overflow
  await page.setViewportSize({ width: 320, height: 640 });
  const mobileOverflow320 = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(mobileOverflow320).toBe(false);

  // Bulk cancel t2 from mobile inline popover (unselect t1 first, select t2)
  await mobileCard1.click();
  await mobileCard2.click();
  await bar.locator('[data-bulk-action="cancel"]').click();
  await expect(popover).toBeVisible();
  await popover.getByRole("button", { name: "中止を実行" }).click();
  await expect(popover).toBeHidden();
  expect((await (await page.request.get(`/api/tasks/${t2.id}`)).json()).status).toBe("cancelled");
});
