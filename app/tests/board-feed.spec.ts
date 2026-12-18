import { DatabaseSync } from "node:sqlite";
import { expect, test, type Page } from "@playwright/test";
import { login, registerAgent } from "./task-client";

const today = "2026-07-15";
const midnight = Date.parse(today + "T00:00:00+09:00");
const day = 86_400_000;

async function seed(page: Page, name: string, withBoundary = false) {
  await login(page, `board-feed-${name}@example.test`);
  if (withBoundary) {
    // Completion fixtures must not enqueue email for the shared E2E dispatcher.
    const preference = await page.request.patch("/api/tasks/notifications", {
      headers: { origin: new URL(page.url()).origin },
      data: { topic: "completion", enabled: false },
    });
    expect(preference.status()).toBe(200);
  }
  const agent = await registerAgent(page, "一覧確認");
  const db = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite");
  try {
    const task = db.prepare(
      "INSERT INTO task(id,board_id,title,description,created_by,created_at) SELECT ?,board_id,?,'',id,? FROM agent WHERE id=?",
    );
    const event = db.prepare(
      "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id,body) VALUES (?,?,?,?,?,?,?)",
    );
    for (let n = 1; n <= 28; n++) {
      task.run(`${name}-todo-${n}`, `未着手 ${n}`, midnight - n * 1000, agent.id);
    }
    if (withBoundary) {
      for (const [n, title, occurred] of [
        [1, "境界の直前に完了", midnight - 1],
        [2, "深夜ちょうどに完了", midnight],
        [3, "昼に完了", midnight + day / 2],
        [4, "翌日の深夜に完了", midnight + day],
      ] as const) {
        const id = `${name}-completed-${n}`;
        task.run(id, title, occurred - 120_000, agent.id);
        event.run(id + "-start", id, 1, "claim", occurred - 60_000, agent.id, null);
        event.run(id + "-complete", id, 2, "complete", occurred, agent.id, "検証完了");
      }
    }
  } finally {
    db.close();
  }
  return agent;
}

test.describe("今日の完了と履歴", () => {
  test.use({ timezoneId: "America/Los_Angeles", viewport: { width: 1366, height: 850 }, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.114" } });

  test("JSTの境界で完了を絞り、履歴を開けてスクロールで続きを表示する", async ({ page }) => {
    await seed(page, "desktop", true);
    await page.route("**/api/tasks/board", async (route) => {
      const response = await route.fetch();
      const snapshot = await response.json();
      const old = snapshot.tasks.find((task: { id: string }) => task.id === "desktop-completed-1");
      expect(old.completedAt).toBe(new Date(midnight - 1).toISOString());
      // Record metadata can change; it must not stand in for actual completion.
      old.updatedAt = new Date(midnight + day / 3).toISOString();
      await route.fulfill({ response, json: { ...snapshot, today } });
    });
    await page.goto("/?board-feed=1#tasks");
    const completed = page.locator("#board .column").filter({
      has: page.getByRole("heading", { name: /^完了/ }),
    });
    const list = page.locator("#board .column").filter({
      has: page.getByRole("heading", { name: /^未着手/ }),
    });
    await expect(completed.locator("h2 b")).toHaveText("2");
    await expect(completed.locator("a.card")).toHaveCount(2);
    await expect(completed).toContainText("深夜ちょうどに完了");
    await expect(completed).toContainText("昼に完了");
    await expect(completed).not.toContainText("境界の直前に完了");
    await expect(completed).not.toContainText("翌日の深夜に完了");
    const history = completed.getByRole("button", { name: "過去分を表示" });
    await history.focus();
    await page.keyboard.press("Enter");
    await expect(completed.locator("h2 b")).toHaveText("4");
    await expect(completed).toContainText("境界の直前に完了");
    const hideHistory = completed.getByRole("button", { name: "本日分のみ表示" });
    await expect(hideHistory).toBeFocused();
    await hideHistory.click();
    await expect(completed.locator("a.card")).toHaveCount(2);
    await page.locator("#filters").getByRole("button", { name: "完了", exact: true }).click();
    await expect(page.locator("#board a.card")).toHaveCount(4);
    await page.locator("#filters").getByRole("button", { name: "すべて", exact: true }).click();

    await expect(list.locator("h2 b")).toHaveText("28");
    await expect(list.locator("a.card")).toHaveCount(12);
    const before = (await page.getByRole("banner").boundingBox())!;
    await list.getByRole("button", { name: "もっと表示" }).scrollIntoViewIfNeeded();
    await expect(list.locator("a.card")).toHaveCount(24);
    expect((await page.getByRole("banner").boundingBox())?.y).toBe(before.y);
    expect((await page.getByRole("heading", { name: "タスク一覧" }).boundingBox())?.y).toBeLessThan(0);
    await expect(list.locator("h2 b")).toHaveText("28");
    const search = page.getByRole("searchbox", { name: "タスクを検索" });
    await search.fill("未着手 2");
    await expect(list.locator("a.card")).toHaveCount(10);
    await expect(list.getByRole("button", { name: "もっと表示" })).toHaveCount(0);
  });
});

test.describe("スマホでのスクロール", () => {
  test.use({ viewport: { width: 320, height: 780 }, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.115" } });

  test("自動追加に非対応でもキーボードで続きを表示できる", async ({ page }) => {
    const agent = await seed(page, "mobile", true);
    await page.route("**/api/tasks/board", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), today } });
    });
    await page.addInitScript(() => {
      Object.defineProperty(window, "IntersectionObserver", { value: undefined });
    });
    await page.goto("/?board-feed=1#tasks");
    const list = page.locator("#list");
    await expect(list.locator("a.row")).toHaveCount(12);
    const more = list.getByRole("button", { name: "もっと表示" });
    const header = page.getByRole("banner");
    const before = (await header.boundingBox())!;
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(list.locator("a.row")).toHaveCount(24);
    const appended = list.locator("a.row").nth(12);
    await expect(appended).toBeFocused();
    const assignment = appended.locator("..").getByRole("button", { name: /担当をつける/ });
    await assignment.click();
    const picker = page.getByRole("dialog", { name: "担当 AI を選ぶ" });
    await picker.getByRole("radio", { name: "一覧確認" }).check();
    await picker.getByRole("button", { name: "保存" }).click();
    await expect(picker).toHaveCount(0);
    await expect(list.locator("a.row")).toHaveCount(24);
    await expect(list.getByRole("button", { name: /担当予定: 一覧確認/ })).toBeFocused();
    expect((await header.boundingBox())?.y).toBe(before.y);
    const bottomNav = (await page.getByRole("navigation", { name: "メイン" }).boundingBox())!;
    expect(bottomNav.y + bottomNav.height).toBe(780);
    await more.click();
    await expect(list.locator("a.row")).toHaveCount(30);
    await expect(more).toHaveCount(0);
    const history = list.getByRole("button", { name: "過去分を表示" });
    await expect(history).toHaveAttribute("aria-expanded", "false");
    await history.click();
    await expect(list.getByRole("button", { name: "本日分のみ表示" })).toHaveAttribute("aria-expanded", "true");
    await more.click();
    await more.click();
    await expect(list.locator("a.row")).toHaveCount(32);
    await expect(list).toContainText("境界の直前に完了");
  });
});
