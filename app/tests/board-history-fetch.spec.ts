import { expect, test } from "@playwright/test";
import { capture, setup, fetchUnconditional } from "./workflow";

test("会話検索を巡回更新で繰り返さず、新しい作業履歴を反映する", async ({ page }) => {
  const { api } = await setup(page, "board-history-fetch");
  async function taskWithHistory(title: string, message: string) {
    const { id } = await api("", { title }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
    await api("/" + id + "/progress", { version: 1, message });
    return id;
  }
  const first = await taskWithHistory("修正する記事", "見出しを調整しました");
  await api("/" + first + "/progress", { version: 2, message: "写真を調整しました" });
  const next = await taskWithHistory("次に修正する記事", "本文を調整しました");
  let patrol = "2026-01-01T00:00:00.000Z";
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    const snapshot = await response.json();
    snapshot.agents[0].lastPatrolAt = patrol;
    await route.fulfill({ response, json: snapshot });
  });
  let searches = 0;
  let releaseFirst: () => void = () => {};
  let firstCaptured: () => void = () => {};
  const firstReady = new Promise<void>((resolve) => { firstCaptured = resolve; });
  const holdFirst = new Promise<void>((resolve) => { releaseFirst = resolve; });
  await page.route("**/api/tasks/search", async (route) => {
    const index = ++searches;
    const response = await route.fetch();
    if (index === 1) {
      firstCaptured();
      await holdFirst;
    }
    await route.fulfill({ response });
  });
  await page.addInitScript(() => {
    const original = window.fetch;
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.dataset.historySearchRequests = "0";
    }, { once: true });
    window.fetch = (input, init) => {
      if (input === "/api/tasks/search") {
        const root = document.documentElement;
        root.dataset.historySearchRequests = String(Number(root.dataset.historySearchRequests ?? "0") + 1);
      }
      return original.call(window, input, init);
    };
  });
  await page.goto("/app?board-history-fetch=1#tasks");
  const cards = page.locator(".task-list-card:visible");
  await expect(cards).toHaveCount(2);
  await page.clock.install();
  const field = page.locator("input[type=search]:visible");
  const sync = () => page.evaluate(async () => {
    await (window as unknown as { takaBoard: { sync: () => Promise<void> } }).takaBoard.sync();
  });
  try {
    await field.fill("見出し");
    await page.clock.runFor(300);
    await firstReady;
    // A different board snapshot still describes identical task histories.
    patrol = "2026-01-01T00:01:00.000Z";
    await sync();
    await page.clock.runFor(300);
    await expect(page.locator("html")).toHaveAttribute("data-history-search-requests", "1");
    await expect(field).toHaveAttribute("aria-busy", "true");

    // A newly appended event ought to invalidate the pending search. Keep the
    // old response held until after the updated match set is displayed.
    await api("/" + next + "/progress", { version: 2, message: "見出しも調整しました" });
    await api("/" + next + "/progress", { version: 3, message: "句読点を調整しました" });
    await sync();
    const updated = page.waitForResponse("**/api/tasks/search");
    await page.clock.runFor(300);
    await updated;
    await expect(cards.filter({ hasText: "会話に一致" })).toHaveCount(2);
    await expect(page.locator("html")).toHaveAttribute("data-history-search-requests", "2");

    const stale = page.waitForResponse("**/api/tasks/search");
    releaseFirst();
    await (await stale).finished();
    await page.clock.runFor(300);
    await expect(cards.filter({ hasText: "会話に一致" })).toHaveCount(2);

    patrol = "2026-01-01T00:02:00.000Z";
    await sync();
    await page.clock.runFor(300);
    await expect(page.locator("html")).toHaveAttribute("data-history-search-requests", "2");
    await expect(cards.filter({ hasText: "会話に一致" })).toHaveCount(2);
    await capture(page, "board-history-fetch-settled");
  } finally {
    releaseFirst();
  }
});
