import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";

test.use({
  viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true,
  reducedMotion: "reduce",
});

test("スマホは短いTodoと長い一覧の上下端でメニューを固定し、通常スクロールを維持する", async ({ page }) => {
  const { api } = await setup(page, "board-vertical-overscroll");
  for (let n = 1; n <= 10; n++) {
    const { id } = await api("", { title: `表示確認用の依頼 ${n}` }, 201);
    await api("/" + id + "/claim", { assignedOnly: false });
  }
  await page.goto("/app?overscroll-check#todo");
  await expect(page.getByText("お疲れさま！", { exact: true })).toBeVisible();
  const root = page.locator("html");
  await expect(root).toHaveCSS("overscroll-behavior-y", "none");
  await expect(root).toHaveCSS("overscroll-behavior-x", "auto");

  const cdp = await page.context().newCDPSession(page);
  const drag = async (distance: number) => {
    const point = (y: number) => [{ x: 28, y }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(390) });
    for (let step = 1; step <= 8; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove", touchPoints: point(390 + distance * step / 8),
      });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const geometry = () => page.evaluate(() => {
    const header = document.querySelector("body > header")!.getBoundingClientRect();
    const nav = document.querySelector('nav[aria-label="メイン"]')!.getBoundingClientRect();
    const root = document.scrollingElement!;
    return { top: Math.round(header.top), bottom: Math.round(nav.bottom),
      height: innerHeight, scroll: Math.round(scrollY), max: root.scrollHeight - root.clientHeight };
  });
  const fixed = async () => {
    const box = await geometry();
    expect(box.top).toBe(0);
    expect(box.bottom).toBe(box.height);
    return box;
  };

  await drag(220);
  expect((await fixed()).scroll).toBe(0);
  await capture(page, "todo-no-overscroll");
  await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "タスク一覧" }).tap();
  await expect(page.getByRole("heading", { name: "タスク一覧" })).toBeVisible();
  await expect(page.getByRole("link", { name: "表示確認用の依頼 10", exact: true })).toBeVisible();
  const start = await fixed();
  expect(start.max).toBeGreaterThan(300);
  await drag(-210);
  await expect.poll(async () => (await geometry()).scroll).toBeGreaterThan(30);
  await fixed();
  await page.evaluate(() => scrollTo({ top: document.scrollingElement!.scrollHeight, behavior: "instant" }));
  await expect.poll(async () => { const p = await geometry(); return p.max - p.scroll; }).toBe(0);
  await drag(-180);
  const end = await fixed();
  expect(end.scroll).toBe(end.max);
  await capture(page, "task-list-no-overscroll");

  await page.setViewportSize({ width: 1366, height: 820 });
  await expect(root).toHaveCSS("overscroll-behavior-y", "auto");
});
