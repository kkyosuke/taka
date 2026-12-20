import { test, expect } from "@playwright/test";
import { capture, setup } from "./workflow";
import { PNG } from "pngjs";

test("定期タスクのプロジェクトは一覧と同じアイコンと名前、未設定は表示しない", async ({ page }) => {
  const { agent } = await setup(page, "plan-project-label");
  const origin = new URL(page.url()).origin;
  const png = new PNG({ width: 64, height: 64 });
  png.data.fill(255);
  const icon = "data:image/png;base64," + PNG.sync.write(png).toString("base64");
  const name = "表示テスト";
  const response = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name, color: "#2758ca", defaults: { icon } },
  });
  expect(response.ok()).toBe(true);
  const projectId = (await response.json()).id;
  expect(projectId).toBeTruthy();
  for (const [title, project] of [
    ["プロジェクト付きの毎朝の処理", projectId],
    ["未設定の毎朝の処理", null],
  ]) {
    const saved = await page.request.post("/api/tasks/schedules", {
      headers: { origin },
      data: { title, project_id: project, agentId: agent.id, time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 7, minute: 0 },
        brief: { goal: "状況を確認", work: "記録を読む", done: "結果を報告" } },
    });
    expect(saved.ok()).toBe(true);
  }
  await page.goto("/?project-label#schedules");
  const card = page.locator("#plans .plan").filter({ hasText: "プロジェクト付きの毎朝の処理" });
  const badge = card.locator("summary .project-label");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(badge).toHaveText(name);
    await expect(badge.locator("img")).toHaveAttribute("src", /^data:image\/png;base64,/);
    await expect(badge.locator("img")).toHaveAttribute("alt", "");
    await expect(badge.locator("img")).toBeVisible();
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, "schedule-project-label-" + width);
  }
  await expect(page.locator("#plans .plan").filter({ hasText: "未設定の毎朝の処理" }).locator(".project-label")).toHaveCount(0);
});
