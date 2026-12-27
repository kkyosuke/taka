import { expect, test, type Page } from "@playwright/test";
import { capture, setup, fetchUnconditional } from "./workflow";
import { openHayate } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";

test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });

const indicator = (page: Page) => page.locator("#board-pull-refresh");
const boardURL = "**/api/tasks/board";
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  return async (from: { x: number; y: number }, dx: number, dy: number, during?: () => Promise<void>,
      finish: "touchEnd" | "touchCancel" = "touchEnd") => {
    const send = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", touchPoints: { x:number; y:number }[] = []) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    await send("touchStart", [from]);
    try {
      for (let i = 1; i <= 8; i++)
        await send("touchMove", [{ x: from.x + dx * i / 8, y: from.y + dy * i / 8 }]);
      await during?.();
    } finally {
      await send(finish);
    }
  };
}
const fixedBounds = (page: Page) => page.evaluate(() => {
  return [document.querySelector("body > header")!.getBoundingClientRect().top,
    document.querySelector('nav[aria-label="メイン"]')!.getBoundingClientRect().bottom];
});
const boardTop = (page: Page) => page.locator("main > section:visible").first()
  .evaluate(el => el.getBoundingClientRect().top);

test("4画面とも引いた本文だけが弾んで戻り、更新中はヘッダー直下の中央に揃う", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const { ask } = await setup(page, "pull-bounce");
  await ask("更新後もここに表示");
  await page.goto("/app?pull=bounce#todo");
  await expect(page.locator("#cards textarea")).toBeVisible();
  const pull = await finger(page);
  const bars = await fixedBounds(page);
  for (const tab of ["todo", "tasks", "schedules", "notices"]) {
    if (tab !== "todo") await page.locator(`nav a[href="#${tab}"]`).tap();
    await expect(page.locator("#page-" + tab)).toBeVisible();
    const top = await boardTop(page);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route(boardURL, async route => {
      await hold;
      await route.continue();
    }, { times: 1 });
    try {
      let distance = 0;
      await pull({ x: 22, y: top + 18 }, 0, 132, async () => {
        await expect(indicator(page)).toHaveAttribute("data-state", "armed");
        distance = await boardTop(page) - top;
        expect(await fixedBounds(page)).toEqual(bars);
      });
      await expect(indicator(page)).toHaveAttribute("data-state", "loading");
      await expect(indicator(page).locator(".flight-bird")).toHaveCSS("animation-name","flight-lap");
      const position = await indicator(page).evaluate(el => {
        const box = el.getBoundingClientRect();
        return { center: box.x + box.width / 2 - innerWidth / 2,
          gap: box.y - document.querySelector("body > header")!.getBoundingClientRect().bottom };
      });
      expect(Math.abs(position.center)).toBeLessThan(1);
      expect(position.gap).toBe(8);
      expect(distance).toBeGreaterThan(60);
      expect(distance).toBeLessThan(132);
      await expect.poll(() => boardTop(page)).toBeLessThan(top + distance - 10);
      expect(await fixedBounds(page)).toEqual(bars);
      await capture(page, "refresh-" + tab);
    } finally { release(); }
    await expect(indicator(page)).toHaveAttribute("data-state", "success");
    await expect.poll(() => boardTop(page)).toBe(top);
    expect(await fixedBounds(page)).toEqual(bars);
  }
});

test("短く引くと本文が元の位置を少し越えて戻り、更新を行わない", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 320, height: 720 });
  const { api } = await setup(page, "pull-spring");
  await api("", { title: "動きの確認" }, 201);
  await page.goto("/app?pull=short#tasks");
  await expect(page.locator("#list")).toContainText("動きの確認");
  const top = await boardTop(page);
  let reads = 0;
  await page.route(boardURL, route => { reads++; return route.continue(); });
  const pull = await finger(page);
  await pull({ x: 20, y: top + 15 }, 0, 55, async () => {
    expect(await boardTop(page)).toBeGreaterThan(top + 25);
  });
  const samples = await page.evaluate(() => new Promise<number[]>(resolve => {
    const board = document.querySelector("#page-tasks")!;
    const values: number[] = [];
    const start = performance.now();
    function measure() {
      values.push(board.getBoundingClientRect().top);
      if (performance.now() - start < 600) requestAnimationFrame(measure);
      else resolve(values);
    }
    measure();
  }));
  expect(Math.min(...samples)).toBeLessThan(top - 1);
  expect(samples.at(-1)).toBe(top);
  await pull({ x: 20, y: top + 15 }, 0, 110, async () => {
    await expect(indicator(page)).toHaveAttribute("data-state", "armed");
  }, "touchCancel");
  await expect.poll(() => boardTop(page)).toBe(top);
  expect(reads).toBe(0);
  await expect(indicator(page)).toBeHidden();
});

