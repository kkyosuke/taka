import { test, expect } from "@playwright/test";
import { setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";
import { agentClient, login, registerAgent } from "./task-client";

test("担当を指定した依頼でタグが折り返しても、本文と編集ボタンが重ならない", async ({ page }) => {
  const { agent, origin } = await setup(page, "detail-spacing");
  const headers = { origin };
  const text = "アプリの起動時に表示するイラストを季節ごとに切り替えられますか？";
  const created = await page.request.post("/api/tasks/requests", {
    headers, data: {
      title: "アプリ起動時のスプラッシュ画面をカスタマイズする",
      description: text, requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const task = await created.json();
  const assigned = await page.request.patch("/api/tasks/" + task.id + "/assignment", {
    headers, data: { agentId: agent.id, assignmentVersion: task.assignmentVersion },
  });
  expect(assigned.ok()).toBe(true);
  await page.clock.setFixedTime(new Date(2026, 11, 19, 16, 22));
  await page.goto("/app?spacing#tasks/" + task.id);
  const detail = page.locator("#w02");
  const edit = detail.getByRole("button", { name: "依頼を編集" });
  await expect(edit).toBeVisible();
  await expect(edit).toHaveAttribute("title", "依頼を編集");
  await expect(edit).toHaveText("");
  await expect(edit.locator("svg")).toBeVisible();
  await expect(edit).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(detail.locator(".w-text")).toHaveText(text);
  await expect(detail).toContainText("引き受け待ち");
  await expect(detail.locator(".w-context .tag")).toHaveText("未着手");
  await expect(detail.locator(".attachment-status")).toContainText("ありません");
  for (const width of [390, 320, 430, 800, 820, 1280]) {
    await page.setViewportSize({ width, height: 884 });
    if ([320, 390, 1280].includes(width)) await capture(page, "detail-" + width);
    const gaps = await detail.evaluate(el => {
      const bounds = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
      const button = bounds("#edit-request");
      const caption = bounds(".w-caption h2");
      const tags = bounds(".detail-labels");
      const body = bounds(".w-text");
      const summary = bounds(".w-summary");
      return {
        heading: button.left - caption.right,
        tags: tags.top - body.bottom,
        text: body.top - button.bottom,
        height: button.height,
        contained: [...el.querySelectorAll(".plan-label, .wait-hint")].every(label => {
          const rect = label.getBoundingClientRect();
          return rect.left >= summary.left && rect.right <= summary.right;
        }),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect.soft(gaps.heading, width + "px 見出しとの余白").toBeGreaterThanOrEqual(8);
    expect.soft(gaps.tags, width + "px タグとの余白").toBeGreaterThanOrEqual(8);
    expect.soft(gaps.text, width + "px 本文との余白").toBeGreaterThanOrEqual(8);
    expect.soft(gaps.height).toBeGreaterThanOrEqual(44);
    expect.soft(gaps.contained, width + "px タグのはみ出し").toBe(true);
    expect.soft(gaps.overflow).toBeLessThanOrEqual(0);
    if (width > 800) {
      const feed = await detail.locator(".w-feed").boundingBox();
      const actions = await detail.locator(".task-actions").boundingBox();
      expect(actions!.x).toBeCloseTo(feed!.x);
      expect(actions!.y - feed!.y - feed!.height).toBeCloseTo(12);
    }
  }
  await page.setViewportSize({ width: 390, height: 884 });
  await page.clock.setFixedTime(new Date(2026, 11, 19, 20));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await expect(detail.locator(".attachment-status")).toBeHidden();
  await expect(edit).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const panel = await detail.locator(".w-info").evaluate(el => getComputedStyle(el).backgroundColor);
  await expect(detail.locator(".detail-action-card")).toHaveCSS("background-color", panel);
  await expect(detail.locator(".w-task-code")).toHaveCSS("color", "rgb(191, 209, 237)");
  await capture(page, "detail-night");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(detail.locator(".attachment-choose")).toBeInViewport({ ratio: 1 });
  await capture(page, "detail-actions");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewportSize({ width: 320, height: 760 });
  await edit.click();
  const editor = page.locator("#request-editor");
  await expect(editor).toBeVisible();
  await editor.getByLabel("作業内容").fill("起動中に表示するイラストを確認してください。");
  await editor.getByRole("button", { name: "変更を保存" }).click();
  await expect(detail.locator(".w-text")).toHaveText("起動中に表示するイラストを確認してください。");
});

test("複数のタグと長い担当名を表示し、着手後は編集ボタンを外す", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.247" });
  await login(page, "detail-labels@example.test");
  const agent = await registerAgent(page, "モバイルサイトの表示確認を担当するデザインアシスタント");
  const api = agentClient(page, agent.token);
  const headers = { origin: new URL(page.url()).origin };
  const settings = await page.request.patch("/api/tasks/notifications", {
    headers, data: { topic: "question", enabled: false },
  });
  expect(settings.ok()).toBe(true);
  const created = await page.request.post("/api/tasks/requests", {
    headers,
    data: {
      requestId: crypto.randomUUID(), title: "新しいトップページの公開準備",
      description: "スマホでの表示を確認し、修正点を報告してください。",
      priority: "high", dueOn: "2026-01-01", assignedAgentId: agent.id,
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/app?tags#tasks/" + id);
  const detail = page.locator("#w02");
  await expect(detail.locator(".detail-labels .plan-label")).toHaveCount(3);
  await expect(detail.locator(".wait-hint")).toContainText("次の巡回");
  await expect(detail.locator(".assignment-button")).toContainText("デザインアシスタント");
  const labels = detail.locator(".detail-labels .plan-label");
  const first = await labels.first().boundingBox();
  const last = await labels.last().boundingBox();
  expect(last!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await capture(page, "detail-tags");
  await api("/" + id + "/claim", { assignedOnly: false });
  await api("/" + id + "/questions", { version: 1, message: "トップページの新しい画像を公開してよいですか？" });
  await page.setViewportSize({ width: 390, height: 884 });
  await page.clock.setFixedTime(new Date(2026, 11, 19, 21));
  await page.reload();
  await expect(detail.locator("#detail-current-question")).toBeVisible();
  await expect(detail.locator("#edit-request")).toHaveCount(0);
  await expect(detail.locator(".w-heading")).toHaveCSS("color", "rgb(240, 245, 255)");
  await expect(detail.locator(".w-author").first()).toHaveCSS("color", "rgb(240, 245, 255)");
  await capture(page, "detail-question");
  await detail.locator(".detail-question-jump").click();
  await expect(detail.locator("#detail-current-question")).toBeFocused();
  await capture(page, "detail-chat");
});

test("題名だけの依頼は繰り返さず、同じ内容がリンクの場合はリンクを残す", async ({ page }) => {
  const { agent, origin } = await setup(page, "detail-compact");
  const headers = { origin };
  const detail = page.locator("#w02");
  await page.clock.setFixedTime(new Date(2026, 11, 19, 16, 22));
  for (const [quickText, assignedAgentId] of [
    ["TAKAを起動したときのスプラッシュ画面は変更できますか？", agent.id],
    ["来月の予定を確認してください", undefined],
    ["https://example.test/landing", agent.id],
  ] as const) {
    const created = await page.request.post("/api/tasks/requests", {
      headers, data: { quickText, autoAssign: false, assignedAgentId, requestId: crypto.randomUUID() },
    });
    expect(created.status()).toBe(201);
    const task = await created.json();
    await page.goto("/app?compact=" + task.id + "#tasks/" + task.id);
    await expect(page.locator("#w-title")).toHaveText(quickText);
    await expect(detail.locator(".attachment-status")).toContainText("ありません");
    if (quickText.startsWith("https")) {
      await expect(detail.getByRole("link", {name:quickText})).toHaveAttribute("href", quickText);
      continue;
    }
    await expect(detail.getByText(quickText, {exact:true})).toHaveCount(1);
    const edit = detail.getByRole("button", {name:"依頼を編集"});
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(detail.locator(".detail-labels")).toBeVisible();
      const labels = await detail.locator(".detail-labels").boundingBox();
      const pencil = await edit.boundingBox();
      expect(pencil!.x - labels!.x - labels!.width).toBeGreaterThanOrEqual(8);
      expect(pencil!.width).toBeGreaterThanOrEqual(44);
      expect(pencil!.height).toBeGreaterThanOrEqual(44);
      await capture(page, (assignedAgentId ? "compact-" : "unassigned-") + width);
    }
    await edit.press("Enter");
    await expect(page.locator("#request-editor").getByLabel("作業内容")).toHaveValue(quickText);
    await page.keyboard.press("Escape");
  }
});

test("一覧から詳細を開くと統一スケルトンで履歴を待ち、通信後は題名の位置が変わらない", async ({ page }) => {
  const { api } = await setup(page, "detail-loading-skeleton");
  const title = "新しい会場の案内を準備";
  const { id } = await api("", { title }, 201);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setDarkMode(page);
  await page.goto("/app?detail-loading#tasks");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/" + id, async route => {
    await gate;
    await route.continue();
  });
  const loader = page.locator("#w02 .detail-loading");
  const heading = page.locator("#w-title");
  let before;
  try {
    await page.locator("#list .task-list-detail").filter({ hasText: title }).first().click();
    await expect(loader).toHaveAttribute("role", "status", { timeout: 2500 });
    await expect(loader).toHaveAttribute("aria-busy", "true");
    await expect(loader).toContainText("履歴を読み込んでいます");
    await expect(loader.locator(".taka-sk-detail .w-info")).toBeVisible();
    await expect(loader.locator(".taka-sk-detail .w-feed")).toBeVisible();
    await expect(loader.locator("button, a, input, textarea, [tabindex]")).toHaveCount(0);
    const bar = loader.locator(".taka-sk").first();
    expect(await bar.evaluate(el => getComputedStyle(el, "::after").animationName)).toBe("taka-skeleton-shimmer");
    await expect(heading).toHaveText(title);
    await expect(page.locator("#w02 .w-return")).toBeEnabled();
    before = await heading.boundingBox();
    await capture(page, "detail-loading-390", "allow");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await bar.evaluate(el => getComputedStyle(el, "::after").animationName)).toBe("none");
  } finally { release(); }
  await expect(page.locator("#w02 .w-summary")).toBeVisible();
  await expect(loader).toHaveCount(0);
  expect(await heading.boundingBox()).toEqual(before);
});

test("当日が期限のタスクを詳細画面で開くと PC・スマホともに「今日が期限」の強調ラベルを表示し、CLS が発生しない", async ({ page }) => {
  const { origin } = await setup(page, "detail-due-today");
  const headers = { origin };
  const boardRes = await page.request.get("/api/tasks/board", { headers });
  expect(boardRes.ok()).toBe(true);
  const { today } = (await boardRes.json()) as { today: string };
  expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const created = await page.request.post("/api/tasks/requests", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      title: "検証用：当日締切の資料確認",
      description: "架空データによる詳細画面の当日締切ラベル表示とレイアウト安定性の確認です。",
      priority: "high",
      dueOn: today,
    },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };

  await page.addInitScript(() => {
    const entries: Array<{ value: number; hadRecentInput: boolean }> = [];
    Object.defineProperty(window, "__takaDetailCls", { value: entries, configurable: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as unknown as { value: number; hadRecentInput: boolean };
        entries.push({ value: shift.value, hadRecentInput: shift.hadRecentInput });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });

  await page.setViewportSize({ width: 1280, height: 840 });
  await page.goto("/app?due-today#tasks/" + id);
  const detail = page.locator("#w02");
  const todayBadge = detail.locator(".detail-labels .plan-label.deadline.today");
  const expectedText = `今日が期限 ${today.replaceAll("-", "/")}`;
  await expect(todayBadge).toBeVisible();
  await expect(todayBadge).toHaveText(expectedText);

  const cls = await page.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const entries =
      (window as unknown as { __takaDetailCls?: Array<{ value: number; hadRecentInput: boolean }> })
        .__takaDetailCls ?? [];
    return entries.filter((e) => !e.hadRecentInput).reduce((sum, e) => sum + e.value, 0);
  });
  expect(cls).toBeLessThan(0.001);

  if (process.env.CAPTURE_FRONTEND_ROUND2_EVIDENCE === "1") {
    await page.screenshot({
      path: "../docs/pr-evidence/frontend-round2-fixes/detail-due-today-desktop-1280.png",
    });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(todayBadge).toBeVisible();
  await expect(todayBadge).toHaveText(expectedText);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  if (process.env.CAPTURE_FRONTEND_ROUND2_EVIDENCE === "1") {
    await page.screenshot({
      path: "../docs/pr-evidence/frontend-round2-fixes/detail-due-today-mobile-390.png",
    });
  }
});
