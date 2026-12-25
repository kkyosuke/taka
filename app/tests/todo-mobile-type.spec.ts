import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.232" }, hasTouch: true, reducedMotion: "reduce" });

test("スマホではカードの見出しと質問だけを縮め、入力と操作の大きさを保つ", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 835 });
  await login(page, "mobile-todo-type@example.test");
  const origin = new URL(page.url()).origin;
  expect((await page.request.patch("/api/tasks/notifications", {
    headers: { origin },
    data: { topic: "question", enabled: false },
  })).ok()).toBe(true);
  const agent = await registerAgent(page, "画面レビュー係");
  const api = agentClient(page, agent.token);
  const { id } = await api("", { title: "ダッシュボードの表示を確認" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  await api("/" + id + "/questions", {
    version: 1,
    message: "ダッシュボードの集計に、今週と先週のデータを並べました。\n数字の並びが分かりやすいか、スマホとPCで確認してください。\n見出しを直したい場合は、気になる箇所を一つ教えてください。\n\n例：最初に表示される数値の説明を短くする。",
  });
  await page.reload();

  const card = page.locator("#page-todo #cards .deck .card");
  const title = card.getByRole("heading", { name: "ダッシュボードの表示を確認" });
  const excerpt = card.locator(".todo-question-excerpt");
  const question = card.locator("[data-todo-question]");
  const input = card.getByRole("textbox");
  const toggle = card.getByRole("button", { name: /全文を表示|閉じる/ });
  const font = (element: typeof title) => element.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 835 });
    await expect(excerpt).toBeVisible();
    expect(await font(title)).toBeLessThanOrEqual(19);
    const previewSize = await font(excerpt);
    expect(previewSize).toBeGreaterThanOrEqual(15);
    expect(previewSize).toBeLessThanOrEqual(16);
    expect(await font(input)).toBe(16);
    for (const button of [toggle, card.getByRole("button", { name: "スキップ" }), card.getByRole("button", { name: "送信" })]) {
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    if (width === 320) {
      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({ path: test.info().outputPath("todo-type-320.png"), animations: "disabled" });
    }
    await toggle.tap();
    await expect(question).toBeVisible();
    expect(await font(question)).toBe(previewSize);
    expect(await font(input)).toBe(16);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 390) {
      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({ path: test.info().outputPath("todo-type-390.png"), animations: "disabled" });
    }
    await toggle.tap();
    await expect(excerpt).toBeVisible();
  }

  const tabs = page.locator("header nav a:visible");
  expect(await tabs.count()).toBe(5);
  const highlightColor = (element: typeof title) =>
    element.evaluate((node) => getComputedStyle(node).getPropertyValue("-webkit-tap-highlight-color"));
  for (const tab of await tabs.all())
    expect(await highlightColor(tab)).toBe("rgba(0, 0, 0, 0)");
  expect(await highlightColor(page.locator("#profile"))).toBe("rgba(0, 0, 0, 0)");

  const schedule = page.locator("header nav").getByRole("link", { name: "定期タスク" });
  await page.keyboard.press("Tab");
  await schedule.focus();
  expect(await schedule.evaluate((node) => node.matches(":focus-visible") &&
    getComputedStyle(node).outlineStyle !== "none")).toBe(true);
  await schedule.tap();
  await expect(schedule).toHaveAttribute("aria-current", "page");
  await expect(page.locator("#page-schedules")).toBeVisible();
  expect(await page.locator("header nav").evaluate(el => {
    const marker = getComputedStyle(el, "::before");
    return [marker.height, marker.visibility];
  })).toEqual(["3px", "visible"]);
  await page.locator("header nav").getByRole("link", { name: "Todo" }).tap();

  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await highlightColor(schedule)).not.toBe("rgba(0, 0, 0, 0)");
  const desktop = page.locator("#page-todo #cards > .card");
  await expect(desktop.getByRole("link", { name: /ダッシュボードの表示を確認/ })).toBeVisible();
  expect(await font(desktop.locator(".question"))).toBe(16);
  await expect(page.locator("#page-todo #cards .deck")).toHaveCount(0);
});