test("Todoを上端から引いて更新し、固定バー・返信下書きを保つ。失敗から再試行できる", async ({ page }) => {
  const { ask } = await setup(page, "pull-refresh-todo");
  await ask("下書きを残す");
  await page.goto("/app?pull=todo#todo");
  const draft = page.getByRole("textbox", { name: "下書きを残すへの返信" });
  await expect(draft).toBeVisible();
  await draft.fill("送信していない下書き");
  await draft.blur();
  await page.evaluate(() => scrollTo(0, 0));
  const guard = await fixedBounds(page);
  const rest = await boardTop(page);
  const pull = await finger(page);
  const token = "same-page-test";
  await page.evaluate(value => document.body.dataset.samePage = value, token);

  // The new question exists on the server but is not yet in the current board.
  await ask("新しい返信待ち");
  await expect(page.locator("#position")).toHaveText("1 / 1");
  let attempts = 0;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(boardURL, async route => {
    attempts++;
    if (attempts === 1) {
      await hold;
      await route.fulfill({ status: 503, json: { error: "test" } });
    } else await route.continue();
  });
  const start = { x: 28, y: 95 };
  try {
    await pull(start, 0, 96, async () => {
      await expect(indicator(page).locator("span")).toHaveText("離すと更新");
      expect(attempts).toBe(0);
      expect(await fixedBounds(page)).toEqual(guard);
      expect(await boardTop(page)).toBe(rest);
      await capture(page, "pull-todo-armed");
    });
    await expect(indicator(page).locator("span")).toHaveText("更新中…");
    await expect(page.getByRole("heading", { name: "下書きを残す" })).toBeVisible();
    await expect(draft).toHaveValue("送信していない下書き");
    await expect(indicator(page).locator(".flight-bird")).toBeVisible();
    await expect(page.locator("#cards .todo-perched-bird")).toBeHidden({timeout:1500});
    await expect(page.locator("#cards .todo-perched-react")).toBeHidden({timeout:1500});
    await capture(page, "pull-todo-loading");
    await pull(start, 0, 96);
    expect(attempts).toBe(1);
  } finally { release(); }
  await expect(indicator(page).locator("span")).toHaveText("更新できませんでした");
  await expect(draft).toHaveValue("送信していない下書き");
  await indicator(page).getByRole("button", { name: "再試行" }).tap();
  await expect(page.locator("#position")).toHaveText(/\/ 2$/);
  await expect(indicator(page).locator("span")).toHaveText("更新しました");
  await expect(indicator(page)).toBeHidden();
  await expect(page.locator("#cards .todo-perched-bird")).toBeVisible();
  await expect(draft).toHaveValue("送信していない下書き");
  expect(attempts).toBe(2);
  expect(await fixedBounds(page)).toEqual(guard);
  await expect(page.locator("body")).toHaveAttribute("data-same-page", token);
});

