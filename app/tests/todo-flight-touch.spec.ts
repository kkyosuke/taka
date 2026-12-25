import { expect, test } from "@playwright/test";
import { capture } from "./workflow";
import { agentClient, loginByAPI, registerAgent } from "./task-client";

test.use({
  viewport: { width: 390, height: 830 },
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.237" },
});

test("着地演出中も実カードは定位置で、すぐタップしてスキップできる", async ({ page }) => {
  await loginByAPI(page.request, "todo-flight-touch@example.test");
  const { token } = await registerAgent(page, "タップ確認");
  const api = agentClient(page, token);
  const { id } = await api("", { title: "指で押せる確認" }, 201);
  await api(`/${id}/claim`, { assignedOnly: false });
  await api(`/${id}/questions`, { version: 1, message: "画面を確認してください。" });

  // Pause just the incoming decorative animation at its first frame. The
  // real task must remain readable and tappable underneath it.
  await page.addInitScript(() => {
    const native = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = native.call(this, frames, options);
      if (this.matches(".todo-flight-bird") && options && typeof options === "object" &&
          options.iterations !== Infinity) animation.pause();
      return animation;
    };
  });
  await page.goto("/app?todo-flight-touch#todo");
  const stage = page.locator(".todo-flight-stage");
  await expect(stage).toHaveAttribute("data-phase", "land");
  const card = page.locator("#cards .deck:not(.outgoing) article");
  const button = card.getByRole("button", { name: "スキップ" });
  await expect(card.getByRole("heading", { name: "指で押せる確認" })).toBeVisible();
  expect(await card.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  await button.tap();
  await expect(page.getByText("最後の1件をスキップしました")).toBeVisible();
  await expect(stage).toHaveAttribute("data-phase", "paused");
  await expect(page.locator(".paused img")).toBeHidden();
  await stage.locator(".todo-flight-bird").evaluate((bird) => bird.getAnimations()[0].finish());
  await expect(stage).toHaveCount(0);
  await expect(page.locator(".paused img")).toBeVisible();
});

