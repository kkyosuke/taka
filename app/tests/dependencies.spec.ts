import { expect, test } from "@playwright/test";
import { capture, setup, fetchUnconditional } from "./workflow";
import { seedDisplay, setDarkMode } from "./contrast";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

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
    const response = await fetchUnconditional(route);
    const data = await response.json();
    await route.fulfill({
      response,
      json: { ...data, tasks: data.tasks.filter((task: { id: string }) => task.id !== hidden.id) },
    });
  });

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/app?dependency-view=1#tasks");
  await page.getByRole("link", { name: "依存関係", exact: true }).click();
  const view = page.getByRole("region", { name: "タスクの依存関係" });
  await expect(view.getByRole("heading", { name: "タスクの依存関係" })).toBeFocused();
  await expect(view.locator(".dependency-stats")).toContainText("関連タスク6件");
  await expect(view.locator(".dependency-stats")).toContainText("依存関係4件");
  await expect(view.locator(".dependency-stats")).toContainText("先行待ち4件");
  const list = view.getByRole("region", { name: "フロー一覧" });
  await expect(list.getByRole("link")).toHaveCount(3);
  await list.getByRole("link", { name: /調査結果から整理/ }).click();
  await expect(view.locator(".df-node").filter({ hasText: "中止した調査" })).toContainText("中止");
  await expect(view.getByRole("button", { name: "完了後を見る" })).toHaveCount(0);
  await list.getByRole("link", { name: /非表示の前提に依存/ }).click();
  await expect(view.locator(".df-node").filter({ hasText: "一覧に表示されない先行タスク" })).toContainText("状態不明");
  await expect(view.getByText("一覧外の前提")).toHaveCount(0);
  await list.getByRole("link", { name: /公開準備/ }).click();
  await expect(view.locator(".df-node img")).toHaveCount(0);
  await expect(view.locator(".df-map")).toContainText("仕様を確定 <img src=x>");
  await page.goto("/app#dependencies");
  await view.getByRole("button", { name: "段階別" }).click();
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

  await api("/" + review.id + "/claim", { assignedOnly: false }, 409);
  await api("/" + design.id + "/claim", { assignedOnly: false });
  await api("/" + design.id + "/complete", { version: 1, message: "完了" });
  await page.reload();
  await expect(view.locator(".dependency-stats")).toContainText("先行待ち3件");
  await view.getByRole("button", { name: "段階別" }).click();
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
  const flowLink = page.locator(".df-list").getByRole("link", { name: /リリースノートの作成/ });
  await flowLink.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".df-node")).toHaveCount(4);
  const node = page.getByRole("button", { name: /API の稼働チェック.*先行待ち/ });
  await node.focus();
  await page.keyboard.press("Enter");
  await expect(node).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "段階別" }).click();
  const stage = page.getByRole("region", { name: "段階 2" });
  await expect(stage.getByRole("link", { name: /週次レポートの集計.*完了/ })).toBeVisible();
  await expect(stage.getByRole("link", { name: /API の稼働チェック.*先行待ち/ })).toBeVisible();
  await page.getByRole("link", { name: "タスク一覧へ" }).click();
  await expect(page).toHaveURL(/#tasks$/);
});

