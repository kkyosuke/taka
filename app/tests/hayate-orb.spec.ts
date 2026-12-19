import { expect, test, type Page } from "@playwright/test";
import { setup } from "./workflow";

test.use({ isMobile: true, hasTouch: true });

async function pressOrb(page: Page) {
  const box = (await page.locator("nav .home-icon").boundingBox())!;
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  await expect(page.locator(".hayate-ask[open]")).toBeVisible({ timeout: 3000 });
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
}

test("長押しでオーブから1体が飛び出し、判断待ちを調べて元の一覧に戻る", async ({ page }) => {
  const { ask } = await setup(page, "orb-question");
  await ask("週末のお知らせを準備する");
  await page.goto("/?orb-question#tasks");
  await expect(page.locator("#badge")).toHaveText("1");
  const orb = page.locator("nav .home-icon");
  const dialog = page.locator(".hayate-ask");
  await expect(orb.locator(".bird")).toBeVisible();
  await pressOrb(page);
  await expect(page).toHaveURL(/#tasks$/);
  await expect(orb.locator(".bird")).toBeHidden();
  await expect(dialog.locator(".ask-bird")).toBeVisible();
  await expect(dialog.getByRole("button", {name:"音声入力"})).toBeVisible();
  const field = dialog.getByRole("textbox");
  const send = dialog.getByRole("button", {name:"送信"});
  await expect(send).toBeVisible();
  await expect(send).toBeDisabled();
  await field.fill("判断待ち");
  await send.tap();
  await expect(dialog.locator(".hayate-answer")).toContainText("週末のお知らせを準備する");
  await dialog.getByRole("button", {name:"閉じる"}).tap();
  await expect(dialog).toHaveCount(0);
  await expect(orb.locator(".bird")).toBeVisible();
  await expect(page).toHaveURL(/#tasks$/);
  await orb.tap();
  await expect(page).toHaveURL(/#todo$/);
  const bird = page.locator(".todo-perched-bird");
  await expect(bird).toBeVisible();
  await pressOrb(page);
  await expect(bird).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(bird).toBeVisible();
  await expect(orb.locator(".bird")).toBeHidden();
});

test("ドラッグは長押しにならず、動きを減らす設定でも質問できる", async ({ page }) => {
  await setup(page, "orb-drag");
  await page.goto("/#tasks");
  const orb = page.locator("nav .home-icon");
  const box = (await orb.boundingBox())!;
  await page.mouse.move(box.x + 36, box.y + 36);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 36);
  await expect(orb).toHaveClass(/steering/);
  await page.waitForTimeout(600);
  await page.mouse.up();
  await expect(page.locator(".hayate-ask")).toHaveCount(0);
  await expect(page).toHaveURL(/#tasks$/);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await pressOrb(page);
  const dialog = page.locator(".hayate-ask");
  expect(await dialog.evaluate(d => d.getAnimations({subtree:true}).length)).toBe(0);
  await dialog.getByRole("textbox").fill("朝のレポート");
  await dialog.getByRole("textbox").press("Enter");
  await expect(dialog.locator(".hayate-answer")).toContainText("おはようございます");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("離陸はオーブの中心から始まり、入力欄の後に送信ボタンが現れる", async ({ page }) => {
  await setup(page, "orb-animation");
  await page.goto("/#tasks");
  const orb = page.locator("nav .home-icon");
  const box = (await orb.boundingBox())!;
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.closest(".from-orb")) animation.pause();
      return animation;
    };
  });
  await pressOrb(page);
  const dialog = page.locator(".from-orb");
  const bird = dialog.locator(".ask-bird");
  const seek = (time: number) => dialog.evaluate((el, ms) => {
    for (const animation of el.getAnimations({subtree: true})) animation.currentTime = ms;
  }, time);
  await seek(0);
  const start = (await bird.boundingBox())!;
  expect(Math.abs(start.x + start.width / 2 - box.x - box.width / 2)).toBeLessThan(2);
  expect(Math.abs(start.y + start.height / 2 - box.y - box.height / 2)).toBeLessThan(2);
  expect(start.height).toBeCloseTo(49, 0);
  await seek(650);
  expect((await bird.boundingBox())!.height).toBeGreaterThan(320);
  const form = dialog.locator("form");
  expect(await form.evaluate(el => Number(getComputedStyle(el).opacity))).toBeGreaterThan(0);
  await expect(form.locator("[type=submit]")).toHaveCSS("opacity", "0");
  await dialog.evaluate(el => el.getAnimations({subtree:true}).forEach(a => {
    if (!(a instanceof CSSAnimation)) a.finish();
  }));
  await expect(form).not.toHaveAttribute("inert");
  await expect(form.locator("[type=submit]")).toHaveCSS("opacity","1");
});
