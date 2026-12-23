import { fetchUnconditional } from "./workflow";
import { chooseOption } from "./board-choice";
import { DatabaseSync } from "node:sqlite";
import { devices, expect, test, type Page } from "@playwright/test";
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
      "INSERT INTO task(id,board_id,title,description,created_by,created_at) SELECT ?,board_id,?,?,id,? FROM agent WHERE id=?",
    );
    const event = db.prepare(
      "INSERT INTO task_event(id,task_id,sequence,kind,occurred_at,agent_id,body) VALUES (?,?,?,?,?,?,?)",
    );
    for (let n = 1; n <= 28; n++) {
      task.run(`${name}-todo-${n}`, `未着手 ${n}`, n === 13 ? "追記 https://example.test/paged" : "", midnight - n * 1000, agent.id);
    }
    if (withBoundary) {
      for (const [n, title, occurred] of [
        [1, "境界の直前に完了", midnight - 1],
        [2, "深夜ちょうどに完了", midnight],
        [3, "昼に完了", midnight + day / 2],
        [4, "翌日の深夜に完了", midnight + day],
      ] as const) {
        const id = `${name}-completed-${n}`;
        task.run(id, title, "", occurred - 120_000, agent.id);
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
      const response = await fetchUnconditional(route);
      const snapshot = await response.json();
      const old = snapshot.tasks.find((task: { id: string }) => task.id === "desktop-completed-1");
      expect(old.completedAt).toBe(new Date(midnight - 1).toISOString());
      // Record metadata can change; it must not stand in for actual completion.
      old.updatedAt = new Date(midnight + day / 3).toISOString();
      await route.fulfill({ response, json: { ...snapshot, today } });
    });
    await page.goto("/app?board-feed=1#tasks");
    const completed = page.locator("#board .column").filter({
      has: page.getByRole("heading", { name: /^完了/ }),
    });
    const list = page.locator("#board .column").filter({
      has: page.getByRole("heading", { name: /^未着手/ }),
    });
    await expect(completed.locator("h2 b")).toHaveText("2");
    await expect(completed.locator(".card")).toHaveCount(2);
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
    await expect(completed.locator(".card")).toHaveCount(2);
    await page.locator("#filters").getByRole("button", { name: "完了", exact: true }).click();
    await expect(page.locator("#board .card")).toHaveCount(4);
    await page.locator("#filters").getByRole("button", { name: "すべて", exact: true }).click();

    await expect(list.locator("h2 b")).toHaveText("28");
    await expect(list.locator(".card")).toHaveCount(12);
    const before = (await page.getByRole("banner").boundingBox())!;
    await list.getByRole("button", { name: "もっと表示" }).scrollIntoViewIfNeeded();
    await expect(list.locator(".card")).toHaveCount(24);
    expect((await page.getByRole("banner").boundingBox())?.y).toBe(before.y);
    expect((await page.getByRole("heading", { name: "タスク一覧" }).boundingBox())?.y).toBeLessThan(0);
    await expect(list.locator("h2 b")).toHaveText("28");
    const search = page.getByRole("searchbox", { name: "タスクを検索" });
    await search.fill("未着手 2");
    await expect(list.locator(".card")).toHaveCount(10);
    await expect(list.getByRole("button", { name: "もっと表示" })).toHaveCount(0);
  });
});