test("スマホのタスク一覧では上端で引いて更新し、検索を保持する。横・短い引き・別画面・PCでは更新しない", async ({ page }) => {
  const { api } = await setup(page, "pull-refresh-list");
  for (let i = 0; i < 10; i++) await api("", { title: "画面テスト " + i }, 201);
  await page.goto("/app?pull=list#tasks");
  await expect(page.getByRole("link", { name: "画面テスト 0", exact: true })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "タスクを検索" });
  await search.fill("画面テスト");
  await search.blur();
  const pull = await finger(page);
  let attempts = 0;
  await page.route(boardURL, async route => { attempts++; await route.continue(); });
  const start = { x: 16, y: 95 };
  await pull(start, 0, 29);
  await pull(start, 100, 25);
  await pull(start, 0, 90, undefined, "touchCancel");
  await expect(indicator(page)).toBeHidden();
  await page.evaluate(() => scrollTo(0, 440));
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(100);
  await pull({ x: 24, y: 230 }, 0, 85);
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(1);
  await expect(indicator(page)).toBeHidden();
  expect(attempts).toBe(0);

  await page.evaluate(() => scrollTo(0, 0));
  await api("", { title: "画面テスト 更新後の項目" }, 201);
  await api("", { title: "検索に入れない項目" }, 201);
  await expect(page.getByRole("link", { name: "画面テスト 更新後の項目" })).toHaveCount(0);
  await pull(start, 0, 97, async () => {
    await expect(indicator(page).locator("span")).toHaveText("離すと更新");
    await capture(page, "pull-list-armed");
  });
  await expect(page.getByRole("link", { name: "画面テスト 更新後の項目" })).toBeVisible();
  await expect(search).toHaveValue("画面テスト");
  await expect(page.getByRole("link", { name: "検索に入れない項目" })).toHaveCount(0);
  expect(attempts).toBe(1);
  // The same unchanged snapshot is also a successful refresh, not a failure.
  await page.setViewportSize({ width: 320, height: 844 });
  await pull(start, 0, 97);
  await expect(indicator(page).locator("span")).toHaveText("更新しました");
  expect(attempts).toBe(2);

  await page.locator("#mobile-new-request").tap();
  await pull(start, 0, 97);
  await expect(indicator(page)).toBeHidden();
  expect(attempts).toBe(2);
  await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "タスク一覧" }).tap();
  await page.setViewportSize({width: 1280, height: 820});
  await pull({ x: 22, y: 112 }, 0, 97);
  await expect(indicator(page)).toBeHidden();
  expect(attempts).toBe(2);
});

test("タスク一覧のスクロール途中から指を離さず更新でき、先頭までの移動は数えない", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const { api } = await setup(page, "pull-continuous");
  for (let i = 0; i < 14; i++) await api("", { title: "連続スクロール確認 " + i }, 201);
  await page.goto("/app?pull=continuous#tasks");
  await expect(page.locator("#list")).toContainText("連続スクロール確認");
  const chrome = await fixedBounds(page);
  const top = await boardTop(page);
  let reads = 0;
  await page.route(boardURL, async route => { reads++; await route.continue(); });
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", point?: { x: number; y: number }) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
  const scroll = () => page.evaluate(() => scrollY);

  for (const extra of [32, 112]) {
    await page.evaluate(() => scrollTo(0, 144));
    await expect.poll(scroll).toBe(144);
    const point = await page.evaluate(() => {
      for (const x of [12, 18, 25, 320]) for (const y of [260, 300, 340]) {
        const el = document.elementFromPoint(x, y);
        if (el?.closest("#page-tasks") && !el.closest("a,button,input,textarea,select,label,summary"))
          return { x, y };
      }
      throw Error("No task page surface for the scroll gesture");
    });
    await send("touchStart", point);
    let distance = 0;
    const step = () => send("touchMove", { x: point.x, y: point.y + (distance += 8) });
    try {
      for (let i = 0; i < 10; i++) await step();
      expect(await scroll()).toBeGreaterThan(1);
      await expect(indicator(page)).toBeHidden();
      for (let i = 0; i < 24 && await scroll() > 1; i++) await step();
      await expect.poll(scroll).toBeLessThanOrEqual(1);
      for (let i = 0; i < extra / 8; i++) await step();
      expect(reads).toBe(0);
      expect(await fixedBounds(page)).toEqual(chrome);
      if (extra < 64) {
        await expect(indicator(page)).not.toHaveAttribute("data-state", "armed");
      } else {
        await expect(indicator(page)).toHaveAttribute("data-state", "armed", { timeout: 2000 });
        expect(await boardTop(page)).toBeGreaterThan(top + 40);
        await capture(page, "pull-continuous-list");
      }
    } finally { await send("touchEnd"); }
    if (extra < 64) {
      await expect(indicator(page)).toBeHidden();
      await expect.poll(() => boardTop(page)).toBe(top);
      expect(reads).toBe(0);
    }
  }
  await expect(indicator(page)).toHaveAttribute("data-state", "success");
  expect(reads).toBe(1);
  expect(await fixedBounds(page)).toEqual(chrome);
});

