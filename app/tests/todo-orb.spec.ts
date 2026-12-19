import { expect, test } from "@playwright/test";
import { login } from "./task-client";

test.use({
  isMobile: true, hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "198.51.100.211" },
});

test("オーブの雲と星は留守の間だけ動き、帰着時に位置を保つ", async ({ page }) => {
  await login(page, "persistent-orb@example.test");
  await page.goto("/?persistent-orb#tasks");
  const orb = page.locator("nav .home-icon");
  const bird = orb.locator(".bird");
  const sky = () => orb.evaluate(el => ["::before", "::after"].map(layer => {
    const style = getComputedStyle(el, layer);
    return {
      image: style.backgroundImage, motion: style.animationPlayState,
      offset: style.transform, opacity: Number(style.opacity),
    };
  }));
  await expect(bird).toBeVisible();
  const initial = await sky();
  expect(initial[0].image).toContain("todo-orb-clouds.svg");
  expect(initial[1].image).toContain("todo-orb-stars.svg");
  expect(initial.map(s => s.motion)).toEqual(["paused", "paused"]);
  const box = await orb.boundingBox();
  await orb.tap();
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
  await expect(bird).toBeHidden();
  const away = await sky();
  expect(away.map(s => s.motion)).toEqual(["running", "running"]);
  expect(away.map(s => s.image)).toEqual(initial.map(s => s.image));

  // Hold the incoming bird and sample the sky halfway through its movement.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches(".todo-flight-bird")) animation.pause();
      return animation;
    };
  });
  await page.locator('nav a[href="#tasks"]').tap();
  const returning = page.locator('.todo-flight-stage[data-phase="return"] .todo-flight-bird');
  await expect(returning).toBeVisible();
  await expect(bird).toBeHidden();
  const layers = await orb.evaluateHandle(el => el.getAnimations({ subtree: true })
    .filter(a => a instanceof CSSAnimation && a.animationName.startsWith("orb-")));
  await layers.evaluate(animations => animations.forEach(a => { a.currentTime = 2400; }));
  const mid = await sky();
  for (const [i, layer] of mid.entries()) {
    expect(layer.image).toBe(initial[i].image);
    expect(layer.offset).not.toBe(initial[i].offset);
    expect(layer.opacity).toBeGreaterThan(0);
  }
  await returning.evaluate(el => el.getAnimations()[0].finish());
  await expect(bird).toBeVisible();
  const landed = await sky();
  expect(landed.map(s => s.image)).toEqual(initial.map(s => s.image));
  expect(landed.map(s => s.motion)).toEqual(["paused", "paused"]);
  expect(await layers.evaluate(animations => animations.map(a =>
    a.playState === "paused" && Number(a.currentTime) >= 2400))).toEqual([true, true]);
  expect(await orb.boundingBox()).toEqual(box);

  await orb.tap();
  await expect(bird).toBeHidden();
  expect(await layers.evaluate(animations => animations.map(a =>
    a.playState === "running" && Number(a.currentTime) >= 2400))).toEqual([true, true]);

  await page.emulateMedia({ reducedMotion: "reduce" });
  expect((await sky()).map(s => s.image)).toEqual(initial.map(s => s.image));
  expect(await orb.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
});
