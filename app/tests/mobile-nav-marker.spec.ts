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
    const arc = getComputedStyle(el, "::after");
    const legacy = [...el.querySelectorAll("a")].filter(a => getComputedStyle(a, "::before").content !== "none");
    return {
      left: parseFloat(marker.left),
      top: parseFloat(marker.top),
      width: parseFloat(marker.width),
      visibility: marker.visibility,
      content: marker.content,
      pointerEvents: marker.pointerEvents,
      legacy: legacy.length,
      barOpacity: +marker.opacity,
      arcOpacity: +arc.opacity,
      arcTop: parseFloat(arc.top) + parseFloat(getComputedStyle(el).borderTopWidth),
      arcWidth: parseFloat(arc.width),
      arcHeight: parseFloat(arc.height),
      arcClip: arc.clipPath,
      arcPointerEvents: arc.pointerEvents,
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
      if (animation instanceof CSSTransition && ["left", "opacity"].includes(animation.transitionProperty)) animation.finish();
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
  const expectTodoRim = async () => {
    await expectAt("todo");
    await expect.poll(async () => (await read()).barOpacity).toBe(0);
    await expect.poll(async () => (await read()).arcOpacity).toBeGreaterThan(.8);
    const orb = (await nav.locator(".home-icon").boundingBox())!;
    const frame = (await nav.boundingBox())!;
    const marker = await read();
    expect(Math.abs(frame.y + marker.arcTop - orb.y)).toBeLessThan(1);
    expect(Math.abs(marker.arcWidth - orb.width)).toBeLessThan(1);
    expect(Math.abs(marker.arcHeight - orb.height)).toBeLessThan(1);
    expect(marker.arcClip).not.toBe("none");
    expect(marker.arcPointerEvents).toBe("none");
  };
  const shot = async (name: string) => {
    if (!process.env.TAKA_NAV_MARKER_EVIDENCE) return;
    const box = (await nav.boundingBox())!;
    await page.screenshot({
      path: test.info().outputPath(name + ".png"),
      clip: { x: 0, y: box.y - 42, width: 390, height: 844 - box.y + 42 },
    });
  };

  await page.goto("/app?marker#tasks");
  await expectAt("tasks");
  expect(await countMoving()).toBe(0);
  expect(await read()).toMatchObject({ top: 0, width: 28, visibility: "visible", legacy: 0, pointerEvents: "none", barOpacity: 1, arcOpacity: 0 });
  await shot("nav-marker-tasks");
  const old = (await read()).left;
  // Pause the compositor's real transition when it starts. Pixel checks
  // remain deterministic even if the browser/test runner is busy.
  await nav.evaluate(el => {
    el.setAttribute("data-test-freeze-marker", "");
    el.addEventListener("transitionrun", event => {
      const freeze = el.getAttribute("data-test-freeze-marker");
      if (!(event instanceof TransitionEvent) || freeze === null || event.target !== el) return;
      for (const animation of el.getAnimations({ subtree: true })) {
        if (animation instanceof CSSTransition &&
            (animation.transitionProperty === "left" || (freeze === "handoff" && animation.transitionProperty === "opacity")))
          animation.pause();
      }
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
  await nav.evaluate(el => el.setAttribute("data-test-freeze-marker", "handoff"));
  await link("todo").tap();
  await expect(link("todo")).toHaveAttribute("aria-current", "page");
  await nav.evaluate(el => {
    for (const animation of el.getAnimations({ subtree: true })) {
      if (animation instanceof CSSTransition && ["left", "opacity"].includes(animation.transitionProperty)) {
        animation.pause();
        animation.currentTime = 140;
      }
    }
  });
  const handoff = await read();
  expect(handoff.top).toBe(0); // No straight marker rises above the orb.
  expect(handoff.barOpacity).toBeLessThan(.5);
  expect(handoff.arcOpacity).toBeGreaterThan(0);
  expect(handoff.arcOpacity).toBeLessThan(.8);
  await shot("nav-marker-todo-handoff");
  await nav.evaluate(el => el.removeAttribute("data-test-freeze-marker"));
  await finishMarker();
  await expectTodoRim();
  await shot("nav-marker-todo");
  await page.goBack();
  await expectAt("schedules");
  await expect.poll(async () => (await read()).barOpacity).toBe(1);
  await expect.poll(async () => (await read()).arcOpacity).toBe(0);
  await page.goForward();
  await expectTodoRim();

  await page.setViewportSize({ width: 320, height: 780 });
  await expectTodoRim();
  await page.goto("/app?marker-direct#todo");
  await expectTodoRim();
  expect(await countMoving()).toBe(0);
  await page.goto("/app?marker-direct#notices");
  await expectAt("notices");
  expect(await countMoving()).toBe(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await link("todo").tap();
  await expectTodoRim();
  expect(await countMoving()).toBe(0);
  await link("tasks").tap();
  await expectAt("tasks");
  expect(await countMoving()).toBe(0);

  await page.setViewportSize({ width: 1256, height: 820 });
  await expect(link("tasks")).toHaveAttribute("aria-current", "page");
  expect((await read()).content).toBe("none");
});