test("自動取得中の引っ張りは同じリクエストを待ち、未送信の許可判断とメモを保持する", async ({ page }) => {
  const { api, ask } = await setup(page, "pull-refresh-existing-read");
  const title = "公開前の許可を確認";
  const task = await api("", { title }, 201);
  await api("/" + task.id + "/claim", { assignedOnly: false });
  await api("/" + task.id + "/questions", { version: 1, message: "公開しますか？", questionType: "permission" });
  await page.goto("/app?pull=existing#todo");
  const decision = page.getByRole("radio", { name: "許可", exact: true });
  const memo = page.getByRole("textbox", { name: title + "への返信" });
  await decision.check();
  await memo.fill("まだ送信していないメモ");
  await memo.blur();
  await page.evaluate(() => scrollTo(0, 0));
  await ask("別の返信待ちが到着");
  await expect(page.locator("#position")).toHaveText("1 / 1");

  let requests = 0, replies = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/replies")) replies++;
  });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(boardURL, async route => {
    requests++;
    if (requests === 1) await hold;
    await route.continue();
  });
  const pull = await finger(page);
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  try {
    await expect.poll(() => requests).toBe(1);
    await pull({ x: 28, y: 95 }, 0, 96);
    await expect(indicator(page).locator("span")).toHaveText("更新中…");
    await expect(memo).toHaveValue("まだ送信していないメモ");
    await expect(decision).toBeChecked();
    expect(requests).toBe(1);
  } finally { release(); }
  await expect(page.locator("#position")).toHaveText(/\/ 2$/);
  await expect(indicator(page).locator("span")).toHaveText("更新しました");
  await expect(memo).toHaveValue("まだ送信していないメモ");
  await expect(decision).toBeChecked();
  expect(requests).toBe(1);
  expect(replies).toBe(0);

  // A reply field consciously focused during a request must not be rebuilt.
  let releaseProtected!: () => void;
  const protectedRead = new Promise<void>(resolve => { releaseProtected = resolve; });
  await page.unroute(boardURL);
  await page.route(boardURL, async route => {
    requests++;
    await protectedRead;
    await route.continue();
  });
  await ask("フォーカス中に届いた返信待ち");
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  try {
    await expect.poll(() => requests).toBe(2);
    await pull({ x: 28, y: 95 }, 0, 96);
    await expect(indicator(page).locator("span")).toHaveText("更新中…");
    await memo.evaluate((el: HTMLTextAreaElement) => el.focus({ preventScroll: true }));
  } finally { releaseProtected(); }
  await expect(indicator(page)).toBeHidden();
  await expect(memo).toBeFocused();
  await expect(memo).toHaveValue("まだ送信していないメモ");
  await expect(decision).toBeChecked();
  await expect(page.locator("#position")).toHaveText(/\/ 2$/);
  expect(requests).toBe(2);
  expect(replies).toBe(0);
});

test("定期タスク・お知らせでも上端から更新でき、画面と絞り込みを保つ", async ({ page }) => {
  const { agent, api } = await setup(page, "pull-more-tabs");
  const task = await api("", { title: "進捗を確認する作業" }, 201);
  await page.goto("/app?pull=tabs#schedules");
  const active = page.locator("#active").getByRole("button", { name: /^有効/ });
  await expect(active).toContainText("0");
  await active.tap();
  const pull = await finger(page);
  let reads = 0;
  await page.route(boardURL, async route => {
    const response = await fetchUnconditional(route);
    const snapshot = await response.json();
    snapshot.schedules = [{ id: "test", createdBy: agent.id, title: "毎朝の集計", enabled: true,
      timeZone: "Asia/Tokyo", rule: { frequency: "daily", minute: 0, hour: 9 },
      workflow: { overlap: "parallel", depends_on: [], steps: [] } }];
    if (++reads === 2) snapshot.todoNotices = [
      { taskId: task.id, title: task.title, eventId: "event", kind: "stalled", minutes: 60 },
    ];
    await route.fulfill({ response, json: snapshot });
  });
  for (const tab of ["schedules", "notices"]) {
    if (tab === "notices") await page.locator('nav a[href="#notices"]').tap();
    const heading = await page.locator("#page-" + tab + " h1").boundingBox();
    const bars = await fixedBounds(page);
    await pull({ x: heading!.x + 6, y: heading!.y + 8 }, 0, 105, async () => {
      await expect(indicator(page)).toHaveAttribute("data-state", "armed", { timeout: 2000 });
      await capture(page, "pull-" + tab);
    });
    await expect(indicator(page)).toHaveAttribute("data-state", "success");
    expect(await fixedBounds(page)).toEqual(bars);
    if (tab === "schedules") {
      await expect(active).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#plans")).toContainText("毎朝の集計");
    } else await expect(page.locator("#todo-notices")).toContainText(task.title);
  }
  expect(reads).toBe(2);
});

