import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({
  viewport: { width: 390, height: 830 },
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.237" },
});

test("着地演出中も実カードは定位置で、すぐタップしてスキップできる", async ({ page }) => {
  await login(page, "todo-flight-touch@example.test");
  const { token } = await registerAgent(page, "タップ確認");
  const api = agentClient(page, token);
  const { id } = await api("", { title: "指で押せる確認" }, 201);
  await api(`/${id}/claim`, {});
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
  await page.goto("/?todo-flight-touch#todo");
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

test("1体のハヤテが蹴って次に移り、返信を運んでカードと吹き出しへ戻る", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.207" });
  await login(page, "todo-handoff@example.test");
  const { token } = await registerAgent(page, "配達確認");
  const api = agentClient(page, token);
  for (const title of ["原稿の確認", "公開日の確認"]) {
    const { id } = await api("", { title }, 201);
    await api(`/${id}/claim`, {});
    await api(`/${id}/questions`, { version: 1, message: "進めますか？" });
  }
  await page.goto("/?handoff#todo");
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

  for (const target of ["land", "greet"]) {
    await deck.locator("textarea").fill("進めてください");
    await deck.locator('button[type="submit"]').tap();
    await expect(outgoing.locator(".hawk")).toBeVisible();
    await expect(birds).toHaveCount(1);
    await expect(greeting).toBeHidden();
    await finish();
    await expect(stage).toHaveAttribute("data-phase", target);
    await expect(birds).toHaveCount(1);
    const landing = target === "land" ? deck.locator(".todo-perched-bird") : greeting;
    await expect(landing).toBeHidden();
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
