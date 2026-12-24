import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.126" } });

test("一覧で未返信とAIの再開待ちが分かれ、回答・再開・再質問に追従する", async ({ page }) => {
  await page.setViewportSize({ width: 1256, height: 820 });
  await login(page, "board-review-waits@example.test");
  // Keep this synthetic board out of the shared notification-dispatch fixture.
  const quiet = await page.request.patch("/api/tasks/notifications", {
    headers: { origin: new URL(page.url()).origin },
    data: { topic: "question", enabled: false },
  });
  expect(quiet.ok()).toBe(true);
  const agent = await registerAgent(page, "確認状態のテスト AI");
  const api = agentClient(page, agent.token);
  const first = await api("", { title: "人への初回確認" }, 201);
  const second = await api("", { title: "返信後に再確認するタスク" }, 201);
  await api("/" + first.id + "/claim", { assignedOnly: false });
  await api("/" + second.id + "/claim", { assignedOnly: false });
  // Even this wording is an actual unanswered question, not a human reply.
  await api("/" + first.id + "/questions", { version: 1, message: "「返信済み・AIの再開待ち」のラベルを確認してください。" });
  const question = await api("/" + second.id + "/questions", { version: 1, message: "初回の成果を確認してください。" });

  const filters = page.getByRole("group", { name: "状態", exact: true });
  const human = filters.getByRole("button", { name: /^確認待ち/ });
  const ai = filters.getByRole("button", { name: /^AIの再開待ち/ });
  const all = filters.getByRole("button", { name: "すべて", exact: true });
  const counts = async (waiting: number, resume: number) => {
    await expect(human.locator("b")).toHaveText(String(waiting));
    await expect(ai.locator("b")).toHaveText(String(resume));
  };
  const sync = () => page.evaluate(() =>
    (window as unknown as { takaBoard: { sync: (force: boolean) => Promise<boolean> } })
      .takaBoard.sync(true));

  await page.goto("/app#tasks");
  await page.reload();
  await counts(2, 0);
  const reply = await page.request.post("/api/tasks/" + second.id + "/replies", {
    headers: { origin: new URL(page.url()).origin },
    data: { version: 2, questionId: question.latestEventId, message: "確認しました。", reviewDecision: "approve" },
  });
  expect(reply.ok()).toBe(true);
  expect(await api("/" + second.id)).toMatchObject({ status: "waiting_for_input", latestKind: "reply" });
  await sync();
  await counts(1, 1);

  for (const width of [320, 390, 1256]) {
    await all.click();
    await page.setViewportSize({ width, height: 820 });
    const mobile = width <= 800;
    const list = page.locator(mobile ? "#list" : "#board");
    const firstLink = list.getByRole("link", { name: "人への初回確認", exact: true });
    const secondLink = list.getByRole("link", { name: "返信後に再確認するタスク", exact: true });
    await expect(firstLink).toBeVisible();
    await expect(secondLink).toBeVisible();
    if (mobile) {
      const firstBadge = list.locator("article").filter({ has: page.getByRole("link", { name: "人への初回確認", exact: true }) }).locator(".tag").first();
      const secondBadge = list.locator("article").filter({ has: page.getByRole("link", { name: "返信後に再確認するタスク", exact: true }) }).locator(".tag").first();
      await expect(firstBadge).toHaveText("確認待ち");
      await expect(secondBadge).toHaveText("AIの再開待ち");
      await expect(list.getByRole("region", { name: /^確認待ち/ })).toContainText("人への初回確認");
      await expect(list.getByRole("region", { name: /^AIの再開待ち/ })).toContainText("返信後に再確認するタスク");
      await expect(filters).toBeHidden();
      expect(await firstBadge.evaluate((node) => getComputedStyle(node).backgroundColor))
        .not.toBe(await secondBadge.evaluate((node) => getComputedStyle(node).backgroundColor));
    } else {
      const humanLane = list.locator('[data-board-stage="2"]');
      const aiLane = list.locator('[data-board-stage="ai-resume"]');
      await expect(humanLane.getByRole("heading", { name: /確認待ち\s*1/ })).toBeVisible();
      await expect(humanLane.getByRole("link", { name: "返信後に再確認するタスク" })).toHaveCount(0);
      await expect(aiLane.getByRole("heading", { name: /AIの再開待ち\s*1/ })).toBeVisible();
      await expect(aiLane.getByRole("link", { name: "返信後に再確認するタスク" })).toBeVisible();
      expect((await aiLane.boundingBox())!.width).toBeCloseTo((await list.boundingBox())!.width, 0);
      expect((await aiLane.boundingBox())!.y).toBeGreaterThan((await humanLane.boundingBox())!.y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (mobile) {
      await page.setViewportSize({ width: 1256, height: 820 });
      continue;
    }
    expect((await human.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await ai.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await human.focus();
    await page.keyboard.press("Enter");
    await expect(firstLink).toBeVisible();
    await expect(secondLink).toHaveCount(0);
    await page.keyboard.press("Tab");
    await expect(ai).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(ai).toHaveAttribute("aria-pressed", "true");
    await expect(firstLink).toHaveCount(0);
    await expect(secondLink).toBeVisible();
  }

  const search = page.getByRole("searchbox", { name: "タスクを検索" });
  await search.fill("返信後に再確認する");
  await counts(0, 1);
  await search.clear();
  await counts(1, 1);
  await api("/" + second.id + "/resume", { version: 3, message: "回答を読んで再開しました。" });
  await sync();
  await counts(1, 0);
  await expect(ai).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#board").getByText("該当するタスクはありません")).toBeVisible();
  await filters.getByRole("button", { name: "進行中", exact: true }).click();
  await expect(page.locator("#board").getByRole("link", { name: "返信後に再確認するタスク" })).toBeVisible();

  await api("/" + second.id + "/questions", { version: 4, message: "新しい成果について質問です。" });
  await sync();
  await counts(2, 0);
  await human.click();
  await expect(page.locator("#board").getByRole("link", { name: "返信後に再確認するタスク" })).toBeVisible();
  await all.click();
  await expect(page.locator('#board [data-board-stage="ai-resume"]')).toHaveCount(0);
});
