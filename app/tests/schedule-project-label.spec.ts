import { test, expect } from "@playwright/test";
import { capture, setup } from "./workflow";
import { readable, seedDisplay } from "./contrast";
import { PNG } from "pngjs";

test("定期タスクのプロジェクトは一覧と同じアイコンと名前、未設定は表示しない", async ({ page }) => {
  const { agent, origin } = await setup(page, "plan-project-label");
  const png = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([39, 88, 202, 255], i);
  const icon = "data:image/png;base64," + PNG.sync.write(png).toString("base64");
  const name = "店舗運営";
  const response = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name, color: "#2758ca", defaults: { icon } },
  });
  expect(response.ok()).toBe(true);
  const projectId = (await response.json()).id;
  expect(projectId).toBeTruthy();
  const longName = "季節のイベントとオンラインストア運営プロジェクト";
  const longProject = await page.request.post("/api/tasks/projects", {
    headers: { origin }, data: { name: longName, color: "#2758ca" },
  });
  expect(longProject.ok()).toBe(true);
  const withProject = "毎朝の予約と仕込み量を確認";
  const withoutProject = "売上レポートを作成";
  for (const [title, project] of [
    [withProject, projectId],
    ["商品の在庫を集計", (await longProject.json()).id],
    [withoutProject, null],
  ]) {
    const saved = await page.request.post("/api/tasks/schedules", {
      headers: { origin },
      data: { title, project_id: project, agentId: agent.id, time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 7, minute: 0 },
        brief: { goal: "状況を確認", work: "記録を読む", done: "結果を報告" } },
    });
    expect(saved.ok()).toBe(true);
  }
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app?project-label#schedules");
  const card = page.locator("#plans .plan").filter({ hasText: withProject });
  const badge = card.locator(".project-label");
  const long = page.locator("#plans .plan").filter({ hasText: longName });
  const untagged = page.locator("#plans .plan").filter({ hasText: withoutProject });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(badge).toHaveText(name);
    await expect(badge.locator("img")).toHaveAttribute("src", /^data:image\/png;base64,/);
    await expect(badge.locator("img")).toHaveAttribute("alt", "");
    await expect(badge.locator("img")).toBeVisible();
    const tag = (await badge.boundingBox())!;
    const repeat = (await card.locator(".hint svg").boundingBox())!;
    expect(Math.abs(tag.y + tag.height / 2 - repeat.y - repeat.height / 2)).toBeLessThan(1);
    const height = (await card.boundingBox())!.height;
    expect((await untagged.boundingBox())!.height).toBe(height);
    expect((await long.boundingBox())!.height).toBe(height);
    const clipped = long.locator(".project-label");
    await expect(clipped).toHaveCSS("text-overflow", "ellipsis");
    expect(await clipped.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(width < 1280);
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, "schedule-project-label-" + width);
  }
  await expect(untagged.locator(".project-label")).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 850 });
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", textSize: "largest" })));
  await page.reload();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await readable(badge);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await capture(page, "schedule-project-night-320");
  await long.click();
  const full = page.locator("#plans article .plan-summary .project-label");
  await expect(full).toHaveText(longName);
  expect(await full.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.goto("/app#schedules");
  await page.getByRole("button", { name: "カレンダー表示" }).click();
  const tomorrow = new Date(Date.now() + (9 + 24) * 3600000).toISOString().slice(0, 10);
  await page.locator('[data-cal-zoom="day"]').click();
  await page.locator('[data-cal-shift="1"]').click();
  await expect(page.locator(`.sched-cal-week-day[data-date="${tomorrow}"]`)).toHaveAttribute("aria-pressed", "true");
  const event = page.locator(".sched-cal-event", { hasText: withProject });
  await expect(event.locator(".project-label img")).toBeVisible();
  await expect(event.locator(".project-label")).toHaveText(name);
  for (const part of [".sched-cal-event__assignee", ".project-label"]) {
    expect(await event.locator(part).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  const stock = page.locator(".sched-cal-event", { hasText: "商品の在庫を集計" });
  const label = stock.locator(".project-label");
  await expect(label).toHaveText(longName);
  await expect(label).toHaveCSS("text-overflow", "ellipsis");
  expect(await label.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await stock.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await capture(page, "schedule-calendar-day-dark-320");
  await seedDisplay(page, { theme: "light" });
  await page.setViewportSize({ width: 390, height: 1080 });
  await page.reload();
  await page.locator('[data-cal-zoom="day"]').click();
  await page.locator('[data-cal-shift="1"]').click();
  await page.locator('[data-cal-zoom="month"]').click();
  await expect(event.locator(".project-label img")).toBeVisible();
  await expect(label).toHaveText(longName);
  await capture(page, "schedule-calendar-projects-390");
});