test("PCの完了の見出しと履歴ボタンを中央揃えにして下線は件数や履歴ボタンの有無にかかわらずカード幅に揃う", async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.244" });
  await page.setViewportSize({ width: 1280, height: 850 });
  await seed(page, "completed-line", true);
  let showHistory = false;
  let keepToday = false;
  let keepSecondToday = false;
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    const snapshot = await response.json();
    snapshot.tasks = snapshot.tasks.filter((task: { id: string }) => {
      if (task.id === "completed-line-completed-1") return showHistory;
      if (task.id === "completed-line-completed-2") return keepToday;
      if (task.id === "completed-line-completed-3") return keepSecondToday;
      return !task.id.startsWith("completed-line-completed-");
    });
    await route.fulfill({ response, json: { ...snapshot, today } });
  });
  let openCount = 0;
  async function openBoard() {
    await page.goto(`/app?completed-line=${++openCount}#tasks`);
    await expect(page.locator("#board .card").first()).toBeVisible();
  }
  const column = page.locator("#board .column").filter({
    has: page.getByRole("heading", { name: /^完了/ }),
  });
  const history = column.getByRole("button", { name: "過去分を表示" });
  async function expectAlignedRow() {
    const action = column.locator("[data-board-history]");
    if (!await action.count()) return;
    const button = await action.boundingBox();
    if (!button) return;
    const centers = await page.locator("#board .column > h2 > b, #board .column > .board-history > h2 > b").evaluateAll(
      (badges) => badges.map((badge) => {
        const { y, height } = badge.getBoundingClientRect();
        return y + height / 2;
      }),
    );
    expect(centers.length).toBeGreaterThan(1);
    for (const center of centers) expect(Math.abs(center - (button.y + button.height / 2))).toBeLessThan(1);
  }
  async function expectFullLine() {
    const heading = column.getByRole("heading", { name: /^完了/ });
    const lane = await column.locator(".stack").boundingBox();
    const geometry = await heading.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const block = node.parentElement!.getBoundingClientRect();
      const line = getComputedStyle(node, "::after");
      // The original title border is the reference when no pseudo-element exists.
      return line.content === "none" ? { x: box.x, w: box.width } : {
        x: block.x + parseFloat(line.left), w: parseFloat(line.width),
      };
    });
    expect(geometry.x).toBeCloseTo(lane!.x, 0);
    expect(geometry.w).toBeCloseTo(lane!.width, 0);
    await expect(column.locator(".board-history")).toHaveCSS("position", "sticky");
    await expectAlignedRow();
  }

  await openBoard();
  await expect(column.locator("h2 b")).toHaveText("0");
  await expect(history).toHaveCount(0);
  await expectFullLine();

  showHistory = true;
  await openBoard();
  await expect(column.locator("h2 b")).toHaveText("0");
  await expect(history).toBeVisible();
  await expectFullLine();

  showHistory = false;
  keepToday = true;
  await openBoard();
  await expect(column.locator("h2 b")).toHaveText("1");
  await expect(history).toHaveCount(0);
  await expectFullLine();

  showHistory = true;
  await page.setViewportSize({ width: 1366, height: 850 });
  await openBoard();
  await expect(history).toBeVisible();
  await expectFullLine();
  const button = column.locator("[data-board-history]");
  const position = await button.boundingBox();
  await history.press("Enter");
  await expect(column.getByRole("button", { name: "本日分のみ表示" })).toBeFocused();
  expect(await button.boundingBox()).toEqual(position);
  await expect(column.locator("h2 b")).toHaveText("2");
  await expectFullLine();
  keepSecondToday = true;
  await openBoard();
  await expect(history).toBeVisible();
  await expect(column.locator("h2 b")).toHaveText("2");
  await expectFullLine();
  const board = (await page.locator("#board").boundingBox())!;
  await page.screenshot({
    path: info.outputPath("desktop-history-heading.png"),
    clip: { x: board.x - 6, y: board.y - 6, width: board.width + 12, height: 242 },
  });
});