test("引いて失敗した表示は再取得成功時と追加画面への移動時に消える", async ({ page }) => {
  const { api } = await setup(page, "pull-recovered");
  await api("", { title: "最初の作業" }, 201);
  await page.goto("/app?pull=recovered#tasks");
  await expect(page.locator("#list")).toContainText("最初の作業");
  const pull = await finger(page);
  const failOnce = async () => {
    await page.route(boardURL, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await pull({ x: 16, y: 95 }, 0, 95);
    await expect(indicator(page)).toHaveAttribute("data-state", "error");
  };
  await failOnce();
  await capture(page, "pull-error");
  await expect.poll(async()=> {
    const bottom = (await indicator(page).boundingBox())!;
    const heading = (await page.locator("#page-tasks h1").boundingBox())!;
    return heading.y >= bottom.y+bottom.height;
  }).toBe(true);
  await api("", { title: "取得成功後の作業" }, 201);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("#list")).toContainText("取得成功後の作業");
  await expect(indicator(page)).toBeHidden({ timeout: 2000 });
  await capture(page, "pull-recovered");
  // An unchanged snapshot also confirms that connectivity has returned.
  await failOnce();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(indicator(page)).toBeHidden({ timeout: 2000 });
  await failOnce();
  await page.locator("#mobile-new-request").tap();
  await expect(page.locator("#page-create")).toBeVisible();
  await expect(indicator(page)).toBeHidden();
});

test("ボードの応答が止まってもタイムアウトし、再試行できる", async ({ page }) => {
  const { ask } = await setup(page, "pull-timeout");
  await ask("再試行時の質問");
  await page.goto("/app?pull=timeout#todo");
  await expect(page.locator("#cards textarea")).toBeVisible();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(boardURL, async route => {
    await hold;
    await route.abort();
  }, { times: 1 });
  const pull = await finger(page);
  try {
    await pull({ x: 28, y: 95 }, 0, 96);
    await expect(indicator(page)).toHaveAttribute("data-state", "loading");
    await expect(indicator(page)).toHaveAttribute("data-state", "error", { timeout: 18000 });
    await indicator(page).getByRole("button", { name: "再試行" }).tap();
    await expect(indicator(page)).toHaveAttribute("data-state", "success");
  } finally { release(); }
});

test("定期の縦引きは途中の横ぶれで途切れず、指を戻すと解除し、横操作に引き継がない", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setup(page, "pull-schedule-drift-" + test.info().repeatEachIndex);
  await page.goto("/app#schedules");
  await expect(page.locator("#overview")).toContainText("件完了");
  const top = await boardTop(page);
  const bars = await fixedBounds(page);
  const cdp = await page.context().newCDPSession(page);
  const y = (await page.locator("#overview").boundingBox())!.y + 24;
  const move = (dx: number, dy: number) => cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove", touchPoints: [{ x: 150 + dx, y: y + dy }],
  });
  let reads = 0;
  await page.route(boardURL, route => { reads++; return route.continue(); });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 150, y }] });
  try {
    await move(2, 30);
    await expect(indicator(page)).toHaveAttribute("data-state", "pulling");
    await move(8, 70);
    await expect(indicator(page)).toHaveAttribute("data-state", "armed");
    const first = await boardTop(page);
    await move(78, 84);
    await expect.poll(() => boardTop(page), { timeout: 1000 }).toBeGreaterThan(first);
    await expect(indicator(page)).toHaveAttribute("data-state", "armed");
    await move(112, 40);
    await expect(indicator(page)).toHaveAttribute("data-state", "pulling");
    await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
    expect(await fixedBounds(page)).toEqual(bars);
  } finally {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  await expect.poll(() => boardTop(page)).toBe(top);
  await expect(page).toHaveURL(/#schedules$/);
  expect(reads).toBe(0);
});

