import { expect, test } from "@playwright/test";
import { login } from "./task-client";

test.use({ isMobile: true, hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.234" } });

test("下部ナビの印が5つの選択に追従し、素早く移っても飛ばない", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "mobile-nav-marker@example.test");
  const nav = page.getByRole("navigation", { name: "メイン" });
  const link = (route: string) => nav.locator('a[href="#' + route + '"]');
  const read = () => nav.evaluate((el) => {
    const marker = getComputedStyle(el, "::before");
    const legacy = [...el.querySelectorAll("a")].filter(a => getComputedStyle(a, "::before").content !== "none");
    return {
      left: parseFloat(marker.left),
      top: parseFloat(marker.top),
      width: parseFloat(marker.width),
      visibility: marker.visibility,
      content: marker.content,
      pointerEvents: marker.pointerEvents,
      legacy: legacy.length,
    };
  });
  const countMoving = () => nav.evaluate(el => el.getAnimations({ subtree: true }).filter(a =>
    a instanceof CSSTransition && a.transitionProperty === "left"
  ).length);
  const freezeLeftAt = (time: number) => nav.evaluate((el, ms) => {
    const animation = el.getAnimations({ subtree: true }).find(a =>
      a instanceof CSSTransition && a.transitionProperty === "left"
    )!;
    animation.pause();
    animation.currentTime = ms;
    return parseFloat(getComputedStyle(el, "::before").left);
  }, time);
  const finishMarker = () => nav.evaluate(el => {
    for (const animation of el.getAnimations({ subtree: true })) {
      if (animation instanceof CSSTransition && ["left", "top"].includes(animation.transitionProperty)) animation.finish();
    }
  });
  const expectedX = async (route: string) => {
    const expected = (await link(route).boundingBox())!;
    return expected.x + expected.width / 2 - (await nav.boundingBox())!.x;
  };
  const expectAt = async (route: string) => {
    await expect(link(route)).toHaveAttribute("aria-current", "page");
    const expected = await expectedX(route);
    await expect.poll(async () => Math.abs((await read()).left - expected)).toBeLessThan(1);
  };
  const shot = async (name: string) => {
    if (!process.env.TAKA_NAV_MARKER_EVIDENCE) return;
    const box = (await nav.boundingBox())!;
    await page.screenshot({
      path: test.info().outputPath(name + ".png"),
      clip: { x: 0, y: box.y - 42, width: 390, height: 844 - box.y + 42 },
    });
  };

  await page.goto("/?marker#tasks");
  await expectAt("tasks");
  expect(await countMoving()).toBe(0);
  expect(await read()).toMatchObject({ top: 0, width: 28, visibility: "visible", legacy: 0, pointerEvents: "none" });
  await shot("nav-marker-tasks");
  const old = (await read()).left;
  // Pause the compositor's real transition when it starts. Pixel checks
  // remain deterministic even if the browser/test runner is busy.
  await nav.evaluate(el => {
    el.setAttribute("data-test-freeze-marker", "");
    el.addEventListener("transitionrun", event => {
      if (!(event instanceof TransitionEvent) || event.pseudoElement !== "::before" ||
          event.propertyName !== "left" || !el.hasAttribute("data-test-freeze-marker")) return;
      for (const animation of el.getAnimations({ subtree: true }))
        if (animation instanceof CSSTransition && animation.transitionProperty === "left") animation.pause();
    });
  });
  await link("create").tap();
  await expect(link("create")).toHaveAttribute("aria-current", "page");
  const createX = await expectedX("create");
  const midpoint = await freezeLeftAt(95);
  expect(midpoint).toBeGreaterThan(old + 4);
  expect(midpoint).toBeLessThan(createX - 4);
  await shot("nav-marker-between");
  await link("notices").tap();
  await expect(link("notices")).toHaveAttribute("aria-current", "page");
  expect(Math.abs(await freezeLeftAt(0) - midpoint)).toBeLessThan(2);
  await nav.evaluate(el => el.removeAttribute("data-test-freeze-marker"));
  await finishMarker();
  await expectAt("notices");

  await link("schedules").tap();
  await expectAt("schedules");
  await link("todo").tap();
  await expectAt("todo");
  await expect.poll(async () => (await read()).top).toBe(-36);
  const orb = (await nav.locator(".home-icon").boundingBox())!;
  expect((await nav.boundingBox())!.y + (await read()).top + 3).toBeLessThan(orb.y);
  await shot("nav-marker-todo");
  await page.goBack();
  await expectAt("schedules");
  await page.goForward();
  await expectAt("todo");

  await page.setViewportSize({ width: 320, height: 780 });
  await expectAt("todo");
  await page.goto("/?marker-direct#notices");
  await expectAt("notices");
  expect(await countMoving()).toBe(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await link("tasks").tap();
  await expectAt("tasks");
  expect(await countMoving()).toBe(0);

  await page.setViewportSize({ width: 1256, height: 820 });
  await expect(link("tasks")).toHaveAttribute("aria-current", "page");
  expect((await read()).content).toBe("none");
});
