import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.116" } });

test("依存関係を段階別に確認し、実際の先行完了が反映される", async ({ page }) => {
  await login(page, "dependency-view@example.test");
  const agent = await registerAgent(page, "依存関係テスト");
  const api = agentClient(page, agent.token);
  const headers = { origin: new URL(page.url()).origin };
  // Keep this fixture out of the shared notification dispatch test.
  expect((await page.request.patch("/api/tasks/notifications", {
    headers, data: { topic: "completion", enabled: false },
  })).status()).toBe(200);

  const design = await api("", { title: "仕様を確定 <img src=x>" }, 201);
  const review = await api("", { title: "仕様をレビュー", dependencyIds: [design.id] }, 201);
  const publish = await api("", { title: "公開準備", dependencyIds: [review.id] }, 201);
  const cancelled = await api("", { title: "中止した調査" }, 201);
  await api("", { title: "調査結果から整理", dependencyIds: [cancelled.id] }, 201);
  expect((await page.request.post("/api/tasks/" + cancelled.id + "/cancel", {
    headers, data: { version: 0 },
  })).status()).toBe(200);
  const hidden = await api("", { title: "一覧外の前提" }, 201);
  await api("", { title: "非表示の前提に依存", dependencyIds: [hidden.id] }, 201);
  // Simulate a prerequisite filtered from the board snapshot without inventing
  // details about why it is absent. The server's blockedBy is left intact.
  await page.route("**/api/tasks/board", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: { ...data, tasks: data.tasks.filter((task: { id: string }) => task.id !== hidden.id) },
    });
  });

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/?dependency-view=1#tasks");
  await page.getByRole("link", { name: "依存関係", exact: true }).click();
  const view = page.getByRole("region", { name: "タスクの依存関係" });
  await expect(view.getByRole("heading", { name: "タスクの依存関係" })).toBeFocused();
  await expect(view.locator(".dependency-stats")).toContainText("関連タスク6件");
  await expect(view.locator(".dependency-stats")).toContainText("依存関係4件");
  await expect(view.locator(".dependency-stats")).toContainText("先行待ち4件");
  const stage2 = view.getByRole("region", { name: "段階 2" });
  const stage3 = view.getByRole("region", { name: "段階 3" });
  await expect(stage2.getByRole("link", { name: /仕様を確定 <img src=x>.*完了待ち/ })).toBeVisible();
  await expect(stage2.locator("img[src=x]")).toHaveCount(0);
  await expect(stage2.getByRole("link", { name: /中止した調査.*中止.*完了待ち/ })).toBeVisible();
  await expect(stage2.getByText("一覧に表示されない先行タスク")).toBeVisible();
  await expect(view.getByText("一覧外の前提")).toHaveCount(0);
  await expect(stage3.getByRole("link", { name: /公開準備/ })).toHaveAttribute("href", "#dependencies/" + publish.id);
  const reviewFlow = stage2.locator(".dependency-flow").filter({
    has: page.locator(".dependency-output").getByRole("link", { name: /仕様をレビュー/ }),
  });
  let sides = await Promise.all([
    reviewFlow.locator(".dependency-prerequisites").boundingBox(),
    reviewFlow.locator(".dependency-output").boundingBox(),
  ]);
  expect(sides[0]!.x).toBeLessThan(sides[1]!.x);

  await stage3.getByRole("link", { name: /公開準備/ }).click();
  const detail = page.locator("#w02");
  await expect(detail.getByRole("heading", { name: "公開準備" })).toBeVisible();
  await detail.getByRole("button", { name: "依存関係に戻る" }).click();
  await expect(view).toBeVisible();
  await expect(page).toHaveURL(/#dependencies$/);

  await api("/" + review.id + "/claim", {}, 409);
  await api("/" + design.id + "/claim", {});
  await api("/" + design.id + "/complete", { version: 1, message: "完了" });
  await page.reload();
  await expect(view.locator(".dependency-stats")).toContainText("先行待ち3件");
  await expect(stage2.getByRole("link", { name: /仕様をレビュー.*先行条件を満たしています/ })).toBeVisible();
  await view.getByRole("button", { name: "先行待ちのみ" }).click();
  await expect(view.getByRole("button", { name: "先行待ちのみ" })).toHaveAttribute("aria-pressed", "true");
  await expect(stage2.getByRole("link", { name: /仕様を確定/ })).toHaveCount(0);
  await expect(stage3.getByRole("link", { name: /公開準備/ })).toBeVisible();
  await view.getByRole("button", { name: "先行待ちのみ" }).click();

  await page.setViewportSize({ width: 320, height: 780 });
  sides = await Promise.all([
    reviewFlow.locator(".dependency-prerequisites").boundingBox(),
    reviewFlow.locator(".dependency-output").boundingBox(),
  ]);
  expect(sides[0]!.y).toBeLessThan(sides[1]!.y);
  expect(sides[1]!.x + sides[1]!.width).toBeLessThanOrEqual(320);
});

test("操作デモでも依存関係をキーボードで確認できる", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/demo/preview.html#tasks");
  const shortcut = page.getByRole("link", { name: "依存関係", exact: true });
  await shortcut.focus();
  await page.keyboard.press("Enter");
  const heading = page.getByRole("heading", { name: "タスクの依存関係" });
  await expect(heading).toBeFocused();
  const stage = page.getByRole("region", { name: "段階 2" });
  await expect(stage.getByRole("link", { name: /週次レポートの集計.*完了/ })).toBeVisible();
  await expect(stage.getByRole("link", { name: /API の稼働チェック.*先行待ち/ })).toBeVisible();
  await page.getByRole("link", { name: "タスク一覧へ" }).click();
  await expect(page).toHaveURL(/#tasks$/);
});

test("一覧の依存関係と依頼をスマホの同じ行から操作できる", async ({ page }) => {
  await login(page, "task-list-actions@example.test");
  await page.goto("/#tasks");
  const dependency = page.getByRole("link", { name: "依存関係", exact: true });
  const request = page.getByRole("button", { name: "依頼する", exact: true });
  const editor = page.locator("#request-editor");
  const search = page.getByRole("searchbox", { name: "タスクを検索" });
  const navigation = page.getByRole("navigation").getByRole("link", { name: "タスク一覧" });
  await expect(request).toBeEnabled();

  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(search).toBeVisible();
    await expect(navigation).toHaveAttribute("aria-current", "page");
    const graph = (await dependency.boundingBox())!;
    const create = (await request.boundingBox())!;
    expect(graph.height).toBeGreaterThanOrEqual(44);
    expect(create.height).toBeGreaterThanOrEqual(44);
    if (width <= 390) {
      expect(graph.y).toBeCloseTo(create.y);
      expect(create.x + create.width).toBeLessThanOrEqual(graph.x);
    } else {
      expect(graph.y).toBeGreaterThanOrEqual(create.y + create.height);
    }
    for (const action of [graph, create]) {
      expect(action.x).toBeGreaterThanOrEqual(0);
      expect(action.x + action.width).toBeLessThanOrEqual(width);
      expect(action.y + action.height).toBeLessThan((await search.boundingBox())!.y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    await dependency.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "タスクの依存関係" })).toBeFocused();
    await page.getByRole("link", { name: "タスク一覧へ" }).click();
    await expect(page).toHaveURL(/#tasks$/);
    await request.focus();
    await page.keyboard.press("Enter");
    await expect(editor).toBeVisible();
    await editor.getByRole("button", { name: "キャンセル" }).click();
    await expect(request).toBeFocused();
  }
});
