import { expect, test } from "@playwright/test";
import { loginByAPI } from "./task-client";
import { readable, seedDisplay } from "./contrast";

for (const width of [320, 390, 1280]) {
  test(`開始時刻待ちの開閉・検索・時刻到来 ${width}`, async ({page, baseURL}) => {
    await page.setViewportSize({width, height: width === 320 ? 720 : 844});
    await seedDisplay(page, width === 320 ? {theme:"dark", textSize:"largest"} : {theme:"light"});
    if (width === 320) await page.emulateMedia({reducedMotion:"reduce"});
    await loginByAPI(page.request, `timed-${width}@example.test`);
    const now = Date.now();
    await page.clock.install({time: now});
    const later = (minutes: number) =>
      new Date(now + (540 + minutes) * 60000).toISOString().slice(0,16) + "+09:00";
    const create = async (title: string, startAt?: string, dependencyIds?: string[]) => {
      const response = await page.request.post("/api/tasks/requests", {
        headers: {origin: new URL(baseURL!).origin},
        data: {requestId: crypto.randomUUID(), title, description:"作業内容を確認", startAt, dependencyIds},
      });
      expect(response.status(), (await response.json()).error).toBe(201);
      return (await response.json()).id;
    };
    const first = await create("会場の確認");
    await create("招待状の送付", later(30), [first]);
    await create("展示パネルの印刷", later(5));
    await create("当日の受付準備", later(60));
    await page.goto("/app#tasks");
    const stage = page.locator('[data-board-stage="0"]');
    const cards = stage.locator(".task-list-card");
    const toggle = stage.getByRole("button", {name:/^開始時刻待ち/});
    const capture = async (state: string) => {
      if (!process.env.TAKA_SCREENSHOTS) return;
      await toggle.evaluate(el => el.scrollIntoView({block: "center", behavior:"instant"}));
      await page.screenshot({path:`${process.env.TAKA_SCREENSHOTS}/waiting-${width}-${state}.png`});
    };
    await expect(toggle).toHaveAccessibleName("開始時刻待ち 2件");
    await expect(toggle).toHaveAttribute("aria-expanded","false");
    await expect(stage.locator("h2 b")).toHaveText("4");
    await expect(cards).toHaveCount(2);
    await expect(cards.filter({hasText:"招待状"})).toContainText("先行タスク待ち");
    const rect = await toggle.boundingBox();
    expect(rect!.height).toBeGreaterThanOrEqual(44);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(width);
    console.log(width, rect);
    await readable(toggle.locator("b"));
    await capture("closed");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-expanded","true");
    await expect(cards).toHaveCount(4);
    await expect(cards.locator(".wait-label").filter({hasText:"開始時刻待ち"})).toHaveCount(2);
    await capture("open");
    const search = page.locator(".task-filter-bar input[type=search]");
    await search.fill("パネル");
    await expect(toggle).toHaveAccessibleName("開始時刻待ち 1件");
    await expect(cards).toHaveCount(1);
    await search.fill("");
    if (width === 1280) {
      const filters = page.locator("#filters");
      await filters.getByRole("button", {name:"進行中", exact:true}).click();
      await expect(toggle).toHaveCount(0);
      await filters.getByRole("button", {name:"未着手", exact:true}).click();
      await expect(toggle).toHaveAccessibleName("開始時刻待ち 2件");
      await expect(cards).toHaveCount(4);
    }
    await toggle.click();
    await expect(cards).toHaveCount(2);
    await page.clock.fastForward(6 * 60000);
    await expect(toggle).toHaveAccessibleName("開始時刻待ち 1件");
    await expect(cards).toHaveCount(3);
    await expect(cards.filter({hasText:"パネル"})).not.toContainText("開始時刻待ち");
  });
}
