import { openHayateShortcut } from "./hayate-quick";
import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test, type Page } from "@playwright/test";
import { setup, capture } from "./workflow";

test.beforeEach(async ({page}) => { await stubHayate(page); });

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

// Pause only the dialog. Background board updates and Todo flight must stay live.
async function pauseQuestion(page: Page) {
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const effect = animate.call(this, frames, options);
      if (this.closest(".from-orb")) effect.pause();
      return effect;
    };
  });
}

async function finishQuestion(page: Page) {
  await page.locator(".from-orb").evaluate(el => {
    for (const a of el.getAnimations({ subtree: true })) if (!(a instanceof CSSAnimation)) a.finish();
  });
}

async function returnPose(page: Page, ms: number) {
  return page.locator(".from-orb .ask-bird").evaluate((bird, time) => {
    const motion = bird.getAnimations().find(a => a.id === "hayate-ask-return")!;
    motion.currentTime = time;
    const box = bird.getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2, box.height];
  }, ms);
}

test("初回送信中、着地後、返答間の飛行中に今の大きさと位置からオーブへ帰る", async ({ page }) => {
  await setup(page, "orb-chat-return");
  await page.goto("/app?orb-chat-return#tasks");
  await pauseQuestion(page);
  const dialog = page.locator(".from-orb");
  const orb = page.locator("nav .home-icon");
  for (const phase of ["opening", "landed", "flying"]) {
    await pressOrb(page);
    await finishQuestion(page);
    await expect(dialog.locator("form")).not.toHaveAttribute("inert");
    const field = dialog.getByRole("textbox");
    await field.fill("判断待ち");
    await field.press("Control+Enter");
    const bird = dialog.locator(".ask-bird");
    if (phase === "opening") await bird.evaluate(el => {
      el.getAnimations().find(a => a.id === "hayate-chat-shift")!.currentTime = 310;
    });
    else {
      await finishQuestion(page);
      await confirmAsk(dialog);
      if (phase === "flying") {
        await field.fill("ありがとう");
        await field.press("Control+Enter");
        await confirmAsk(dialog);
        await dialog.locator(".hayate-current").evaluate(el => {
          for (const animation of el.getAnimations({subtree:true})) {
            if (!(animation instanceof CSSAnimation)) animation.currentTime = 580;
          }
        });
        await expect(dialog.locator(".ask-profile")).toHaveCSS("opacity","1");
      }
    }
    const before = (await bird.boundingBox())!;
    if (phase === "opening") expect(before.height).toBeGreaterThan(100);
    else expect(before.height).toBeCloseTo(46, 0);
    await page.keyboard.press("Escape");
    const start = await returnPose(page, 0);
    expect(start[0]).toBeCloseTo(before.x + before.width / 2, 0);
    expect(start[1]).toBeCloseTo(before.y + before.height / 2, 0);
    expect(start[2]).toBeCloseTo(before.height, 0);
    if (phase === "opening") await capture(page, "question-return-chat", "allow");
    const home = (await orb.boundingBox())!;
    const end = await returnPose(page, 460);
    expect(end[0]).toBeCloseTo(home.x + home.width / 2, 0);
    expect(end[1]).toBeCloseTo(home.y + home.height / 2, 0);
    expect(end[2]).toBeCloseTo(49, 0);
    await finishQuestion(page);
    await expect(dialog).toHaveCount(0);
    await expect(orb.locator(".bird")).toBeVisible();
  }
});

test("Todoの読み込み中に質問を閉じると中央の相棒へ戻り、旋回を再開する", async ({ page }) => {
  await setup(page, "orb-loading-return");
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/board", async route => {
    await pending;
    await route.continue();
  }, { times: 1 });
  try {
    await page.goto("/app?orb-loading-return#todo");
    const stage = page.locator(".todo-flight-stage");
    await expect(stage).toHaveAttribute("data-phase", "orbit");
    await pauseQuestion(page);
    await pressOrb(page);
    await finishQuestion(page);
    await expect(stage).toHaveCount(0);
    await page.keyboard.press("Escape");
    const end = await returnPose(page, 460);
    const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
    expect(end[0]).toBeCloseTo(width / 2, 0);
    expect(end[1]).toBeCloseTo(height / 2, 0);
    expect(end[2]).toBeCloseTo(54, 0);
    await finishQuestion(page);
    await expect(page.locator(".from-orb")).toHaveCount(0);
    await expect(stage).toHaveAttribute("data-phase", "orbit");
  } finally {
    release();
  }
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
});