test("分岐と合流、試算と実タスクの分離、フロー一覧・詳細間の移動", async ({ page }) => {
  const { api } = await setup(page, "dependency-flow");
  const add = async (title: string, ...dependencyIds: string[]) =>
    (await api("", { title, dependencyIds }, 201)).id as string;
  const decision = await add("通知方法を決める");
  await api("/" + decision + "/claim", { assignedOnly: false });
  await api("/" + decision + "/questions", { version: 1, message: "メールでも通知しますか？" });
  const backend = await add("配信APIを準備する");
  const copy = await add("通知文を作る", decision);
  const guide = await add("ガイドを書く", decision);
  const send = await add("配信を実装する", decision, backend);
  const release = await add("通知機能を公開する", copy, guide, send);
  // Model a future scheduled occurrence in the existing board snapshot.
  await page.route("**/api/tasks/board", async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.tasks.find((t: { id: string }) => t.id === guide).scheduledAt = "2099-05-01T06:00:00Z";
    await route.fulfill({ response, json: data });
  });
  await seedDisplay(page, { theme: "light" });
  await page.goto("/app#dependencies");
  const view = page.locator("#page-dependencies");
  const panel = view.locator(".df-panel");
  const node = (title: string) => panel.locator(".df-node").filter({ hasText: title });
  await expect(view.locator(".df-list")).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(panel.locator(".df-node")).toHaveCount(6);
  await expect(panel.locator("svg path")).toHaveCount(7);
  await expect(panel.locator(".df-node .df-number")).toHaveText(["#1", "#2", "#3", "#4", "#5", "#6"]);
  await expect(node("通知方法を決める")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.locator(".df-context")).toContainText("メールでも通知しますか？");
  await expect(panel.locator(".df-impact")).toContainText("後続3件のうち2件");
  await expect(panel.locator('[data-path="direct"]')).toHaveCount(3);
  await expect(panel.locator('[data-path="indirect"]')).toHaveCount(3);
  await expect(panel.locator(".df-count")).toHaveText("先行待ち 4件");
  await capture(page, "dependencies-single");
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && request.url().includes("/api/tasks/")) writes.push(request.method());
  });
  await panel.getByRole("button", { name: "完了後を見る" }).click();
  await expect(panel.locator(".df-count")).toHaveText("先行待ち 4件 → 2件");
  await expect(view.locator(".dependency-stats")).toContainText("先行待ち4件");
  await expect(node("通知文を作る")).toContainText("着手可能");
  await expect(node("ガイドを書く")).toContainText("開始時刻待ち");
  await expect(node("配信を実装する")).toContainText("先行待ち 1件");
  await expect(node("通知機能を公開する")).toContainText("先行待ち 3件");
  const navTop = async () => (await page.locator("nav .home-icon").boundingBox())!.y;
  const actionsBottom = () => panel.locator(".df-actions").evaluate(el => el.getBoundingClientRect().bottom);
  await expect.poll(actionsBottom).toBeLessThanOrEqual(await navTop());
  await capture(page, "dependencies-preview");
  await node("配信を実装する").click();
  await expect(panel.locator(".df-reason")).toHaveText("完了待ち　配信APIを準備する");
  await panel.getByRole("button", { name: "現在に戻る" }).click();
  await expect(node("配信を実装する")).toContainText("先行待ち 2件");
  await expect(panel.locator(".df-count")).toHaveText("先行待ち 4件");
  expect(writes).toEqual([]);
  await api("/" + copy + "/claim", { assignedOnly: false }, 409);
  const review = await add("公開内容を確認する");
  await add("更新のお知らせを送る", review);
  await page.reload();
  await expect(view.locator(".df-item")).toHaveCount(2);
  await expect(panel).toBeHidden();
  await capture(page, "dependencies-list");
  await view.locator(".df-item").filter({ hasText: "通知機能を公開する" }).click();
  await expect(page).toHaveURL(new RegExp("#dependencies/flow/" + release + "$"));
  await expect(panel).toBeVisible();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 880 });
    const a = (await node("通知方法を決める").boundingBox())!;
    const b = (await node("通知文を作る").boundingBox())!;
    expect(width === 1280 ? a.x + a.width < b.x : a.y + a.height < b.y).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect.poll(() => panel.locator(".df-map path").first().getAttribute("d")).toBeTruthy();
    if (width === 1280) {
      const selected = view.locator('.df-item[aria-current="true"]');
      await expect(selected).toHaveCount(1);
      await expect(selected).not.toHaveCSS("box-shadow", /inset/);
    }
    if (width !== 320) await capture(page, "dependencies-" + width);
  }
  await node("配信を実装する").click();
  await panel.getByRole("link", { name: "詳細を開く" }).click();
  await expect(page.locator("#w02").getByRole("heading", { name: "配信を実装する" })).toBeVisible();
  await page.getByRole("button", { name: "依存関係に戻る" }).click();
  await expect(node("配信を実装する")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("link", { name: "詳細を開く" })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goBack();
  await expect(view.locator(".df-list")).toBeVisible();
  await setDarkMode(page);
  await page.reload();
  await view.locator(".df-item").filter({ hasText: "通知機能を公開する" }).click();
  await expect.poll(actionsBottom).toBeLessThanOrEqual(await navTop());
  await capture(page, "dependencies-night");
  await panel.getByRole("link", { name: /フロー一覧/ }).click();
  await expect(view.locator(".df-list")).toBeVisible();
});

test("タスク一覧はPCで操作を残し、スマホでは依存関係だけを見出しに表示する", async ({ page }) => {
  await loginByAPI(page.request, "task-list-actions@example.test");
  await page.goto("/app#tasks");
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
  await loginByAPI(page.request, "sticky-task-status@example.test");
  const agent = await registerAgent(page, "列見出しの確認 AI");
  const api = agentClient(page, agent.token);
  for (let i = 1; i <= 12; i++)
    await api("", { title: "スクロール確認 " + i }, 201);

  await page.goto("/app#tasks");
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
