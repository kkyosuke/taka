import { expect, test, type Locator } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ isMobile: true, hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.225" } });

async function aboveNav(button: Locator) {
  return button.evaluate((element) => {
    element.scrollIntoView({ block: "nearest", behavior: "instant" });
    const rect = element.getBoundingClientRect();
    const nav = document.querySelector('nav[aria-label="メイン"]')!.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return rect.height >= 44 && rect.bottom <= nav.top && !!hit && element.contains(hit);
  });
}

test("スマホTodoでカードより先に位置だけを表示し、下部ナビが返信の操作を覆わない", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "todo-mobile-queue-controls@example.test");
  const agent = await registerAgent(page, "モバイル操作確認");
  const api = agentClient(page, agent.token);
  const history = await api("", { title: "返信したタスクの履歴" }, 201);
  await api("/" + history.id + "/claim", { assignedOnly: false });
  const prior = await api("/" + history.id + "/questions", { version: 1, message: "前回の返信" });
  const sent = await page.request.post("/api/tasks/" + history.id + "/replies", {
    headers: { origin: new URL(page.url()).origin },
    data: { version: 2, questionId: prior.latestEventId, message: "返信済みの本文" },
  });
  expect(sent.ok()).toBe(true);
  for (const n of [1, 2, 3]) {
    const task = await api("", { title: "カード " + n }, 201);
    await api("/" + task.id + "/claim", { assignedOnly: false });
    await api("/" + task.id + "/questions", {
      version: 1,
      message: "確認したい内容が複数あります。末尾の操作まで確認してください。\n\n".repeat(14),
    });
  }
  await page.reload();
  const nav = page.locator('nav[aria-label="メイン"]');
  const historyButton = page.locator("#reply-history");
  const position = page.locator("#position");
  const cards = page.locator("#cards");
  const deck = cards.locator(".deck:not(.outgoing)");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 780 });
    await page.evaluate(() => scrollTo(0, 0));
    await expect(position).toHaveText("1 / 3");
    await expect(position).toHaveAttribute("aria-label", "返信待ち 3件中 1件目");
    await expect(historyButton).toBeHidden();
    await expect(page.getByRole("button", { name: /返信済み/ })).toHaveCount(0);
    const [queue, card] = await Promise.all([
      page.locator(".deck-tools").boundingBox(), deck.boundingBox(),
    ]);
    expect(queue!.y + queue!.height).toBeLessThanOrEqual(card!.y);
    expect(queue!.y + queue!.height).toBeLessThan(195);
  }
  await page.setViewportSize({ width: 1280, height: 850 });
  await expect(page.locator(".deck-tools")).toBeHidden();
  const desktopHistory = page.getByRole("button", { name: "返信済み 1", exact: true });
  await expect(desktopHistory).toBeVisible();
  await expect(cards.locator(":scope > .card")).toHaveCount(3);
  await desktopHistory.click();
  await expect(cards).toContainText("返信済みの本文");

  // An answered desktop tab is never exposed or stranded on mobile.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(cards).not.toContainText("返信済みの本文");
  await expect(historyButton).toBeHidden();
  await expect(desktopHistory).toBeHidden();
  await expect(position).toHaveText("1 / 3");
  const first = await deck.getByRole("heading", { level: 1 }).textContent();
  const reply = deck.getByRole("textbox");
  const skip = deck.getByRole("button", { name: "スキップ" });
  const send = deck.getByRole("button", { name: "送信" });
  await deck.getByRole("button", { name: "全文を表示" }).click();
  await reply.fill("スキップでも残る下書き");
  // Chromium emulates a WebView that resizes its actual layout viewport.
  await page.setViewportSize({ width: 390, height: 510 });
  await expect(nav).toBeHidden();
  await expect(reply).toBeFocused();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingBlockEnd)).toBe("auto");
  await expect.poll(() => send.evaluate((button) =>
    Math.round((visualViewport?.height ?? innerHeight) - button.getBoundingClientRect().bottom),
  )).toBe(8);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav).toBeVisible();
  await reply.blur();
  // Reproduce a normal scroll position where the fixed nav covers the buttons.
  await skip.evaluate((button) => scrollBy({
    top: button.getBoundingClientRect().bottom - (innerHeight - 8), behavior: "instant",
  }));
  expect((await skip.boundingBox())!.y + (await skip.boundingBox())!.height)
    .toBeGreaterThan((await nav.boundingBox())!.y);
  expect(await aboveNav(skip)).toBe(true);
  expect(await aboveNav(send)).toBe(true);
  await skip.tap();
  await expect(deck.getByRole("heading", { level: 1 })).not.toHaveText(first!);
  await expect(position).toHaveText("1 / 3");
  await reply.fill("ここから送信します");
  await reply.blur();
  expect(await aboveNav(send)).toBe(true);
  await send.tap();
  await expect(position).toHaveText("1 / 2");
  await expect(nav).toBeVisible();
});