test("定期の絞り込みと短いリスト下の余白から引けて、タップ・横移動もできる", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setup(page, "pull-schedule-controls-" + test.info().repeatEachIndex);
  await page.goto("/app#schedules");
  const filter = page.locator("#active button").filter({ hasText: "有効" });
  await expect(filter).toContainText("0");
  const point = async () => {
    const box = (await filter.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const pull = await finger(page);
  const top = await boardTop(page);
  let reads = 0;
  await page.route(boardURL, route => { reads++; return route.continue(); });
  for (const [name, start] of [["filter", await point()], ["space", { x: 180, y: 530 }]] as const) {
    await pull(start, 4, 108, async () => {
      await expect(indicator(page)).toHaveAttribute("data-state", "armed", { timeout: 1500 });
      expect(await boardTop(page)).toBeGreaterThan(top + 40);
      await capture(page, "pull-schedule-" + name, "allow");
    });
    await expect(indicator(page)).toHaveAttribute("data-state", "success");
    await expect(filter).toHaveAttribute("aria-pressed", "false");
  }
  // Begin the next stroke while the result is still holding the list down.
  // Sample within the first pointermove, before the next animation frame.
  const handoff = await page.evaluateHandle(() => {
    const positions: number[] = [];
    const sample = () => positions.push(document.getElementById("page-schedules")!.getBoundingClientRect().top);
    window.addEventListener("pointermove", sample, { once: true, capture: true });
    window.addEventListener("pointermove", sample, { once: true });
    return positions;
  });
  await pull(await point(), -45, 7);
  const [before, after] = await handoff.jsonValue();
  expect(before).toBeGreaterThan(top + 30);
  expect(after).toBeCloseTo(before, 0);
  await expect.poll(() => boardTop(page)).toBe(top);
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  await filter.tap();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await pull(await point(), -140, 22);
  await expect(page).toHaveURL(/#notices$/);
  expect(reads).toBe(2);
});

test("カレンダーの日付から引いて同じ月を再取得し、失敗・再試行と日別の内部スクロールを保つ", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setup(page, "pull-calendar-" + test.info().repeatEachIndex);
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const months: string[] = [];
  await page.route("**/schedules/calendar?*", route => {
    months.push(new URL(route.request().url()).searchParams.get("month")!);
    if (months.length === 2) return route.fulfill({ status: 503, json: {} });
    const title = months.length === 1 ? "更新前の予定" : "更新後の予定";
    return route.fulfill({ json: { today, days: { [today]: [{ title, time: "09:00" }] } } });
  });
  await page.goto("/app#schedules");
  await page.locator('[data-sched-view="calendar"]').tap();
  const agenda = page.locator(".sched-cal-agenda");
  await expect(agenda).toContainText("更新前の予定");
  const day = page.locator(".sched-cal-cell:not([aria-pressed=true])").nth(9);
  const box = (await day.boundingBox())!;
  const pull = await finger(page);
  await pull({ x: box.x + box.width / 2, y: box.y + 20 }, 6, 110, async () => {
    await expect(indicator(page)).toHaveAttribute("data-state", "armed", { timeout: 1500 });
    await capture(page, "pull-calendar", "allow");
  });
  await expect(indicator(page)).toHaveAttribute("data-state", "error");
  await expect(agenda).toContainText("更新前の予定");
  await indicator(page).getByRole("button", { name: "再試行" }).tap();
  await expect(indicator(page)).toHaveAttribute("data-state", "success");
  await expect(agenda).toContainText("更新後の予定");
  await expect(page.locator(".sched-cal-cell[aria-pressed=true]")).toHaveAttribute("data-date", today);
  await expect(indicator(page)).toBeHidden();

  // Adding a second finger cancels even an armed pull and hands off to pinch.
  const cdp = await page.context().newCDPSession(page);
  const stage = (await page.locator("[data-calendar-stage]").boundingBox())!;
  const y = stage.y + 110;
  const left = { id: 1, x: 125, y: y + 90 };
  const right = { id: 2, x: 205, y: y + 90 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...left, y }] });
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [left] });
    await expect(indicator(page)).toHaveAttribute("data-state", "armed");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [left, right] });
    await expect(indicator(page)).toBeHidden();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [left, { ...right, x: 260 }] });
  } finally {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "week");
  await page.locator('[data-cal-zoom="day"]').tap();
  const list = page.locator(".sched-cal-timeline");
  await expect(list).toBeVisible();
  expect(months).toEqual(Array(3).fill(today.slice(0, 7)));
  await list.evaluate(el => { el.scrollTop = 108; });
  expect(await list.evaluate(el => el.scrollTop)).toBe(108);
  await pull({ x: 175, y: 147 }, 2, 110);
  await expect(indicator(page)).toHaveAttribute("data-state", "success");
  expect(await list.evaluate(el => el.scrollTop)).toBe(108);
  await expect(page.locator("#schedule-calendar")).toHaveAttribute("data-zoom", "day");
  await expect(indicator(page)).toBeHidden();

  // A drag on the timeline scrolls it, even if the same stroke reaches its top.
  const inner = (await list.boundingBox())!;
  await pull({ x: 160, y: inner.y + 60 }, 1, 206);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(0);
  await expect(indicator(page)).toBeHidden();
  expect(months).toEqual(Array(4).fill(today.slice(0, 7)));
});

