import { PNG } from "pngjs";
import { chooseOption } from "./board-choice";
import { expect, test, type Page } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { capture, setup, fetchUnconditional } from "./workflow";

test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

async function finger(page: Page, from: { x: number; y: number }, dx: number, dy: number,
    during?: () => Promise<void>, finish: "touchEnd" | "touchCancel" = "touchEnd") {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  try {
    for (let i = 1; i <= 7; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove", touchPoints: [{ x: from.x + dx * i / 7, y: from.y + dy * i / 7 }],
      });
    }
    await during?.();
  } finally {
    await cdp.send("Input.dispatchTouchEvent", { type: finish, touchPoints: [] });
    await cdp.detach();
  }
}

async function top(page: Page, tab: string) {
  const box = await page.locator("#page-" + tab).boundingBox();
  expect(box).not.toBeNull();
  return box!.y + 14;
}

const skyPosition = (page: Page) => page.locator("#mobile-sky").evaluate(sky => {
  const clouds = getComputedStyle(sky.querySelector(".mobile-sky__clouds")!);
  return {
    sun: parseFloat(getComputedStyle(sky, "::before").translate),
    clouds: new DOMMatrixReadOnly(clouds.transform).e,
  };
});

test("返信カードと下書きを保ち、定期・追加の両側から同じ高さでTodoへ着地する", async ({ page }) => {
  const { ask } = await setup(page, "swipe-reply-card");
  await ask("お出かけの予定");
  await ask("写真の整理");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await seedDisplay(page, { companion: "akane", theme: "light", sky: "off" });
  await page.goto("/app?swipe=card#todo");
  const nav = page.locator("nav");
  const input = page.locator("#cards .reply textarea").first();
  const title = page.locator("#cards .deck h1").first();
  await expect(page.locator("#badge")).toHaveText("2");
  const question = await title.innerText();
  const bounds = await nav.boundingBox();
  await input.fill("午後からにします");
  await finger(page, { x: 260, y: 180 }, -160, 0);
  await expect(page).toHaveURL(/#todo$/);
  await input.blur();
  await expect(page.locator("body")).not.toHaveClass(/todo-keyboard-open/);
  const bird = page.locator(".todo-flight-stage[data-phase=swipe] .todo-flight-bird");
  const center = (selector: string) => page.locator(selector).evaluate(el => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  const orb = await center("nav .home-icon");
  const perch = await center(".todo-perched-bird");
  const checkFlight = async () => {
    const box = (await bird.boundingBox())!;
    const t = (box.y + box.height / 2 - perch.y) / (orb.y - perch.y);
    expect(t).toBeGreaterThan(0);
    expect(t).toBeLessThan(1);
    expect(box.x + box.width / 2).toBeCloseTo(perch.x + (orb.x - perch.x) * t, 1);
    await expect(bird).toHaveCSS("pointer-events", "none");
  };
  const todo = page.locator("#page-todo");
  const left = (await todo.boundingBox())!.x;
  // CDP can acknowledge touchMove before the last pointermove is delivered.
  // While the finger is down, wait for the card before sampling the sky and bird.
  const expectTodoOffset = (dx: number) =>
    expect.poll(async () => (await todo.boundingBox())?.x, { timeout: 1500 }).toBeCloseTo(left + dx, 1);
  for (const [other, direction] of [["schedules", -1], ["create", 1]] as const) {
    await finger(page, { x: direction < 0 ? 274 : 116, y: 270 }, direction * 108, 0, async () => {
      await expectTodoOffset(direction * 108);
      await checkFlight();
      await capture(page, "swipe-card-depart-" + other + "-390", "allow");
    });
    await expect(page).toHaveURL(new RegExp("#" + other + "$"));
    await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
    const y = await top(page, other);
    const sky = await skyPosition(page);
    const start = { x: direction < 0 ? 70 : 320, y };
    await finger(page, start, -direction * 120, 0, checkFlight, "touchCancel");
    await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
    await expect(page).toHaveURL(new RegExp("#" + other + "$"));
    await finger(page, start, -direction * 195, 0, async () => {
      await expectTodoOffset(direction * 195);
      expect(await nav.boundingBox()).toEqual(bounds);
      expect(await top(page, other)).toBe(y);
      expect(await top(page, "todo")).toBe(y);
      const mid = await skyPosition(page);
      expect(mid.sun).toBeCloseTo(sky.sun / 2, 0);
      expect((mid.clouds - sky.clouds) * -direction).toBeCloseTo(27.3, 0);
      await expect(bird).toBeVisible();
      await expect(page.locator(".todo-perched-bird, .home-icon .bird").filter({ visible: true })).toHaveCount(0);
      await checkFlight();
      await capture(page, "swipe-card-" + other + "-390", "allow");
    });
    await expect(page).toHaveURL(/#todo$/);
    await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
    await expect(page.locator(".todo-perched-bird")).toBeVisible();
    await expect(page.locator("#mobile-new-request")).not.toBeFocused();
    await expect(input).toHaveValue("午後からにします");
    await expect(title).toHaveText(question);
  }
  await capture(page, "swipe-card-landed-390");
  await page.getByRole("button", { name: "スキップ", exact: true }).click();
  await expect(title).not.toHaveText(question);
});

test("320pxの夜空と0件の相棒は短い引き・中断で元に戻り、確定後に再出発しない", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setup(page, "swipe-empty-sky");
  await seedDisplay(page, { companion: "nagi", theme: "dark", sky: "off" });
  await page.goto("/app?swipe=empty#schedules");
  const sky = page.locator("#mobile-sky");
  await expect(sky).toHaveAttribute("data-light", "night");
  await expect(sky).toHaveAttribute("data-sky-ready", "");
  await expect(page.locator("#page-todo")).toHaveAttribute("data-todo-compact", "");
  const before = await skyPosition(page);
  const from = { x: 64, y: await top(page, "schedules") };
  for (const finish of ["touchEnd", "touchCancel"] as const) {
    await finger(page, from, finish === "touchEnd" ? 53 : 150, 0, async () => {
      const now = await skyPosition(page);
      expect(now.clouds).toBeGreaterThan(before.clouds);
      expect(now.sun).toBeGreaterThan(before.sun);
      await expect(page.locator(".todo-flight-stage[data-phase=swipe]")).toBeVisible();
    }, finish);
    await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
    await expect(page).toHaveURL(/#schedules$/);
    expect(await skyPosition(page)).toEqual(before);
    await expect(page.locator(".home-icon .bird")).toBeVisible();
  }
  await finger(page, from, 160, 0, async () => {
    await capture(page, "swipe-zero-night-320", "allow");
  });
  await expect(page).toHaveURL(/#todo$/);
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
  await capture(page, "swipe-zero-landed-320");
});

test("本文と余白から下部5タブを順に往復でき、両端で折り返さない", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setup(page, "swipe-round-trip");
  await page.goto("/app?swipe=roundtrip#tasks");
  const tabs = ["tasks", "create", "todo", "schedules", "notices"];
  await expect(page.locator("#page-todo")).toHaveAttribute("data-todo-compact", "");
  const nav = page.locator("nav");
  const bounds = await nav.boundingBox();
  let current = 0;
  for (const [next, dir] of [[0, 1], [1, -1], [2, -1], [3, -1], [4, -1],
    [4, -1], [3, 1], [2, 1], [1, 1], [0, 1]]) {
    const y = current === 1 ? await top(page, "create") : 530;
    await finger(page, { x: dir < 0 ? 280 : 110, y }, dir * 166, 0);
    await expect(nav.locator("a[aria-current=page]")).toHaveAttribute("href", "#" + tabs[next]);
    await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
    await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
    expect(await nav.boundingBox()).toEqual(bounds);
    current = next;
  }
});

test("小さな横移動から追従し、往復中は追加のフォームを使い回して確定時に選択肢を用意する", async ({ page }) => {
  const { api } = await setup(page, "swipe-track");
  const parent = await api("", { title: "来月の予定" }, 201);
  const dependency = await api("", { title: "資料の確認" }, 201);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/app?swipe=track#todo");
  const todo = page.locator("#page-todo");
  await expect(todo).toHaveAttribute("data-todo-compact", "");
  const y = await top(page, "todo");
  const origin = (await todo.boundingBox())!.x;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", dx = 0) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 195 + dx, y }] });
  const form = page.locator("#create-editor form");
  const candidate = form.locator('input[name="dependency"][value="' + dependency.id + '"]');
  await touch("touchStart");
  await touch("touchMove", -2);
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  await touch("touchMove", -6);
  await expect.poll(async () => (await todo.boundingBox())!.x, { timeout: 1500 }).toBeCloseTo(origin - 6, 1);
  await touch("touchMove", 112);
  await expect(form).toBeVisible();
  const firstForm = await form.elementHandle();
  for (const dx of [65, 12, 0, -32, -105, -24, 4, 60, 140]) {
    await touch("touchMove", dx);
    await expect.poll(async () => (await todo.boundingBox())!.x).toBeCloseTo(origin + dx, 1);
    expect(await firstForm!.evaluate(el => el.isConnected)).toBe(true);
    await expect(candidate).toHaveCount(0);
  }
  await touch("touchEnd");
  await expect(page).toHaveURL(/#create$/);
  expect(await firstForm!.evaluate(el => el.isConnected)).toBe(true);
  await form.locator(".task-links summary").tap();
  await expect(candidate).toBeVisible();
  await candidate.check();
  await candidate.blur();
  await chooseOption(form.locator("select[name=parentId]"), parent.id);
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await finger(page, { x: 274, y: await top(page, "create") }, -148, 0);
  await expect(page).toHaveURL(/#todo$/);
  await finger(page, { x: 80, y }, 145, 0, undefined, "touchCancel");
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  await expect(form).toHaveCount(0);
  await finger(page, { x: 80, y }, 145, 0);
  await expect(page).toHaveURL(/#create$/);
  await expect(candidate).toBeChecked();
  await expect(form.locator("select[name=parentId]")).toHaveValue(parent.id);
  await cdp.detach();
});

test("横移動中に2本目の指が触れたらプレビューを閉じ、次の操作で再び動かせる", async ({ page }) => {
  await setup(page, "swipe-multi-touch-" + test.info().repeatEachIndex);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/app?swipe=pinch#todo");
  await expect(page.locator("#page-todo")).toHaveAttribute("data-todo-compact", "");
  const y = await top(page, "todo");
  const cdp = await page.context().newCDPSession(page);
  const first = { id: 0, x: 290, y };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...first, x: 145 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [first] });
  await expect(page.locator("#create-editor form")).toBeVisible();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first, { id: 1, x: 75, y }] });
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
  await expect(page.locator("#create-editor form, [data-tab-swipe-neighbor], .todo-flight-stage")).toHaveCount(0);
  await expect(page).toHaveURL(/#todo$/);
  await finger(page, { x: 270, y }, -143, 0);
  await expect(page).toHaveURL(/#schedules$/);
});

test("初回読込の完了前に作成タブをプレビューしても、取得完了後にフォームを表示する", async ({ page }) => {
  await setup(page, "swipe-create-hydrate-" + test.info().repeatEachIndex);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  let releaseBoard!: () => void;
  const gate = new Promise<void>(resolve => { releaseBoard = resolve; });
  await page.route("**/api/tasks/board", async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  try {
    await page.goto("/app?swipe=hydrate#todo");
    await expect(page.locator("#page-todo")).toHaveAttribute("data-todo-loading", "");
    const y = await top(page, "todo");
    const loading = page.locator('#create-editor .board-load[role="status"]');
    await finger(page, { x: 145, y }, 145, 0, async () => {
      await expect(page.locator("#page-create")).toHaveAttribute("data-tab-swipe-neighbor", "");
      await expect(loading).toBeVisible();
    }, "touchCancel");
    await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
    await expect(loading).toHaveCount(0);
    await finger(page, { x: 145, y }, 145, 0, async () => {
      await expect(page.locator("#page-create")).toHaveAttribute("data-tab-swipe-neighbor", "");
      await expect(loading).toBeVisible({ timeout: 3000 });
      await expect(page.locator("#create-editor form")).toHaveCount(0);
      releaseBoard();
      await expect(page.locator("#create-editor form")).toBeVisible({ timeout: 4000 });
      await capture(page, "create-preview-hydrated-390", "allow");
    });
    await expect(page).toHaveURL(/#create$/);
    await expect(page.locator("#create-editor form")).toBeVisible();
  } finally {
    releaseBoard();
  }
});

test.describe("マウスでの操作", () => {
  test.use({ isMobile: false, hasTouch: false });
  test("狭いウィンドウでもマウスドラッグをタブ移動にしない", async ({ page }) => {
    await setup(page, "board-drag-desktop");
    await page.goto("/app?swipe=desktop#todo");
    const y = await top(page, "todo");
    await page.mouse.move(195, y);
    await page.mouse.down();
    for (const x of [50, 340, 50, 340]) {
      await page.mouse.move(x, y, { steps: 12 });
      await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
    }
    await page.mouse.up();
    await expect(page).toHaveURL(/#todo$/);
    await expect(page.locator("#page-todo")).toBeVisible();
  });
});

test("Todoの初回取得中も定期へ移動でき、戻ると届いた確認に返信を入力できる", async ({ page }) => {
  const { ask } = await setup(page, "swipe-loading");
  await ask("会場の確認");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const gate = Promise.withResolvers<void>();
  await page.route("**/api/tasks/board", async route => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  const todo = page.locator("#page-todo");
  try {
    await page.goto("/app?swipe=loading#todo");
    await expect(todo).toHaveAttribute("data-todo-loading", "");
    await expect(page.locator(".todo-flight-stage")).toHaveCount(1);
    await finger(page, { x: 260, y: await top(page, "todo") }, -166, 0, async () => {
      await expect(page.locator("[data-tab-swipe-neighbor]")).toHaveAttribute("id", "page-schedules");
      await expect(page).toHaveURL(/#todo$/);
    });
    await expect(page).toHaveURL(/#schedules$/);
    await expect(page.locator("#page-schedules")).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
    await expect(page.locator("[data-tab-swipe-neighbor], .todo-flight-stage")).toHaveCount(0);
  } finally {
    gate.resolve();
  }
  await expect(page.locator("#badge")).toHaveText("1");
  await expect(page).toHaveURL(/#schedules$/);
  await page.goBack();
  await expect(page).toHaveURL(/#todo$/);
  await expect(todo).not.toHaveAttribute("data-todo-loading");
  await expect(todo.locator(".deck h1")).toHaveText("会場の確認");
  const reply = todo.locator(".reply textarea");
  await reply.fill("確認しました");
  await expect(reply).toHaveValue("確認しました");
});

test("指を離さず左右に何度切り返しても、最初の方向に関係なく最後の側に着地する", async ({page}) => {
  await setup(page, "swipe-reverse-direction");
  await page.emulateMedia({reducedMotion:"no-preference"});
  const session = await page.context().newCDPSession(page);
  for (const first of [-1, 1]) {
    await page.goto("/app?reverse="+first+"#todo");
    const todo = page.locator("#page-todo");
    await expect(todo).toBeVisible();
    // The empty Todo's flight destination exists only after the board has loaded.
    await expect(todo).toHaveAttribute("data-todo-compact", "");
    const initial = (await todo.boundingBox())!.x;
    const history = await page.evaluate(() => window.history.length);
    const y = await top(page,"todo");
    const side = (direction:number) => direction < 0 ? "schedules" : "create";
    await session.send("Input.dispatchTouchEvent", {type:"touchStart",touchPoints:[{x:195,y}]});
    for (const direction of [first,-first,first,-first]) {
      const dx = direction * 142;
      await session.send("Input.dispatchTouchEvent", {type:"touchMove",touchPoints:[{x:195+dx,y}]});
      await expect.poll(async () => (await todo.boundingBox())!.x).toBeCloseTo(initial + dx, 1);
      await expect(page.locator("[data-tab-swipe-neighbor]")).toHaveAttribute("id","page-"+side(direction));
      await expect(page.locator("#page-"+side(-direction))).toBeHidden();
      await expect(page).toHaveURL(/#todo$/);
      await expect(page.locator(".todo-flight-stage[data-phase=swipe]")).toHaveCount(1);
      expect(+await page.locator("#mobile-sky").evaluate(el => el.style.getPropertyValue("--sky-index")))
        .toBeCloseTo(2 - dx / 390, 3);
    }
    await session.send("Input.dispatchTouchEvent", {type:"touchEnd",touchPoints:[]});
    await expect(page).toHaveURL(new RegExp("#" + side(-first) + "$"));
    await expect(page.locator("[data-tab-swipe-neighbor], .todo-flight-stage")).toHaveCount(0);
    expect(await page.evaluate(() => window.history.length)).toBe(history + 1);
  }
  await session.detach();
});

test("移動中の画面をその位置でつかみ、連続で送っても通過したタブを開かない", async ({ page }) => {
  await setup(page, "swipe-continuous");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/app?swipe=continuous#tasks");
  const list = page.locator("#page-tasks");
  await expect(list).toBeVisible();
  const y = 530;
  const history = await page.evaluate(() => window.history.length);
  const left = () => list.evaluate(el => el.getBoundingClientRect().left);
  const origin = await left();
  // Advance the settling frames explicitly so even a slow CI runner re-grabs mid-flight.
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 250));
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await touch("touchStart", 310);
  await touch("touchMove", 128);
  await touch("touchEnd");
  await page.clock.runFor(64);
  const moving = await left();
  expect(moving).toBeLessThan(origin - 182);
  expect(moving).toBeGreaterThan(origin - 390);
  await touch("touchStart", 310);
  await page.clock.runFor(120);
  expect(await left()).toBeCloseTo(moving, 1);
  await touch("touchMove", 78);
  await expect.poll(left).toBeCloseTo(moving - 232, 1);
  await expect(page.locator("#page-todo")).toHaveAttribute("data-tab-swipe-neighbor", "");
  await expect(page.locator(".todo-flight-stage[data-phase=swipe]")).toHaveCount(1);
  await expect(page).toHaveURL(/#tasks$/);
  await touch("touchEnd");
  await page.clock.runFor(500);
  await expect(page).toHaveURL(/#todo$/);
  expect(await page.evaluate(() => window.history.length)).toBe(history + 1);
  await expect(page.locator("[data-tab-swipe-neighbor], .todo-flight-stage")).toHaveCount(0);

  // Reversing a second swipe must take the same route back without an extra history entry.
  const todo = page.locator("#page-todo");
  const x = await todo.evaluate(el => el.getBoundingClientRect().left);
  await touch("touchStart", 295);
  await touch("touchMove", 150);
  await touch("touchEnd");
  await page.clock.runFor(48);
  const partial = await todo.evaluate(el => el.getBoundingClientRect().left);
  await touch("touchStart", 70);
  await touch("touchMove", 195);
  await expect.poll(async () => todo.evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(partial + 125, 1);
  await touch("touchEnd");
  await page.clock.runFor(500);
  expect(await todo.evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(x, 1);
  await expect(page).toHaveURL(/#todo$/);
  expect(await page.evaluate(() => window.history.length)).toBe(history + 1);
  await expect(page.locator("[data-tab-swipe-neighbor], .todo-flight-stage")).toHaveCount(0);
  // Move freely through the center in a single stroke, then continue to the last tab.
  await touch("touchStart", 188);
  await touch("touchMove", 320);
  await expect(page.locator("#page-create")).toHaveAttribute("data-tab-swipe-neighbor", "");
  await touch("touchMove", 47);
  await expect(page.locator("#page-create")).toBeHidden();
  await expect(page.locator("#page-schedules")).toHaveAttribute("data-tab-swipe-neighbor", "");
  await touch("touchEnd");
  await page.clock.runFor(70);
  await touch("touchStart", 314);
  await touch("touchMove", 62);
  await touch("touchEnd");
  await page.clock.runFor(500);
  await expect(page).toHaveURL(/#notices$/);
  await expect(page.locator("[data-tab-swipe-neighbor], .todo-flight-stage")).toHaveCount(0);
  await expect(page.locator("#notice-page-list #todo-notices")).toHaveCount(1);
  expect(await page.evaluate(() => window.history.length)).toBe(history + 2);
  await cdp.detach();
});

test("追加画面が指について現れてから確定し、固定バーと履歴を保つ", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setup(page, "adjacent-board-tab");
  await page.goto("/app?swipe=adjacent#tasks");
  const list = page.locator("#page-tasks");
  const create = page.locator("#page-create");
  await expect(list).toBeVisible();
  const nav = page.getByRole("navigation", { name: "メイン" });
  const bounds = await nav.boundingBox();
  await finger(page, { x: 246, y: await top(page, "tasks") }, -148, 2, async () => {
    await expect(page).toHaveURL(/#tasks$/);
    await expect(create).toHaveAttribute("data-tab-swipe-neighbor", "");
    expect(await create.evaluate(el => (el as HTMLElement).inert)).toBe(true);
    expect(await create.evaluate(el => el.getBoundingClientRect().left)).toBeLessThan(300);
    expect(await list.evaluate(el => el.getBoundingClientRect().left)).toBeLessThan(-100);
    expect(await nav.boundingBox()).toEqual(bounds);
    await expect(page.locator("#board-pull-refresh")).toBeHidden();
    await capture(page, "board-tab-swipe-midflight-390");
  });
  await expect(page).toHaveURL(/#create$/);
  await expect(create.getByRole("heading", { name: "作成", exact: true })).toBeFocused();
  await expect(nav.getByRole("link", { name: "タスクを追加" })).toHaveAttribute("aria-current", "page");
  await expect(create).not.toHaveAttribute("data-tab-swipe-neighbor");
  const draft = create.locator("textarea").first();
  await draft.fill("未送信の下書き");
  await draft.blur();
  await finger(page, { x: 67, y: await top(page, "create") }, 130, 0);
  await expect(page).toHaveURL(/#tasks$/);
  await page.goBack();
  await expect(page).toHaveURL(/#create$/);
  await expect(draft).toHaveValue("未送信の下書き");
});

test("作成フォームの編集中でない欄から左右に移動でき、タップと編集中の操作を保つ", async ({ page }) => {
  await setup(page, "swipe-create-fields");
  await page.goto("/app?swipe=fields#create");
  const form = page.locator("#create-editor");
  const draft = form.locator("textarea");
  const project = form.getByRole("combobox", { name:"プロジェクト" });
  const middle = async (field: typeof draft) => {
    const box = (await field.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  await expect(draft).toBeVisible();
  await draft.tap();
  await expect(draft).toBeFocused();
  await draft.fill("保存前の内容");
  await finger(page, await middle(draft), -140, 0);
  await expect(draft).toBeFocused();
  await expect(page).toHaveURL(/#create$/);
  await draft.blur();
  await finger(page, await middle(draft), -140, 0, async () => {
    await expect(page.locator("#page-todo")).toHaveAttribute("data-tab-swipe-neighbor", "");
    await capture(page, "swipe-create-description-390", "allow");
  });
  await expect(page).toHaveURL(/#todo$/);
  await page.goBack();
  await expect(draft).toHaveValue("保存前の内容");
  await expect(project).toBeVisible();
  await finger(page, await middle(project), 140, 0);
  await expect(page).toHaveURL(/#tasks$/);
});

test("短い横操作と端からの操作、指の中断は移動しない。縦引きと動きを減らす設定を保つ", async ({ page }) => {
  await setup(page, "safe-board-tab");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/app?swipe=safe#schedules");
  const nav = page.getByRole("navigation", { name: "メイン" });
  await expect(nav.getByRole("link", { name: "定期タスク" })).toHaveAttribute("aria-current", "page");
  const y = await top(page, "schedules");
  const notice = page.locator("#page-notices");
  await finger(page, { x: 245, y }, -50, 0, async () => {
    await expect(notice).toHaveAttribute("data-tab-swipe-neighbor", "");
  });
  await expect(notice).toBeHidden();
  await finger(page, { x: 377, y }, -149, 0);
  await expect(page).toHaveURL(/#schedules$/);
  await finger(page, { x: 245, y }, -149, 0, undefined, "touchCancel");
  await expect(notice).toBeHidden();
  await expect(page).toHaveURL(/#schedules$/);
  await finger(page, { x: 90, y }, 0, 115, async () => {
    await expect(page.locator("#board-pull-refresh")).toHaveAttribute("data-state", "armed");
  });
  await expect(page).toHaveURL(/#schedules$/);
  await expect(page.locator("#board-pull-refresh")).toBeHidden();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await finger(page, { x: 246, y: await top(page, "schedules") }, -156, 0, async () => {
    await expect(notice).toBeHidden();
  });
  await expect(page).toHaveURL(/#notices$/);
  await expect(notice).toBeVisible();
});

test("定期予定のカードを左右にスワイプでき、短い操作では移動せずタップは詳細を開く", async ({ page }) => {
  const { agent, origin } = await setup(page, "swipe-schedule-card-" + test.info().repeatEachIndex);
  const response = await page.request.post("/api/tasks/schedules", {
    headers: { origin },
    data: {
      title: "明日の予約を確認", agentId: agent.id, time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 7, minute: 0 },
      brief: { goal: "予約を確認", work: "予約表を集計", done: "件数を報告" },
    },
  });
  expect(response.ok()).toBe(true);
  await page.goto("/app?swipe=plan#schedules");
  const card = page.locator("#plans a.plan-summary");
  await expect(card).toBeVisible();
  await card.tap();
  await expect(page).toHaveURL(/#schedules\/plan\//);
  await page.goBack();
  await expect(card).toBeVisible();
  const center = async () => {
    const box = (await card.boundingBox())!;
    return { x: 192, y: box.y + 29 };
  };
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await finger(page, await center(), -48, 0);
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe", "");
  await expect(page).toHaveURL(/#schedules$/);
  await finger(page, await center(), -144, 4, async () => {
    await expect(page.locator("#page-notices")).toHaveAttribute("data-tab-swipe-neighbor", "");
    await capture(page, "schedule-swipe-390", "allow");
  });
  await expect(page).toHaveURL(/#notices$/);
  const tab = page.getByRole("link", { name: "定期タスク", exact: true });
  await tab.click();
  await expect(card).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await finger(page, await center(), 138, 6);
  await expect(page).toHaveURL(/#todo$/);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-current", "page");
  await expect(card).toBeVisible();
  await card.tap();
  await expect(page).toHaveURL(/#schedules\/plan\//);
});

test("定期の長いタイムラインは縦スクロールし、予定を横に引くとタブが動く", async ({page}) => {
  const {api} = await setup(page, "swipe-day-timeline-" + test.info().repeatEachIndex);
  for (let i=1; i<=5; i++) await api("", {title:"会場のチェック " + i}, 201);
  await page.route("**/api/tasks/board",async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.schedules = data.tasks.map((task:{id:string;title:string;scheduleId:string;scheduledAt:string}, i:number) => {
      task.scheduleId = task.id;
      task.scheduledAt = data.today + "T" + (10+i) + ":00:00+09:00";
      return {id:task.id,title:task.title,enabled:true,timeZone:"Asia/Tokyo",rule:{frequency:"daily",minute:0,hour:10+i}};
    });
    await route.fulfill({response,json:data});
  });
  await page.setViewportSize({width:390,height:660});
  await page.goto("/app?motion=day#schedules");
  await page.locator("#day-timeline summary").tap();
  const list = page.locator(".timeline-list");
  await expect(list).toBeVisible();
  const top = (await list.boundingBox())!.y;
  await finger(page, {x:190,y:top+124}, 4, -96);
  await expect.poll(() => list.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await expect(page).toHaveURL(/#schedules$/);
  await expect(list.locator("a").last()).toBeAttached();
  await finger(page, {x:225,y:top+78}, -148, 0);
  await expect(page).toHaveURL(/#notices$/);
});

for (const width of [320, 390]) test("作成ボタン上から縦スクロールと横移動を使い分ける " + width, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 320 ? 640 : 780 });
  await setup(page, "create-control-" + width + "-" + test.info().repeatEachIndex, { open: true });
  await page.locator('nav a[href="#create"]').tap();
  const form = page.locator("#create-editor");
  const links = form.locator(".task-links > summary");
  const drawing = form.locator(".drawing > .drawing-head");
  const choose = form.locator(".drawing [data-choose]");
  const submit = form.locator("footer button[type=submit]");
  const center = async (control: typeof links) => {
    await control.evaluate(el => el.scrollIntoView({block:"center", behavior:"instant"}));
    const box = (await control.boundingBox())!;
    return { x:box.x + box.width/2, y:box.y + box.height/2 };
  };
  let pickers = 0;
  page.on("filechooser", () => pickers++);
  await form.getByLabel("タイトル").fill("週次メモの整理");
  await form.getByLabel("タイトル").blur();
  const start = await center(links);
  await finger(page, { x:25, y:start.y }, 115, 0, async () => {
    await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  });
  await expect(page).toHaveURL(/#create$/);
  await capture(page,"controls-" + width);
  await finger(page, start, -115, 9, async () => {
    await expect(page.locator("#page-todo")).toHaveAttribute("data-tab-swipe-neighbor", "");
    await capture(page,"links-drag-" + width,"allow");
  });
  await expect(page).toHaveURL(/#todo$/);
  await page.goBack();
  await expect(page).toHaveURL(/#create$/);
  await expect(form.getByLabel("タイトル")).toHaveValue("週次メモの整理");
  await expect(form.locator(".task-links")).not.toHaveAttribute("open");
  await links.tap();
  await expect(form.locator(".task-links")).toHaveAttribute("open");
  await links.press("Enter");
  await expect(form.locator(".task-links")).not.toHaveAttribute("open");
  await expect(choose).toBeVisible();
  const point = await center(drawing);
  const scroll = await page.evaluate(() => scrollY);
  await finger(page, point, 5, 150);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(scroll - 30);
  expect(pickers).toBe(0);
  await finger(page, await center(drawing), 110, 0, async () => {
    await expect(page.locator("#page-tasks")).toHaveAttribute("data-tab-swipe-neighbor", "");
    await capture(page,"drawing-drag-" + width,"allow");
  }, "touchCancel");
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  expect(pickers).toBe(0);
  await finger(page, await center(choose), -7, 0, async () => {
    await expect(page.locator("html")).toHaveAttribute("data-tab-swipe");
  });
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  expect(pickers).toBe(0);
  await finger(page, await center(choose), -45, 1, async () => {
    await expect(page.locator("html")).toHaveAttribute("data-tab-swipe");
  });
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  await form.locator("form").evaluate(el => el.addEventListener("submit", () => {
    el.dataset.unexpectedSubmit = "true";
  }, true));
  await finger(page, await center(submit), -110, 3, async () => {
    await expect(page.locator("html")).toHaveAttribute("data-tab-swipe");
  }, "touchCancel");
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  await expect(form.locator("form")).not.toHaveAttribute("data-unexpected-submit");
  expect(pickers).toBe(0);
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), choose.tap()]);
  expect(pickers).toBe(1);
  const image = new PNG({width:32, height:32});
  image.data.fill(255);
  await picker.setFiles({name:"見本.png", mimeType:"image/png", buffer:PNG.sync.write(image)});
  const edit = form.locator(".drawing-edit");
  await expect(edit).toBeVisible();
  await finger(page, await center(edit), 115, 2, async () => {
    await expect(page.locator("html")).toHaveAttribute("data-tab-swipe");
  }, "touchCancel");
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await edit.press("Enter");
  const editor = page.getByRole("dialog", { name:"画像に書き込む" });
  await editor.locator("[data-cancel]").click();
  await page.emulateMedia({ reducedMotion:"reduce" });
  await finger(page, await center(submit), -6, 0);
  await expect(form.locator("form")).not.toHaveAttribute("data-unexpected-submit");
  await finger(page, await center(choose), -6, 0);
  await finger(page, await center(choose), 120, 0, async () => {
    await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  });
  await expect(page).toHaveURL(/#tasks$/);
  expect(pickers).toBe(1);
});

for (const width of [320, 390]) test("返信待ち0件の「タスク一覧へ」は横に引くと隣タブに移動し、タップで一覧を開く " + width, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 320 ? 640 : 780 });
  await setup(page, "empty-link-" + width + "-" + test.info().repeatEachIndex);
  await seedDisplay(page, { theme: width === 320 ? "dark" : "light", sky: "off" });
  await page.goto("/app?empty-link#todo");
  const todo = page.locator("#page-todo[data-todo-compact]");
  const link = todo.getByRole("link", { name:"タスク一覧へ" });
  const html = page.locator("html");
  const center = async () => {
    await expect(link).toBeVisible();
    const box = (await link.boundingBox())!;
    return { x:box.x + box.width/2, y:box.y + box.height/2 };
  };
  await expect(todo.locator("#todo-greeting-count")).toContainText("返信待ち 0件");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await link.evaluate(el => el.addEventListener("click", () => { el.dataset.activated = "yes"; }));
  await capture(page, "empty-" + width);
  const dir = width === 320 ? 1 : -1;
  const destination = dir > 0 ? "create" : "schedules";
  await finger(page, await center(), 120 * dir, 4, async () => {
    const neighbor = page.locator("#page-" + destination);
    await expect(neighbor).toHaveAttribute("data-tab-swipe-neighbor", "");
    expect(Math.abs((await neighbor.boundingBox())!.x)).toBeLessThan(width - 80);
    await expect(page.locator(".todo-flight-stage[data-phase=swipe]")).toHaveCount(1);
    await capture(page, "empty-drag-" + width, "allow");
  }, "touchCancel");
  await expect(html).not.toHaveAttribute("data-tab-swipe");
  await expect(page).toHaveURL(/#todo$/);
  await finger(page, await center(), -dir * 42, 0, async () => {
    await expect(html).toHaveAttribute("data-tab-swipe");
  });
  await expect(html).not.toHaveAttribute("data-tab-swipe");
  await finger(page, await center(), 4, -110);
  await expect(page).toHaveURL(/#todo$/);
  await finger(page, { x:12, y:(await center()).y }, 115, 0);
  await expect(page).toHaveURL(/#todo$/);

  const cdp = await page.context().newCDPSession(page);
  const point = { id:0, ...await center() };
  await cdp.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[point]});
  point.x += 102;
  await cdp.send("Input.dispatchTouchEvent", {type:"touchMove", touchPoints:[point]});
  await expect(html).toHaveAttribute("data-tab-swipe");
  await cdp.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[point, {id:1,x:74,y:point.y}]});
  await expect(html).not.toHaveAttribute("data-tab-swipe");
  await cdp.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
  await cdp.detach();
  await expect(page.locator("[data-tab-swipe-neighbor], .todo-flight-stage")).toHaveCount(0);
  await expect(page).toHaveURL(/#todo$/);

  await page.emulateMedia({reducedMotion:"reduce"});
  await finger(page, await center(), 6, 0);
  await expect(link).not.toHaveAttribute("data-activated");
  await expect(page).toHaveURL(/#todo$/);
  await link.tap();
  await expect(page).toHaveURL(/#tasks$/);
  await page.goBack();
  await expect(page).toHaveURL(/#todo$/);
  await finger(page, await center(), -dir * 124, 1, async () => {
    await expect(html).not.toHaveAttribute("data-tab-swipe");
  });
  await expect(page).toHaveURL(dir > 0 ? /#schedules$/ : /#create$/);
  await page.goBack();
  await expect(page).toHaveURL(/#todo$/);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await finger(page, await center(), dir * 124, 0);
  await expect(page).toHaveURL(new RegExp("#" + destination + "$"));
});

test("高さが足りない0件Todoで一覧ボタンから縦にスクロールし、Enterで一覧を開く", async ({page}) => {
  await page.setViewportSize({width:390, height:360});
  await setup(page, "empty-link-scroll");
  await page.goto("/app?empty-scroll#todo");
  const link = page.locator("#todo-compact-actions").getByRole("link", {name:"タスク一覧へ"});
  await expect(link).toBeVisible();
  await link.evaluate(el => el.scrollIntoView({block:"center", behavior:"instant"}));
  const before = await page.evaluate(() => scrollY);
  expect(before).toBeGreaterThan(40);
  const box = (await link.boundingBox())!;
  const point = {x:box.x + box.width/2, y:box.y + box.height/2};
  expect(await link.evaluate((el,p) => el.contains(document.elementFromPoint(p.x,p.y)),point)).toBe(true);
  await finger(page, point, 4, 100);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(before - 25);
  await expect(page).toHaveURL(/#todo$/);
  await link.press("Enter");
  await expect(page).toHaveURL(/#tasks$/);
});

for (const [tab, width, destination, dx, field] of [
  ["tasks", 390, "create", -125],
  ["create", 320, "tasks", 110, "プロジェクト"],
  ["create", 390, "tasks", 120, "担当"],
] as const) test("共通の横移動とタップを使い分ける " + tab + (field ?? ""), async ({page}) => {
  await page.setViewportSize({width, height:780});
  await setup(page, "common-swipe-" + tab + width);
  await page.goto("/app?common-swipe#" + tab);
  const panel = page.locator("#page-" + tab);
  const control = tab === "tasks"
    ? panel.getByRole("button", {name:/^絞り込み/})
    : panel.getByRole("combobox", {name:field});
  const popup = page.getByRole(tab === "tasks" ? "dialog" : "listbox");
  await expect(control).toBeVisible();
  await control.scrollIntoViewIfNeeded();
  const box = (await control.boundingBox())!;
  const point = {x:box.x + box.width/2, y:box.y + box.height/2};
  await capture(page, "control-" + width);
  await finger(page, point, dx, 2, async () => {
    await expect(page.locator("#page-" + destination)).toHaveAttribute("data-tab-swipe-neighbor", "");
    await capture(page, "control-drag-" + width, "allow");
  }, "touchCancel");
  await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
  // A media change notification may arrive between touchstart and the
  // first move. Force that order instead of relying on the browser clock.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[point]});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  await cdp.send("Input.dispatchTouchEvent", {type:"touchMove",
    touchPoints:[{x:point.x + Math.sign(dx)*6, y:point.y}]});
  await cdp.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
  await cdp.detach();
  await expect(popup).toHaveCount(0);
  await finger(page, point, Math.sign(dx)*6, 0);
  await expect(popup).toHaveCount(0);
  await control.tap();
  await expect(popup).toBeVisible();
  await finger(page, point, dx, 0);
  await expect(page).toHaveURL(new RegExp("#" + tab + "$"));
  await page.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await control.press("Enter");
  await expect(popup).toBeVisible();
  await page.keyboard.press("Escape");
  await finger(page, point, dx, 0);
  await expect(page).toHaveURL(new RegExp("#" + destination + "$"));
});

test("検索の変換中と横スクロールできる操作列ではタブが動かない", async ({page}) => {
  await setup(page, "swipe-search");
  await page.goto("/app?swipe-search#tasks");
  const bar = page.getByRole("group", {name:"タスクの検索と絞り込み"});
  const field = bar.getByRole("searchbox");
  await field.tap();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {text:"けん", selectionStart:2, selectionEnd:2});
  const box = (await field.boundingBox())!;
  const point = {x:box.x + box.width*.8, y:box.y + box.height/2};
  await finger(page, point, -125, 0);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("けん");
  await cdp.send("Input.insertText", {text:"検索"});
  await cdp.detach();
  await field.blur();
  // Exercise both sides of the overflow check on the same real toolbar.
  const style = await page.addStyleTag({content:
    '.task-filter-bar {overflow-x:auto;width:100%;display:flex} .task-filter-bar__query {flex:0 0 78%} .task-filter-bar::after {content:"";display:block;min-width:600px}'});
  await finger(page, point, -125, 0);
  await expect.poll(() => bar.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await expect(page).toHaveURL(/#tasks$/);
  await bar.evaluate(el => el.scrollTo({left:0, behavior:"instant"}));
  await style.evaluate(el => el.parentNode!.removeChild(el));
  await finger(page, point, -125, 0);
  await expect(page).toHaveURL(/#create$/);
});

for (const width of [320, 390, 1280]) test("日カレンダーは複数予定を時刻軸と現在線から分離する " + width, async ({page}) => {
  await page.setViewportSize({width, height:width === 1280 ? 960 : 844});
  await setup(page, "calendar-row-" + width);
  await seedDisplay(page, width === 320 ? {theme:"dark",textSize:"largest"} : {theme:"light"});
  await page.emulateMedia({reducedMotion:"reduce"});
  const today = new Date(Date.now()+9*3600000).toISOString().slice(0,10);
  await page.clock.setFixedTime(new Date(today+"T10:10:00+09:00"));
  const events = ["09:05","09:15","09:50","11:00","11:25"].map((time,i)=>({
    time, title:["朝の集計","新しい展示会の準備状況と長い確認項目の整理","進捗確認","注文の確認","資料整理"][i],
    agentName:"テスト担当",scheduleId:String(i),kind:"planned",
  }));
  await page.route("**/schedules/calendar?*", route=>route.fulfill({json:{today,days:{[today]:events}}}));
  await page.goto("/app#schedules");
  await page.locator('[data-sched-view="calendar"]').click();
  await expect(page.locator(".sched-cal-cell").first()).toBeVisible();
  const stage = page.locator("[data-calendar-stage]");
  const size = () => stage.evaluate(el=>[el.clientWidth,el.getBoundingClientRect().height]);
  const month = await size();
  await page.locator('[data-cal-zoom="day"]').click();
  const list = stage.locator(".sched-cal-timeline");
  const now = list.locator('[data-now="true"] .sched-cal-tl-line');
  await expect(now).toBeVisible();
  await expect(now).toHaveCSS("background-color","rgb(239, 68, 68)");
  await expect(list.locator(".sched-cal-event__time")).toHaveText(events.map(e=>e.time));
  await expect(stage).toHaveCSS("height","404px");
  expect(await size()).toEqual(month);
  await stage.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await now.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await capture(page,"calendar-lanes-"+width);
  const geometry = async () => list.evaluate(el=>{
    const rows = [...el.querySelectorAll(".sched-cal-tl-row")];
    const cards = [...el.querySelectorAll(".sched-cal-event")];
    const line = el.querySelector('[data-now] .sched-cal-tl-line')!.getBoundingClientRect();
    return {
      overflow:el.scrollWidth-el.clientWidth,
      minHit:Math.min(...cards.map(c=>c.clientHeight)),
      gap:Math.min(...cards.map(c=>Math.max(c.getBoundingClientRect().top-line.bottom,line.top-c.getBoundingClientRect().bottom))),
      fits:rows.every(row=>{
        const box = row.getBoundingClientRect();
        const hour = row.querySelector(".sched-cal-tl-hour")!.getBoundingClientRect();
        return [...row.querySelectorAll(".sched-cal-event,.sched-cal-tl-line")].every(c=>{
          const rect = c.getBoundingClientRect();
          return rect.left>=hour.right && rect.top>=box.top-0.1 && rect.bottom<=box.bottom+0.1;
        });
      }),
    };
  });
  const before = await geometry();
  console.log(width,month,before);
  expect(before.gap).toBeGreaterThan(0);
  expect(before.fits).toBe(true);
  expect(before.overflow).toBe(0);
  expect(before.minHit).toBeGreaterThanOrEqual(44);
  if (width === 1280) {
    await page.locator('[data-cal-shift="1"]').click();
    await expect(list.locator(".sched-cal-event")).toHaveCount(0);
    await expect(list.locator(".sched-cal-tl-line")).toHaveCount(15);
    await expect(now).toHaveCount(0);
    expect(await size()).toEqual(month);
    await page.locator("[data-cal-today]").click();
    await expect(now).toBeVisible();
    await expect(list.locator(".sched-cal-event")).toHaveCount(5);
  }
  if (width < 1280) {
    const card = list.locator(".sched-cal-event").nth(3);
    const box = (await card.boundingBox())!;
    const point = {x:box.x+box.width*0.8,y:box.y+box.height/2};
    const scroll = () => list.evaluate(el=>el.scrollTop);
    const initial = await scroll();
    await finger(page,point,2,-85);
    await expect.poll(scroll).toBeGreaterThan(initial);
    await expect(page).toHaveURL(/#schedules$/);
    expect((await geometry()).fits).toBe(true);
    await now.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    // The stage reserves gestures for pinch. Outside it, the same drag switches tabs.
    await finger(page,point,-155,1,async ()=>{
      await expect(page.locator("html")).not.toHaveAttribute("data-tab-swipe");
    });
    await expect(page).toHaveURL(/#schedules$/);
    await expect(now).toBeVisible();
    const toolbar = (await page.locator(".sched-cal-toolbar").boundingBox())!;
    await finger(page,{x:width-75,y:toolbar.y+30},-155,1);
    await expect(page).toHaveURL(/#notices$/);
  }
});