test("長押しでオーブから1体が飛び出し、判断待ちを調べて元の一覧に戻る", async ({ page }) => {
  const { ask } = await setup(page, "orb-question");
  await ask("週末のお知らせを準備する");
  await page.goto("/app?orb-question#tasks");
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
  await confirmAsk(dialog);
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
  await page.goto("/app#tasks");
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
  await dialog.getByRole("textbox").press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toContainText("おはようございます");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("離陸はオーブの中心から始まり、入力欄の後に送信ボタンが現れる", async ({ page }) => {
  await setup(page, "orb-animation");
  await page.goto("/app#tasks");
  const orb = page.locator("nav .home-icon");
  const box = (await orb.boundingBox())!;
  await pauseQuestion(page);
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

test("Todoの長押しは上の1体から始まり、飛行途中のEscでも元へ戻る", async ({ page }) => {
  const { ask } = await setup(page, "orb-upper-origin");
  const quiet = await page.request.patch("/api/tasks/notifications", {
    headers: { origin: new URL(page.url()).origin },
    data: { topic: "question", enabled: false },
  });
  expect(quiet.ok()).toBe(true);
  await ask("確認用のサンプル");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app?orb-upper#todo");
  const source = page.locator(".deck:not(.outgoing) .todo-perched-bird");
  await expect(source).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  const box = (await source.boundingBox())!;
  const dialog = page.locator(".hayate-ask");
  const clone = dialog.locator(".ask-bird");
  const orb = page.locator("nav .home-icon .bird");
  const seek = (id: string, ms: number) => dialog.evaluate((el, time) => {
    for (const animation of el.getAnimations({ subtree: true })) {
      if (animation.id === time.id) animation.currentTime = time.ms;
    }
  }, { id, ms });
  const allSeek = (ms: number) => dialog.evaluate((el, time) => {
    for (const a of el.getAnimations({ subtree: true })) if (!(a instanceof CSSAnimation)) a.currentTime = time;
  }, ms);
  const boxNear = (a: {x: number; y: number; width: number; height: number} | null, b: typeof box) => {
    expect(a).not.toBeNull();
    expect(a!.x + a!.width / 2).toBeCloseTo(b.x + b.width / 2, 0);
    expect(a!.y + a!.height / 2).toBeCloseTo(b.y + b.height / 2, 0);
    expect(Math.abs(a!.height - b.height)).toBeLessThan(2);
  };
  await pauseQuestion(page);
  const shot = async (name: string) => {
    if (process.env.TAKA_HAYATE_EVIDENCE) {
      await page.screenshot({ path: test.info().outputPath(name + ".png") });
    }
  };
  await shot("todo-hayate-perched");
  await pressOrb(page);
  await allSeek(0);
  boxNear(await clone.boundingBox(), box);
  await expect(orb).toBeHidden();
  await expect(source).toBeHidden();
  await allSeek(360);
  const midway = (await clone.boundingBox())!;
  expect(midway.y).toBeGreaterThan(box.y);
  expect(midway.height).toBeGreaterThan(box.height);
  await shot("todo-hayate-outward");
  await page.keyboard.press("Escape");
  await seek("hayate-ask-return", 0);
  boxNear(await clone.boundingBox(), midway);
  await seek("hayate-ask-return", 300);
  await shot("todo-hayate-return");
  await seek("hayate-ask-return", 460);
  boxNear(await clone.boundingBox(), box);
  await dialog.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => {
    if (!(a instanceof CSSAnimation)) a.finish();
  }));
  await expect(dialog).toHaveCount(0);
  await expect(source).toBeVisible();
  await expect(orb).toBeHidden();

  // Opening again after a viewport change uses the newly laid-out endpoint.
  await page.setViewportSize({ width: 320, height: 720 });
  const narrow = (await source.boundingBox())!;
  await pressOrb(page);
  await seek("hayate-ask-flight", 0);
  boxNear(await clone.boundingBox(), narrow);
  await page.evaluate(() => { location.hash = "#tasks"; });
  await expect(dialog).toHaveCount(0);
  await expect(orb).toBeVisible();
});

test("返信0件でも上から往復し、見切れた位置や動きを減らす設定では無理に戻らない", async ({ page }) => {
  await setup(page, "orb-upper-empty");
  await page.goto("/app?orb-empty#todo");
  const source = page.locator("#todo-greeting-replay .hayate-lift svg");
  const dialog = page.locator(".hayate-ask");
  const orb = page.locator("nav .home-icon");
  await expect(source).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await pauseQuestion(page);
  const seek = (id: string, ms: number) => dialog.evaluate((el, position) => {
    const animation = el.getAnimations({ subtree: true }).find(a => a.id === position.id)!;
    animation.currentTime = position.ms;
    return animation.effect?.getTiming().duration;
  }, { id, ms });
  const finish = () => dialog.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => {
    if (!(a instanceof CSSAnimation)) a.finish();
  }));
  const center = (node: HTMLElement | SVGElement) => {
    const box = node.getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const expectAt = async (target: typeof source) => {
    const endpoint = await target.evaluate(center);
    const actual = await dialog.locator(".ask-bird").evaluate(center);
    expect(Math.abs(actual[0] - endpoint[0])).toBeLessThan(2);
    expect(Math.abs(actual[1] - endpoint[1])).toBeLessThan(2);
  };

  await pressOrb(page);
  await expect(source).toBeHidden();
  await seek("hayate-ask-flight", 0);
  await expectAt(source);
  await finish();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await seek("hayate-ask-return", 460);
  await expectAt(source);
  await finish();
  await expect(dialog).toHaveCount(0);
  await expect(source).toBeVisible();

  // Simulate a scrolled-off bird while preserving the actual hold interaction.
  await source.evaluate(el => { (el as SVGElement).style.translate = "0 -200vh"; });
  await pressOrb(page);
  await seek("hayate-ask-flight", 0);
  await expectAt(orb);
  await page.keyboard.press("Escape");
  expect(await seek("hayate-ask-return", 0)).toBe(160);
  await finish();
  await expect(dialog).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await pressOrb(page);
  expect(await dialog.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test.describe("質問画面の空", () => {
  test.use({ timezoneId: "UTC" });
  test("アカウントメニューから開いた空は入力を保って朝・昼・夕・夜に切り替わる", async ({ page }) => {
    const { ask } = await setup(page, "ask-sky");
    await ask("週末のお知らせを準備する");
    await page.goto("/app?ask-sky#tasks");
    await openHayateShortcut(page);
    const dialog = page.locator(".hayate-ask");
    const field = dialog.getByRole("textbox");
    await field.fill("判断待ち");
    const sky = page.locator("#mobile-sky");
    for (const [hour, light] of [[5,"morning"], [9,"day"], [18,"evening"], [19,"night"]] as const) {
      await page.clock.setFixedTime(new Date(Date.UTC(2026, 4, 1, hour)));
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(sky).toHaveAttribute("data-light", light);
      await expect(dialog.locator(".ask-weather")).toHaveCSS("background-image",
        await sky.evaluate(el => getComputedStyle(el).backgroundImage));
      await expect(field).toHaveValue("判断待ち");
      if (light === "evening") await page.screenshot({path:test.info().outputPath("evening.png"), animations:"disabled"});
    }
    await dialog.getByRole("button", { name:"質問する" }).tap();
    await confirmAsk(dialog);
    await expect(dialog.locator(".hayate-answer")).toContainText("週末のお知らせを準備する");
    const surface = await page.evaluate(() => getComputedStyle(document.querySelector("body > header")!).backgroundColor);
    for (const selector of ["form", "section"]) {
      await expect(dialog.locator(selector)).toHaveCSS("background-color", surface);
    }
    await page.screenshot({path:test.info().outputPath("night.png"), animations:"disabled"});
  });

  test("オーブ長押しでも昼のダーク設定と雨を引き継ぐ", async ({ page }) => {
    await setup(page, "orb-sky");
    await page.clock.setFixedTime(new Date(Date.UTC(2026, 4, 1, 12)));
    await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({theme:"dark", sky:"rain"})));
    await page.goto("/app?orb-sky#tasks");
    const sky = page.locator("#mobile-sky");
    await expect(sky).toHaveAttribute("data-light", "night");
    await expect(sky).toHaveAttribute("data-weather", "rain");
    await pressOrb(page);
    const weather = page.locator(".hayate-ask .ask-weather");
    await expect(weather).toHaveCSS("background-image", await sky.evaluate(el => getComputedStyle(el).backgroundImage));
    const stars = await sky.evaluate(el => getComputedStyle(el, "::after").opacity);
    expect(await weather.evaluate(el => getComputedStyle(el, "::before").opacity)).toBe(stars);
    await expect(weather.locator(".precipitation")).not.toHaveCSS("background-image", "none");
    await expect(weather.locator(".precipitation")).toHaveCSS("background-image",
      await sky.locator(".precipitation").evaluate(el => getComputedStyle(el).backgroundImage));
    await page.screenshot({path:test.info().outputPath("rain.png"), animations:"disabled"});
  });
});