test.describe("スマホでのスクロール", () => {
  test.use({ viewport: { width: 320, height: 780 }, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.115" } });

  test("自動追加に非対応でもキーボードで続きを表示できる", async ({ page }) => {
    await seed(page, "mobile", true);
    await page.route("**/api/tasks/board", async (route) => {
      const response = await fetchUnconditional(route);
      await route.fulfill({ response, json: { ...await response.json(), today } });
    });
    await page.addInitScript(() => {
      Object.defineProperty(window, "IntersectionObserver", { value: undefined });
    });
    await page.goto("/app?board-feed=1#tasks");
    const mobileSections = page.locator("#list .mobile-task-group");
    const mobileRow = mobileSections.first().locator(".row").first();
    await expect(mobileRow).toBeVisible();
    for (const width of [320, 390, 320]) {
      await page.setViewportSize({ width, height: 780 });
      const contentWidth = (await page.getByRole("main").boundingBox())!.width;
      const gutter = width === 320 ? 10 : 16;
      const group = mobileSections.first();
      const bounds = (await group.boundingBox())!;
      expect(bounds.x).toBe(gutter);
      expect(bounds.width).toBe(contentWidth - 2 * gutter);
      await expect(group).toHaveCSS("border-radius", "17px");
      // Each row fills the group inside its 1px border, without nested gutters.
      const row = (await mobileRow.boundingBox())!;
      expect(row.x).toBe(bounds.x + 1);
      expect(row.width).toBe(bounds.width - 2);
      await expect(mobileRow).toHaveCSS("border-radius", "0px");
      await expect(mobileRow).toHaveCSS("border-bottom-width", "1px");
    }
    const list = page.locator("#list");
    const ongoing = list.getByRole("region", { name: /^未着手/ });
    const completed = list.getByRole("region", { name: /^完了\s/ });
    await expect(ongoing.locator(".row")).toHaveCount(12);
    await expect(completed.locator(".row")).toHaveCount(2);
    const more = ongoing.getByRole("button", { name: "もっと表示" });
    const header = page.getByRole("banner");
    const before = (await header.boundingBox())!;
    // Toggling history must not add duplicate paging handlers above it.
    await completed.getByRole("button", { name: "過去分を表示" }).click();
    await completed.getByRole("button", { name: "本日分のみ表示" }).click();
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(ongoing.locator(".row")).toHaveCount(24);
    const appended = ongoing.locator(".row").nth(12);
    await expect(appended.getByRole("link").first()).toBeFocused();
    await expect(appended.getByRole("link", { name: "https://example.test/paged" })).toHaveAttribute("target", "_blank");
    const assignment = appended.getByRole("button", { name: /担当をつける.*未着手 13/ });
    await assignment.click();
    const picker = page.getByRole("dialog", { name: "担当を選ぶ" });
    await picker.getByRole("radio", { name: "一覧確認" }).check();
    await picker.getByRole("button", { name: "保存" }).click();
    await expect(picker).toHaveCount(0);
    await expect(ongoing.locator(".row")).toHaveCount(24);
    await expect(list.getByRole("button", { name: /担当予定: 一覧確認/ })).toBeFocused();
    expect((await header.boundingBox())?.y).toBe(before.y);
    const bottomNav = (await page.getByRole("navigation", { name: "メイン" }).boundingBox())!;
    expect(bottomNav.y + bottomNav.height).toBe(780);
    await more.click();
    await expect(ongoing.locator(".row")).toHaveCount(28);
    await expect(more).toHaveCount(0);
    const history = completed.getByRole("button", { name: "過去分を表示" });
    await expect(history).toHaveAttribute("aria-expanded", "false");
    await history.click();
    const hideHistory = completed.getByRole("button", { name: "本日分のみ表示" });
    await expect(hideHistory).toHaveAttribute("aria-expanded", "true");
    await expect(hideHistory).toBeFocused();
    await expect(ongoing.locator(".row")).toHaveCount(28);
    await expect(completed.locator(".row")).toHaveCount(4);
    await expect(completed.locator(".board-period")).toHaveText(["過去分 2件", "本日分 2件"]);
    await expect(completed).toContainText("境界の直前に完了");
    await expect(ongoing).not.toContainText("境界の直前に完了");
    await hideHistory.click();
    await expect(ongoing.locator(".row")).toHaveCount(28);
    await expect(completed.locator(".row")).toHaveCount(2);
  });
});


test.describe("Androidの「すべて」一覧", () => {
  const pixel = devices["Pixel 7"];
  test.use({
    userAgent: pixel.userAgent, isMobile: pixel.isMobile, hasTouch: pixel.hasTouch,
    deviceScaleFactor: pixel.deviceScaleFactor, viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.117" },
  });

  test("本日の完了が12件を超えても履歴の先頭に過去分が現れ、更新後も開いたままになる", async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark" })));
    await seed(page, "busy", true);
    let pastCount = 70;
    await page.route("**/api/tasks/board", async (route) => {
      const response = await fetchUnconditional(route);
      const snapshot = await response.json();
      const completed = (period: string, source: number, count: number, start: number) => {
        const task = snapshot.tasks.find((item: { id: string }) => item.id === "busy-completed-" + source);
        return Array.from({ length: count }, (_, i) => ({
          ...task, id: `busy-${source}-${i}`, number: start - i,
          title: `${period}の報告 ${i + 1}`,
          message: "会議の記録を確認しました。担当者ごとに作業の進み具合をまとめ、次の打ち合わせの日程を追記しました。\n\n[議事録](https://example.test/notes)",
        }));
      };
      const ongoing = {
        ...snapshot.tasks.find((item: { id: string }) => item.id === "busy-todo-1"),
        number: 96, status: "in_progress", latestKind: "progress", title: "次回の資料を準備する",
        message: "資料を整理しています。\n\n[作業メモ](https://example.test/work)",
      };
      const tasks = [ongoing, ...completed("本日", 3, 25, 95), ...completed("前日", 1, pastCount, 70)];
      await route.fulfill({ response, json: { ...snapshot, tasks, today } });
    });
    await page.goto("/app?busy-history#tasks");
    const done = page.locator("#list").getByRole("region", { name: /^完了/ });
    const toggle = done.locator("[data-board-history]");
    const titles = done.locator(".task-list-detail");
    await expect(done.locator("h2 b")).toHaveText("25");
    await expect(titles).toHaveCount(12);
    await expect(titles.first()).toHaveText("本日の報告 1");
    await expect(done.locator("summary").first()).toBeVisible();
    const note = await page.locator("#list").getByRole("link", { name: "作業メモ" }).elementHandle();
    const position = await toggle.boundingBox();
    await toggle.tap();
    await expect(done.locator("h2 b")).toHaveText("95");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await toggle.boundingBox()).toEqual(position);
    await expect(titles.first()).toHaveText("前日の報告 1");
    expect(await note.evaluate((link) => link.isConnected)).toBe(true);
    await expect(titles.first()).toBeInViewport();
    await expect(done.locator(".board-period")).toHaveText("過去分 70件");
    await expect(done.locator("summary").first()).toBeVisible();
    await expect(toggle).toHaveCSS("color", await note.evaluate((link) => getComputedStyle(link).color));
    await page.screenshot({ path: info.outputPath("history-night.png"), scale: "css" });
    await done.getByRole("button", { name: "もっと表示" }).scrollIntoViewIfNeeded();
    await expect(titles.nth(12)).toHaveText("前日の報告 13");
    await page.route("**/api/tasks/board", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const retry = page.locator("#load-state").getByRole("button", { name: "再読み込み" });
    await expect(retry).toBeVisible();
    await expect(titles.nth(12)).toHaveText("前日の報告 13");
    await retry.click();
    await expect(retry).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(titles.first()).toHaveText("前日の報告 1");
    await expect(titles.nth(12)).toHaveText("前日の報告 13");
    await toggle.tap();
    await expect(titles.first()).toHaveText("本日の報告 1");
    await expect(done.locator("h2 b")).toHaveText("25");
    await expect(done).not.toContainText("前日の報告");

    await page.setViewportSize({ width: 1280, height: 850 });
    const column = page.locator('#board [data-board-stage="3"]');
    await column.getByRole("button", { name: "過去分を表示" }).press("Enter");
    await expect(column.locator(".task-list-detail").first()).toHaveText("前日の報告 1");
    await expect(column.getByRole("button", { name: "本日分のみ表示" })).toBeFocused();
    await page.screenshot({ path: info.outputPath("history-desktop.png"), scale: "css" });

    // With exactly one page of history the first appended item follows a divider.
    pastCount = 12;
    await page.addInitScript(() => Object.defineProperty(window, "IntersectionObserver", { value: undefined }));
    await page.reload();
    await column.getByRole("button", { name: "過去分を表示" }).press("Enter");
    await expect(column.locator(".card")).toHaveCount(12);
    await column.getByRole("button", { name: "もっと表示" }).press("Enter");
    await expect(column.locator(".board-period")).toHaveText(["過去分 12件", "本日分 25件"]);
    await expect(column.getByRole("link", { name: "本日の報告 1", exact: true })).toBeFocused();
  });

  test("他のタスクは完了の見出しの下に入らず、完了欄に余白がある", async ({ page }) => {
    await seed(page, "android", true);
    await page.route("**/api/tasks/board", async (route) => {
      const response = await fetchUnconditional(route);
      await route.fulfill({ response, json: { ...await response.json(), today } });
    });
    await page.goto("/app?mobile-groups=1#tasks");
    const ongoing = page.locator("#list").getByRole("region", { name: /^未着手/ });
    const completed = page.locator("#list").getByRole("region", { name: /^完了\s/ });
    await expect(ongoing.getByRole("heading")).toContainText("28");
    await expect(completed.getByRole("heading")).toContainText("2");
    await expect(ongoing).not.toContainText("昼に完了");
    await expect(completed).not.toContainText("未着手");
    const top = await page.locator(".task-filter-bar").boundingBox();
    const first = await ongoing.boundingBox();
    const last = await completed.boundingBox();
    expect(first!.y - (top!.y + top!.height)).toBeGreaterThan(8);
    expect(last!.y - (first!.y + first!.height)).toBeGreaterThanOrEqual(12);
    expect(last!.x + last!.width).toBeLessThanOrEqual(390);
    await completed.getByRole("button", { name: "過去分を表示" }).tap();
    await expect(completed.getByRole("heading")).toContainText("4");
    await expect(completed).toContainText("境界の直前に完了");
    await page.getByRole("button", { name: "絞り込み", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: "絞り込み" });
    await chooseOption(sheet.getByRole("combobox", { name: "ステータス" }), "3");
    await sheet.getByRole("button", { name: "適用" }).tap();
    await expect(page.locator("#list .row")).toHaveCount(4);
    await expect(page.locator("#list")).not.toContainText("未着手");
  });
});


test("スマホで今日の完了がなくても過去分を開閉でき、空の区分は出さない", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.236" });
  await seed(page, "mobile-history-only", true);
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    await route.fulfill({ response, json: { ...await response.json(), today: "2026-07-18" } });
  });
  await page.goto("/app?past-only#tasks");
  const list = page.locator("#list");
  const done = list.getByRole("region", { name: /^完了/ });
  const past = list.getByRole("button", { name: "過去分を表示" });
  await expect(past).toBeVisible();
  await expect(done).toHaveCount(0);
  // Finish infinite scrolling above the history row before measuring its position.
  const openRows = list.getByRole("region", { name: /^未着手/ }).locator(".row");
  for (const count of [24, 28]) {
    await past.scrollIntoViewIfNeeded();
    await expect(openRows.nth(count - 1)).toBeAttached();
  }
  await past.scrollIntoViewIfNeeded();
  await expect(past).toBeInViewport();
  const position = await past.boundingBox();
  await past.click();
  await expect(done.locator(".row")).toHaveCount(4);
  const todayOnly = done.getByRole("button", { name: "本日分のみ表示" });
  await expect(todayOnly).toBeFocused();
  expect(await todayOnly.boundingBox()).toEqual(position);
  await todayOnly.click();
  expect(await past.boundingBox()).toEqual(position);
  await expect(done).toHaveCount(0);
  await expect(past).toBeFocused();
});