test("カレンダーの更新を待たずにリストへ切り替えて引き直せる", async ({ page }) => {
  await setup(page, "pull-calendar-switch-" + test.info().repeatEachIndex);
  await page.goto("/app#schedules");
  await page.locator('[data-sched-view="calendar"]').tap();
  await expect(page.locator(".sched-cal-cell").first()).toBeVisible();
  const calendar = page.locator("#schedule-calendar");
  const pull = await finger(page);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/schedules/calendar?*", async route => {
    await hold;
    await route.fulfill({ status: 503, json: {} });
  }, { times: 1 });
  try {
    await pull({ x: 175, y: 147 }, 2, 110);
    await expect(calendar).toHaveAttribute("aria-busy", "true");
    await page.locator('[data-sched-view="list"]').tap();
    await expect(indicator(page)).toBeHidden({ timeout: 1500 });
    await pull({ x: 175, y: 147 }, 2, 110);
    await expect(indicator(page)).toHaveAttribute("data-state", "success", { timeout: 2500 });
  } finally { release(); }
  await expect(calendar).not.toHaveAttribute("aria-busy");
  await expect(indicator(page)).toBeHidden();
  await expect(page.locator("#plans")).toBeVisible();
});

test("予定カード上で下に引いて更新し、有効の絞り込みとタップを保つ", async ({page}) => {
  const {agent, origin} = await setup(page,"pull-schedule-link");
  const add = async (title:string) => {
    const saved = await page.request.post("/api/tasks/schedules", {
      headers:{origin},data:{title,agentId:agent.id,time_zone:"Asia/Tokyo",
        rule:{frequency:"daily",hour:7,minute:0},brief:{goal:"点検",work:"予約表を確認",done:"報告"}},
    });
    expect(saved.ok()).toBe(true);
  };
  await add("予約を確認");
  await page.goto("/app?refresh=card#schedules");
  const filter=page.locator("#active button").filter({hasText:"有効"});
  await filter.tap();
  const card=page.locator("#plans a.plan-summary").first();
  await expect(card).toBeVisible();
  await add("在庫を確認");
  const box=(await card.boundingBox())!;
  const from={x:158,y:box.y+30};
  const pull=await finger(page);
  let reads=0;
  await page.route(boardURL,route=>{reads++;return route.continue();});
  await pull(from,0,38);
  await pull(from,0,95,undefined,"touchCancel");
  expect(reads).toBe(0);
  await pull(from,3,115,async()=>{
    await expect(indicator(page)).toHaveAttribute("data-state","armed",{timeout:1800});
    await capture(page,"schedule-pull-card");
  });
  await expect(indicator(page)).toHaveAttribute("data-state","success");
  await expect(page.locator("#plans")).toContainText("在庫を確認");
  await expect(filter).toHaveAttribute("aria-pressed","true");
  expect(reads).toBe(1);
  await expect(page).toHaveURL(/#schedules$/);
  await card.tap();
  await expect(page).toHaveURL(/#schedules\/plan\//);
});

for (const width of [320, 390, 1280]) test("全件保留から保留を解除せず新しい質問を取得 " + width, async ({page}) => {
  await page.setViewportSize({width, height:844});
  const {ask} = await setup(page, "later-refresh-" + width);
  await ask("会場の候補を確認");
  await page.goto("/?later-refresh#todo");
  await page.locator("#cards .later-trigger").click();
  await page.getByRole("dialog",{name:"あとで確認"}).getByText("30分後").click();
  const panel = page.locator("#todo-later");
  await expect(panel).toBeVisible();
  await capture(page,"later-"+width);
  let restored = 0;
  page.on("request", request => {
    if (new URL(request.url()).pathname.endsWith("/snooze")) restored++;
  });
  if (width < 800) {
    const pull = await finger(page);
    const center = async (selector:string) => {
      const box = (await panel.locator(selector).boundingBox())!;
      return {x:box.x+box.width/2, y:box.y+box.height/2};
    };
    const title = await center(".later-note-title");
    const button = await center(".later-note-return");
    const blank = {x:width/2, y:550};
    expect((await panel.boundingBox())!.height).toBeLessThan(480);
    await pull(button,0,35);
    await pull(title,0,110,undefined,"touchCancel");
    await expect(indicator(page)).toBeHidden();
    await page.route(boardURL, route=>route.fulfill({status:503}), {times:1});
    await pull(button,0,114);
    await expect(indicator(page)).toHaveAttribute("data-state","error");
    await expect(panel).toBeVisible();
    await indicator(page).getByRole("button",{name:"再試行"}).tap();
    await expect(indicator(page)).toHaveAttribute("data-state","success");
    await pull(width===320 ? blank : title,0,120,async()=>{
      await expect(indicator(page)).toHaveAttribute("data-state","armed");
    });
    await expect(indicator(page)).toHaveAttribute("data-state","success");
    await ask("新しい案内の確認");
    await pull(width===320 ? title : blank,0,120,async()=>{
      await expect(indicator(page)).toHaveAttribute("data-state","armed");
      await capture(page,"refresh-"+width);
    });
  } else {
    await ask("新しい案内の確認");
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  }
  await expect(page.locator("#cards")).toContainText("新しい案内の確認");
  await expect(panel).toContainText("会場の候補を確認");
  await expect(page).toHaveURL(/#todo$/);
  expect(restored).toBe(0);
  await capture(page,"new-"+width);
});

test("全件保留で会話と入力を保ち、今すぐ戻した後に遅れた取得で巻き戻さない", async ({page}) => {
  const {ask} = await setup(page, "later-chat");
  const sent = await stubHayate(page, () => ({text:"会場の確認です。"}));
  await ask("会場を確認");
  await page.goto("/?later-chat#todo");
  await page.locator("#cards .later-trigger").tap();
  await page.getByRole("dialog",{name:"あとで確認"}).getByText("30分後").tap();
  const panel = page.locator("#todo-later[data-featured]");
  await expect(panel).toBeVisible();
  const chat = await openHayate(page);
  const field = chat.locator("textarea");
  await field.fill("今日の予定は？");
  await field.press("Control+Enter");
  await expect(chat.locator(".hayate-answer")).toContainText("会場の確認です。");
  await field.fill("下書き");
  await chat.getByRole("button",{name:"閉じる",exact:true}).tap();
  await page.getByRole("button",{name:"編集に戻る"}).tap();
  await expect(field).toHaveValue("下書き");
  await expect(chat.locator(".hayate-chat-prompt")).toContainText("今日の予定は？");
  expect(sent).toHaveLength(1);
  await field.fill("");
  await page.keyboard.press("Escape");
  await expect(chat).toBeHidden();

  let ready!: () => void, release!: () => void;
  const captured = new Promise<void>(resolve => { ready = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  await page.route(boardURL, async route => {
    if (++reads !== 1) return route.fallback();
    const response = await fetchUnconditional(route);
    ready();
    await hold;
    await route.fulfill({response});
  });
  try {
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await captured;
    const pull = await finger(page);
    await pull({x:160,y:550},0,120);
    await expect(indicator(page)).toHaveAttribute("data-state","loading");
    expect(reads).toBe(1);
    await panel.getByRole("button",{name:"今すぐ戻す"}).tap();
    await expect(page.locator("#cards h1")).toHaveText("会場を確認");
  } finally { release(); }
  await expect(indicator(page)).toBeHidden();
  await expect(panel).toBeHidden();
  await expect(page.locator("#cards h1")).toHaveText("会場を確認");
  await page.unrouteAll({behavior:"wait"});
});
