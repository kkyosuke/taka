import { openHayateShortcut } from "./hayate-quick";
import { expect, test } from "@playwright/test";
import { setup, capture } from "./workflow";

test.use({ hasTouch: true, isMobile: true });

test("返信待ち0件のTodoに選択操作はなく、表示と振動で保存した相棒だけを表示する", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setup(page, "companion-switch");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({
    companion: "retired", theme: "dark", sky: "snow", haptics: false, textSize: "small",
  })));
  await page.goto("/?companion-switch#todo");
  const status = page.locator("#todo-compact-status");
  const greeting = status.getByRole("heading");
  const openDisplay = async () => {
    await page.getByRole("button", { name: "設定を開く" }).click();
    await page.locator("[data-display]:visible").click();
  };
  const picker = page.getByRole("group", { name: "相棒キャラクター" });
  const next = picker.getByRole("button", { name: "次のキャラクター" });
  const landscape = () => status.evaluate(el => getComputedStyle(el, "::before").backgroundImage);
  await expect(greeting).toHaveText("お疲れさま！");
  await expect(greeting).toHaveCSS("font-size", "19.74px");
  expect(await landscape()).toContain("settings-hills.svg#still");
  await expect(status.getByRole("button")).toHaveCount(1);
  await expect(status.locator("#todo-greeting-replay")).toBeVisible();
  await expect(status.locator(".companion-preview, [data-companion-step]")).toHaveCount(0);
  await openDisplay();
  await page.locator("#display-settings [name=theme]").selectOption("light");
  await page.getByRole("slider", { name: "文字サイズ" }).press("End");
  await next.click();
  await expect(page.locator(".settings-hills")).toHaveCSS("background-image", /settings-coast.svg#settings-still/);
  await expect(page.locator("body")).toHaveAttribute("data-companion", "hayate");
  await page.locator(".settings-up").click();
  await expect(greeting).toHaveText("お疲れさま！");
  await openDisplay();
  await expect(picker.getByRole("status")).toHaveText("ハヤテ");
  await next.press("Enter");
  await expect(next).toBeFocused();
  await expect(picker.getByRole("status")).toHaveText("ナギ");
  await expect(picker.getByRole("img")).toHaveAccessibleName("全3体のうち2体目");
  await expect(picker.locator("[data-current]")).toHaveCSS("width", "14px");
  await page.getByRole("button", { name: "この端末に保存" }).click();
  await expect(greeting).toHaveAccessibleName(/ひと休みしよう。.*返信待ち 0件/);
  await page.getByRole("button", { name: "設定を開く" }).click();
  const menu = page.locator("#settings-menu");
  await expect(menu.getByRole("button", { name: "ナギに聞く", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  expect(await landscape()).toContain("settings-coast.svg#still");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("taka.display.v1")!))).toMatchObject({
    companion: "nagi", theme: "dark", sky: "snow", haptics: false, textSize: "small",
  });
  await page.reload();
  await expect(greeting).toHaveText("ひと休みしよう。");
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  await expect(page.locator("#todo-greeting-replay")).toBeEnabled();
  await expect(page.locator(".todo-flight-stage, .todo-confetti")).toHaveCount(0);
  expect(await status.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  await capture(page, "nagi-night");
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(status.getByRole("button")).toHaveCount(1);
  await expect(status.locator("#todo-greeting-replay svg")).toHaveAttribute("data-companion-id", "nagi");
  const actions = (await page.locator("#todo-compact-actions").boundingBox())!;
  expect(actions.y + actions.height).toBeLessThan((await page.locator(".home-icon").boundingBox())!.y);
  await capture(page, "nagi-night-small");
});

