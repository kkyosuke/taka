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
  const candidates = view.getByRole("region", { name: "今進められる先行タスク" });
  await expect(candidates.getByRole("link")).toHaveCount(1);
  const readyDesign = candidates.getByRole("link", { name: /仕様を確定.*先行待ちの後続 1件/ });
  await expect(readyDesign).toHaveAttribute("href", "#dependencies/" + design.id);
  await readyDesign.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#w02").getByRole("heading", { name: /仕様を確定/ })).toBeVisible();
  await page.getByRole("button", { name: "依存関係に戻る" }).click();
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
  await expect(candidates.getByRole("link")).toHaveCount(1);
  await expect(candidates.getByRole("link", { name: /仕様をレビュー.*先行待ちの後続 1件/ })).toBeVisible();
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
  const summaryBox = (await candidates.boundingBox())!;
  expect(summaryBox.x + summaryBox.width).toBeLessThanOrEqual(320);
  expect((await candidates.getByRole("link").boundingBox())!.height).toBeGreaterThanOrEqual(44);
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

test("タスク一覧はPCで操作を残し、スマホでは依存関係だけを見出しに表示する", async ({ page }) => {
  await login(page, "task-list-actions@example.test");
  await page.goto("/#tasks");
  const dependency = page.getByRole("link", { name: "依存関係", exact: true });
  const request = page.getByRole("button", { name: "依頼する", exact: true });
  const editor = page.locator("#request-editor");
  const search = page.getByRole("searchbox", { name: "タスクを検索" });
  const navigation = page.getByRole("navigation").getByRole("link", { name: "タスク一覧" });
  const add = page.getByRole("link", { name: "タスクを追加", exact: true });

  const header = page.locator(".task-list-header");
  const title = header.getByRole("heading", { name: "タスク一覧" });
  const filters = page.locator("#page-tasks .tools");
  const globalHeader = page.locator("body > header");
  for (const width of [320, 390, 800, 801, 1256]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(search).toBeVisible();
    await expect(navigation).toHaveAttribute("aria-current", "page");
    const graph = (await dependency.boundingBox())!;
    const create = width > 800 ? await request.boundingBox() : null;
    expect(graph.height).toBeGreaterThanOrEqual(44);
    const heading = (await title.boundingBox())!;
    const local = (await header.boundingBox())!;
    const tools = (await filters.boundingBox())!;
    const global = (await globalHeader.boundingBox())!;
    const center = (box: { y: number; height: number }) => box.y + box.height / 2;
    expect(local.y).toBeGreaterThanOrEqual(global.y + global.height - 1);
    expect(tools.y - (local.y + local.height)).toBeLessThanOrEqual(12);
    expect(await globalHeader.evaluate((element) => getComputedStyle(element).position)).toBe("sticky");
    if (width > 800) {
      await expect(request).toBeEnabled();
      expect(create!.height).toBeGreaterThanOrEqual(44);
      expect(center(graph)).toBeCloseTo(center(create!), 0);
      expect(create!.x + create!.width).toBeLessThanOrEqual(graph.x);
      expect(center(heading)).toBeCloseTo(center(create!), 0);
      expect(heading.x + heading.width).toBeLessThan(create!.x);
      expect(local.height).toBeLessThanOrEqual(48);
    } else {
      expect(create).toBeNull();
      await expect(add).toBeVisible();
      expect(center(heading)).toBeCloseTo(center(graph), 0);
      expect(heading.x + heading.width).toBeLessThan(graph.x);
      expect(local.height).toBeLessThanOrEqual(48);
    }
    for (const action of create ? [graph, create] : [graph]) {
      expect(action.x).toBeGreaterThanOrEqual(0);
      expect(action.x + action.width).toBeLessThanOrEqual(width);
      expect(action.y + action.height).toBeLessThan((await search.boundingBox())!.y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    if (width > 800) {
      await request.focus();
      await page.keyboard.press("Tab");
    } else await dependency.focus();
    await expect(dependency).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "タスクの依存関係" })).toBeFocused();
    await page.getByRole("link", { name: "タスク一覧へ" }).click();
    await expect(page).toHaveURL(/#tasks$/);
    if (width > 800) {
      await request.focus();
      await page.keyboard.press("Enter");
      await expect(editor).toBeVisible();
      await editor.getByRole("button", { name: "キャンセル" }).click();
      await expect(request).toBeFocused();
    }
  }
});


test("PCでタスク一覧をスクロールしても列の状態と件数が上部に残る", async ({ page }) => {
  await login(page, "sticky-task-status@example.test");
  const agent = await registerAgent(page, "列見出しの確認 AI");
  const api = agentClient(page, agent.token);
  for (let i = 1; i <= 12; i++)
    await api("", { title: "スクロール確認 " + i }, 201);

  await page.goto("/#tasks");
  await page.reload();
  const first = page.locator("#board .column").first();
  const heading = first.getByRole("heading", { name: /未着手\s*12/ });
  const top = page.locator("body > header");
  const tools = page.locator("#page-tasks .tools");
  for (const width of [1256, 801]) {
    await page.setViewportSize({ width, height: 520 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(heading).toBeVisible();
    const before = (await heading.boundingBox())!;
    expect(before.y).toBeGreaterThan((await top.boundingBox())!.height);
    await page.evaluate(() => window.scrollTo(0, 550));
    const offsetFromTop = async () => {
      const nav = (await top.boundingBox())!;
      return Math.abs((await heading.boundingBox())!.y - (nav.y + nav.height));
    };
    await expect.poll(offsetFromTop).toBeLessThan(1);
    expect((await tools.boundingBox())!.y).toBeLessThan(0);
    await expect(heading).toHaveText(/未着手\s*12/);
    expect(await first.evaluate((lane) => {
      const rect = lane.querySelector("h2")!.getBoundingClientRect();
      return document.elementFromPoint(rect.left + 8, rect.top + 8)?.closest("h2")
        === lane.querySelector("h2");
    })).toBe(true);

    // A changed global header height must not cover the lane label.
    const bar = top.locator(".bar");
    await bar.evaluate((element: HTMLElement) => element.style.height = "86px");
    await expect.poll(offsetFromTop).toBeLessThan(1);
    await bar.evaluate((element: HTMLElement) => element.style.removeProperty("height"));
    await expect.poll(offsetFromTop).toBeLessThan(1);
  }

  await page.setViewportSize({ width: 320, height: 650 });
  await expect(heading).toBeHidden();
  await expect(page.getByRole("link", { name: /スクロール確認 1$/ })).toBeVisible();
});