test("相棒は1体で、カードを持ち上げてから次のカードや吹き出しへ戻る", async ({ page }, testInfo) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.207" });
  await loginByAPI(page.request, "todo-handoff@example.test");
  const { token } = await registerAgent(page, "配達確認");
  const api = agentClient(page, token);
  for (const title of ["原稿の確認", "公開日の確認"]) {
    const { id } = await api("", { title }, 201);
    await api(`/${id}/claim`, { assignedOnly: false });
    await api(`/${id}/questions`, { version: 1, message: "進めますか？" });
  }
  await page.goto("/app?handoff#todo");
  const deck = page.locator("#cards .deck:not(.outgoing)");
  const outgoing = page.locator("#cards .outgoing");
  const stage = page.locator(".todo-flight-stage");
  const greeting = page.locator("#todo-greeting-replay");
  const birds = page.locator([
    ".home-icon .bird", "#cards .hawk", ".todo-perched-bird",
    ".todo-flight-bird", "#todo-greeting-replay", ".paused img",
  ].join(", ")).filter({ visible: true });
  await expect(deck.locator(".todo-perched-bird")).toBeVisible();
  const first = await deck.locator("h1").innerText();
  // Freeze each handoff as soon as the renderer creates it. No wall-clock sleeps.
  await page.evaluate(() => {
    const todo = document.querySelector("#page-todo")!;
    new MutationObserver(() => {
      for (const el of todo.querySelectorAll(".outgoing, .todo-flight-stage")) {
        for (const animation of el.getAnimations({ subtree: true })) {
          if (animation.playState !== "finished") animation.pause();
        }
      }
    }).observe(todo, { childList: true, subtree: true });
  });
  const finish = async () => {
    await outgoing.evaluate((el) => {
      for (const animation of el.getAnimations({ subtree: true })) {
        if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
      }
    });
    await expect(outgoing).toHaveCount(0);
  };
  await deck.locator(".skip").tap();
  await expect(outgoing.locator(".hawk")).toBeVisible();
  await expect(birds).toHaveCount(1);
  await expect(outgoing.locator(".bird > .foot")).toHaveCSS("animation-name", "strike");
  await outgoing.evaluate((el) => {
    for (const animation of el.getAnimations({ subtree: true })) animation.currentTime = 560;
  });
  expect((await outgoing.locator("article").boundingBox())!.x).toBeLessThan(-100);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await finish();
  await expect(deck.locator("h1")).not.toHaveText(first);
  await expect(deck.locator(".todo-perched-bird")).toBeVisible();
  await expect(birds).toHaveCount(1);
  await expect(page.locator("#badge")).toHaveText("2");

  const choose = (id: string) => page.evaluate(value => {
    (window as typeof window & { takaCompanion: { choose(id: string): void } }).takaCompanion.choose(value);
  }, id);
  // Check the kicking toes separately from the jump of the whole courier.
  // Two more skips restore the original order of the remaining cards.
  for (const id of ["nagi", "akane"]) {
    await choose(id);
    await deck.locator(".skip").tap();
    const foot = outgoing.locator(".hawk .kick-foot");
    await expect(foot).toHaveCSS("animation-name", "strike");
    if (id === "nagi") await expect(foot.locator("path")).toHaveCount(2);
    const kick = await foot.evaluate(el => {
      const node = el as SVGGraphicsElement;
      const box = node.getBBox();
      const center = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2);
      const strike = node.getAnimations()[0];
      const at = (ms: number) => {
        strike.currentTime = ms;
        return center.matrixTransform(node.getScreenCTM()!).x;
      };
      return at(0) - at(255);
    });
    expect(kick).toBeGreaterThan(1);
    expect(kick).toBeLessThan(9);
    if (process.env.TAKA_SCREENSHOTS) {
      await outgoing.evaluate(el => {
        for (const animation of el.getAnimations({ subtree: true })) animation.currentTime = 255;
      });
      await capture(page, id + "-kick", "allow");
    }
    await finish();
  }

  for (const target of ["land", "greet"]) {
    await choose(target === "land" ? "hayate" : "nagi");
    const input = deck.locator("textarea");
    const submit = deck.locator('button[type="submit"]');
    const perched = deck.locator(".todo-perched-bird");
    await input.fill("進めてください");
    await submit.scrollIntoViewIfNeeded();
    const start = (await perched.boundingBox())!;
    const art = await perched.getAttribute("src");
    expect(art).toContain(target === "land" ? "mascot.svg" : "nagi.svg");
    await submit.tap();
    const carried = outgoing.locator(".todo-perched-bird");
    await expect(carried).toBeVisible();
    await expect(carried).toHaveAttribute("src", art!);
    await expect(outgoing.locator(".hawk")).toBeHidden();
    await expect(birds).toHaveCount(1);
    await expect(greeting).toBeHidden();

    const frame = (time: number) => outgoing.evaluate((el, at) => {
      for (const animation of el.getAnimations({ subtree: true })) animation.currentTime = at;
      const bird = el.querySelector(".todo-perched-bird")!.getBoundingClientRect().toJSON();
      const paper = el.querySelector(".card")!.getBoundingClientRect().toJSON();
      const duration = el.querySelector(".parcel")!.getAnimations()[0].effect!.getComputedTiming().duration;
      const style = getComputedStyle(el.querySelector(".todo-perched-bird")!);
      return { time: at, bird, paper, duration, profile: style.backgroundImage,
        side: style.backgroundPositionX, grip: style.backgroundPositionY, front: style.objectPosition };
    }, time);
    const poses = [];
    for (const time of [0, 100, 204, 220, 236, 500, 690, 875, 1000]) {
      poses.push(await frame(time));
      if (process.env.TAKA_CARD_MOTION_EVIDENCE && [0, 220, 500, 690].includes(time)) {
        await page.screenshot({ path: testInfo.outputPath(target + "-" + time + "ms.png") });
      }
    }
    const [pickup, early, beforeCrouch, crouch, afterCrouch, lift, liftLate, nearExit, exit] = poses;
    expect(pickup.duration).toBe(1000);
    expect(pickup.front).toBe("50% 50%");
    expect(lift.profile).toContain(target === "land" ? "hayate-profile.svg" : "nagi-profile.svg");
    expect(lift.side).toBe("50%");
    expect(lift.grip).toBe(target === "land" ? "calc(50% + 1px)" : "calc(50% - 4px)");
    expect(lift.front).not.toBe(pickup.front);
    expect(pickup.bird.x).toBeCloseTo(start.x, 0);
    expect(pickup.bird.y).toBeCloseTo(start.y, 0);
    expect(pickup.bird.width).toBeCloseTo(start.width, 0);
    expect(Math.abs(early.paper.y - pickup.paper.y)).toBeLessThan(8);
    expect(Math.abs(crouch.paper.y - beforeCrouch.paper.y)).toBeLessThan(1);
    expect(Math.abs(afterCrouch.paper.y - crouch.paper.y)).toBeLessThan(1);
    const center = (rect: DOMRect) => rect.x + rect.width / 2;
    for (const sample of [lift, liftLate, nearExit]) {
      expect(center(sample.bird)).toBeGreaterThan(center(crouch.bird));
      expect(sample.bird.y).toBeLessThan(crouch.bird.y);
    }
    const headerBottom = (await page.locator("body > header").boundingBox())!.height;
    expect(lift.bird.y).toBeGreaterThan(headerBottom - 6);
    expect(center(liftLate.bird)).toBeGreaterThan(390);
    expect(exit.paper.x).toBeGreaterThan(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await testInfo.attach(target + "-carry-geometry", {
      contentType: "application/json",
      body: Buffer.from(JSON.stringify({ start, poses })),
    });
    await finish();
    await expect(stage).toHaveAttribute("data-phase", target);
    await expect(birds).toHaveCount(1);
    const landing = target === "land" ? deck.locator(".todo-perched-bird") : greeting;
    await expect(landing).toBeHidden();
    // Seek the actual trip in both directions, including the last reply.
    const facing = await stage.evaluate(el => [160, 315, 495, 675].map(at => {
      for (const animation of el.getAnimations({ subtree: true })) animation.currentTime = at;
      return Array.from(el.querySelectorAll<HTMLElement>("[data-facing]"))
        .filter(face => Number(getComputedStyle(face).opacity) > .9)
        .map(face => face.dataset.facing);
    }));
    expect(facing).toEqual([["left"], ["left"], ["right"], ["front"]]);
    const end = await stage.locator(".todo-flight-bird").evaluate((bird) => {
      const flight = bird.getAnimations()[0];
      const frames = (flight.effect as KeyframeEffect).getKeyframes();
      const start = new DOMMatrixReadOnly(String(frames[0].transform));
      const end = new DOMMatrixReadOnly(String(frames.at(-1)!.transform));
      flight.finish();
      return { from: start.e, x: end.e, y: end.f };
    });
    await expect(stage).toHaveCount(0);
    await expect(landing).toBeVisible();
    await expect(birds).toHaveCount(1);
    const rect = (await landing.boundingBox())!;
    expect(end.from).toBeGreaterThan(390);
    expect(end.x).toBeCloseTo(rect.x + rect.width / 2, 1);
    expect(end.y).toBeCloseTo(rect.y + rect.height / 2, 1);
    if (target === "land") await expect(deck.locator("h1")).toHaveText(first);
  }
  await expect(page.getByText("返信待ち 0件")).toBeVisible();
});
