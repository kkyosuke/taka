import { expect, test, type Page } from "@playwright/test";
import { capture, setup } from "./workflow";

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
  await page.evaluate(() => localStorage.setItem("taka.display.v1",
    JSON.stringify({ companion: "akane", theme: "light", sky: "off" })));
  await page.goto("/?swipe=card#todo");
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
  for (const [other, direction] of [["schedules", -1], ["create", 1]] as const) {
    await finger(page, { x: direction < 0 ? 274 : 116, y: 270 }, direction * 108, 0, async () => {
      await checkFlight();
      expect((await todo.boundingBox())!.x).toBeCloseTo(left + direction * 108, 1);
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
      expect(await nav.boundingBox()).toEqual(bounds);
      expect(await top(page, other)).toBe(y);
      expect(await top(page, "todo")).toBe(y);
      const mid = await skyPosition(page);
      expect(mid.sun).toBeCloseTo(sky.sun / 2, 0);
      expect((mid.clouds - sky.clouds) * -direction).toBeCloseTo(27.3, 0);
      await expect(bird).toBeVisible();
      await expect(page.locator(".todo-perched-bird, .home-icon .bird").filter({ visible: true })).toHaveCount(0);
      await checkFlight();
      expect((await todo.boundingBox())!.x).toBeCloseTo(left + direction * 195, 1);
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
  await page.evaluate(() => localStorage.setItem("taka.display.v1",
    JSON.stringify({ companion: "nagi", theme: "dark", sky: "off" })));
  await page.goto("/?swipe=empty#schedules");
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
  await page.goto("/?swipe=roundtrip#tasks");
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

test("追加画面が指について現れてから確定し、固定バーと履歴を保つ", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setup(page, "adjacent-board-tab");
  await page.goto("/?swipe=adjacent#tasks");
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
  await page.goto("/?swipe=fields#create");
  const form = page.locator("#create-editor");
  const draft = form.locator("textarea");
  const project = form.locator("select[name=projectId]");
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
  await page.goto("/?swipe=safe#schedules");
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
