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
