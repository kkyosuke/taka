import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.65" } });

test("担当タスクは件数だけ表示し、開閉とフォーカスを更新後も維持する", async ({
  page,
}) => {
  await login(page, "agent-disclosure@example.test");
  // Keep this UI fixture's question out of the later notification test's batch.
  const preference = await page.request.patch("/api/tasks/notifications", {
    headers: { origin: new URL(page.url()).origin },
    data: { topic: "question", enabled: false },
  });
  expect(preference.ok()).toBe(true);
  const active = await registerAgent(page, '担当 AI "A"');
  const quiet = await registerAgent(page, "待機 AI");
  const api = agentClient(page, active.token);
  const first = await api("", { title: "確認が必要なタスク" }, 201);
  await api("/" + first.id + "/claim", {});
  await api("/" + first.id + "/questions", {
    version: 1,
    message: "確認をお願いします",
  });

  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/#agents");
  await page.reload();
  const card = page.locator(`a[href="#mcp/${active.id}"]`);
  const empty = page.locator(`a[href="#mcp/${quiet.id}"]`);
  const details = page.locator(`[data-agent-work="${active.id}"]`);
  const summary = details.locator("summary");
  const task = page.getByRole("link", { name: /確認が必要なタスク.*返信待ち/ });
  await expect(card).toContainText('担当 AI "A"');
  await expect(empty).toContainText("待機 AI");
  await expect(empty).toContainText("担当巡回 未確認");
  await expect(empty).not.toContainText(/進行中 0|確認待ち 0/);
  await expect(page.locator(`[data-agent-work="${quiet.id}"]`)).toHaveCount(0);
  await expect(page.locator(".s-agent-tasks")).toHaveCount(1);
  await expect(summary).toHaveAccessibleName(/担当 AI "A".*進行中 0・確認待ち 1/);
  await expect(task).toBeHidden();
  await card.focus();
  await page.keyboard.press("Tab");
  await expect(summary).toBeFocused();
  await page.keyboard.press("Space");
  await expect(task).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(task).toBeFocused();

  const second = await api("", { title: "進行中の追加タスク" }, 201);
  await api("/" + second.id + "/claim", {});
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(summary).toContainText("進行中 1・確認待ち 1");
  await expect(page.getByRole("link", { name: /進行中の追加タスク/ })).toBeVisible();
  await expect(task).toBeFocused();

  await summary.press("Enter");
  await expect(task).toBeHidden();
  await summary.press("Enter");
  await task.click();
  await expect(page.locator("#w02")).toContainText("確認をお願いします");
  await page.goto("/#agents");
  await card.click();
  await expect(page.getByRole("heading", { name: "MCP接続設定" })).toBeVisible();
});

test("接続ガイドはホバー・押下で行全体を塗らず、キーボードで開ける", async ({
  page,
}) => {
  await login(page, "agent-guide@example.test");
  await page.setViewportSize({ width: 1200, height: 720 });
  await page.goto("/#agents");
  const guide = page.getByRole("link", { name: "プラグインの接続ガイド" });
  await expect(guide).toBeVisible();
  const background = await guide.evaluate((link) => getComputedStyle(link).backgroundColor);
  await guide.hover();
  await expect(guide).toHaveCSS("background-color", background);
  await expect(guide.locator("strong")).toHaveCSS("text-decoration-line", "underline");
  await page.mouse.down();
  await expect(guide).toHaveCSS("background-color", background);
  await page.mouse.move(1, 1);
  await page.mouse.up();

  await page.getByRole("button", { name: "エージェントを追加" }).focus();
  await page.keyboard.press("Tab");
  await expect(guide).toBeFocused();
  await expect(guide).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\?view=plugins#plugins$/);
});