for (const coast of [false, true]) {
  const id = coast ? "nagi" : "hayate";
  test(`${id}のオーブ・飛び出し・最後の返信・待機が一体でつながる`, async ({ page }) => {
    const { ask } = await setup(page, "world-" + id);
    await ask("週末のイベントのお知らせ");
    await page.evaluate(companion => localStorage.setItem("taka.display.v1", JSON.stringify({
      companion, theme: "light",
    })), id);
    await page.goto("/?flight#tasks");
    await expect(page.locator("#board .board-load")).toHaveCount(0);
    const orb = page.locator("nav .home-icon");
    const layers = () => orb.evaluate(el => ["::before", "::after"].map(p => getComputedStyle(el, p).backgroundImage));
    const before = await layers();
    expect(before[0]).toContain(coast ? "todo-orb-waves" : "todo-orb-clouds");
    expect(before[1]).toContain(coast ? "todo-orb-bubbles" : "todo-orb-stars");

    // Freeze the two short-lived effects at known positions, without delays or polling races.
    await page.evaluate(() => {
      for (const selector of [".todo-trail", ".todo-confetti"]) {
        new MutationObserver((_, observer) => {
          const layer = document.querySelector(selector);
          if (!layer) return;
          observer.disconnect();
          for (const animation of layer.parentElement!.getAnimations({ subtree: true })) {
            if (animation instanceof CSSAnimation || animation instanceof CSSTransition) continue;
            animation.pause();
            animation.currentTime = selector === ".todo-trail" ? 320 : 450;
          }
        }).observe(document.body, { childList: true, subtree: true });
      }
    });
    const resume = () => page.evaluate(() => {
      for (const animation of document.getAnimations()) {
        if (animation.playState === "paused" && !(animation instanceof CSSAnimation)) animation.play();
      }
    });
    const shot = async (phase: string) => {
      if (process.env.TAKA_SCREENSHOTS) await page.screenshot({ path: process.env.TAKA_SCREENSHOTS + "/" + id + "-" + phase + ".png" });
    };
    await orb.tap();
    await expect(page.locator(".todo-trail")).toHaveCount(1);
    await expect(page.locator(coast ? ".todo-trail .ripple" : ".todo-trail .wind").first()).toBeVisible();
    await expect(page.locator(coast ? ".todo-trail .bubble" : ".todo-trail .spark").first()).toBeVisible();
    expect(await layers()).toEqual(before);
    await expect(orb.locator(".bird")).toBeHidden();
    // At 320ms the slower arc is still climbing left, the faster one has banked right.
    const direction = coast ? "left" : "right";
    await expect(page.locator(`.todo-flight-face[data-facing="${direction}"]`)).toHaveCSS("opacity", "1");
    await shot("takeoff");
    await resume();
    await expect(page.locator(".todo-perched-bird")).toBeVisible();
    await expect(page.locator(".todo-trail, .todo-confetti")).toHaveCount(0);
    await expect(page.locator("#todo-compact-status")).toBeHidden();
    const deck = page.locator("#cards .deck:not(.outgoing)");
    await deck.locator("textarea").fill("この内容でお願いします。");
    await deck.locator("button[type=submit]").click();
    const burst = page.locator(".todo-confetti");
    await expect(burst).toBeVisible();
    await expect(burst.locator(".bubble")).toHaveCount(coast ? 24 : 0);
    const greeting = page.locator("#todo-greeting-text");
    await expect(greeting).toHaveText(coast ? "よく頑張ったね。" : "やったね！");
    const bird = page.locator("#todo-greeting-replay svg");
    await expect(bird).toHaveAttribute("data-companion-id", id);
    const effects = await bird.evaluate(el => {
      const cheer = el.getAnimations().find(a => a.id === "todo-celebrate")!;
      return {
        spin: (cheer.effect as KeyframeEffect).getKeyframes().some(frame => String(frame.transform).includes("360deg")),
        wings: el.getAnimations({ subtree: true }).filter(a => (a.effect as KeyframeEffect).composite === "add").length,
      };
    });
    expect(effects).toEqual({ spin: !coast, wings: coast ? 2 : 0 });
    await shot("cheer");
    await resume();
    await expect(burst).toHaveCount(0);
    await expect(greeting).toHaveText(coast ? "ひと休みしよう。" : "お疲れさま！");
    await expect(bird.locator(".hayate-wave")).toHaveCSS("animation-name", coast ? "sea-wings" : "hayate-wave");
    await expect(page.locator("#todo-compact-status").getByRole("button")).toHaveCount(1);
    await shot("rest");
    const saved = await page.evaluate(() => localStorage.getItem("taka.display.v1"));
    await page.locator("#todo-greeting-replay").tap();
    await expect(bird).toHaveAttribute("data-companion-id", id);
    expect(await page.evaluate(() => localStorage.getItem("taka.display.v1"))).toBe(saved);
    if (coast) {
      const sky = await page.locator("#mobile-sky").evaluate(el => getComputedStyle(el).backgroundImage);
      expect(sky).toContain("rgb(150, 223, 234)");
      await openHayateShortcut(page);
      await expect(page.getByRole("dialog", { name: "ナギに聞く" })).toBeVisible();
      await expect(page.locator(".hayate-ask[open] .ask-weather")).toHaveCSS("background-image", sky);
    }
  });
}

test("アカネの花畑を設定でプレビューし、保存後のTodoにも表示する", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setup(page, "akane-flower-field");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({
    companion: "nagi", theme: "light", sky: "off", haptics: false,
  })));
  await page.goto("/?flower-field#todo");
  const greeting = page.locator("#todo-greeting-text");
  const landscape = () => page.locator("#todo-compact-status").evaluate(el =>
    getComputedStyle(el, "::before").backgroundImage);
  await expect(greeting).toHaveText("ひと休みしよう。");
  expect(await landscape()).toContain("settings-coast.svg#still");
  await page.getByRole("button", { name: "設定を開く" }).click();
  await page.locator("[data-display]:visible").click();
  const picker = page.getByRole("group", { name: "相棒キャラクター" });
  await picker.getByRole("button", { name: "次のキャラクター" }).click();
  await expect(picker.getByRole("status")).toHaveText("アカネ");
  await expect(page.locator(".settings-hills")).toHaveCSS("background-image", /settings-flower-field\.svg#settings-still/);
  await expect(page.locator("body")).toHaveAttribute("data-companion", "nagi");
  await page.getByRole("button", { name: "この端末に保存" }).click();
  await expect(greeting).toHaveText("ひと息つこう！");
  expect(await landscape()).toContain("settings-flower-field.svg#still");
  await page.setViewportSize({ width: 320, height: 568 });
  await page.reload();
  await expect(greeting).toHaveText("ひと息つこう！");
  expect(await landscape()).toContain("settings-flower-field.svg#still");
  const asset = await page.request.get("/live/settings-flower-field.svg");
  expect(asset.ok()).toBeTruthy();
  expect(asset.headers()["content-type"]).toContain("image/svg+xml");
});
