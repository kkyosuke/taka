import { expect, test } from "@playwright/test";
import { loginByAPI } from "./task-client";
import { seedDisplay } from "./contrast";

test.use({ hasTouch: true });

test("アカウントメニューの風景は相棒の足元でなじみ、名前と閉じる操作を遮らない", async ({ page, baseURL }) => {
  await page.clock.install();
  await loginByAPI(page.request, "sky@example.test");
  const name = "青空イベント制作チーム";
  const saved = await page.request.post("/api/auth/update-user", {
    headers: { origin: new URL(baseURL!).origin }, data: { name },
  });
  expect(saved.ok()).toBe(true);
  for (const [width, theme, companion, art, scene] of [
    [390, "light", "hayate", "mascot", "hills"],
    [320, "dark", "hayate", "mascot", "hills"],
    [390, "dark", "nagi", "nagi", "coast"],
    [390, "light", "akane", "akane", "flower-field"],
    [1280, "light", "akane", "akane", "flower-field"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: width === 320 ? "reduce" : "no-preference" });
    await seedDisplay(page, { theme, companion, textSize: width < 500 ? "largest" : "normal" });
    await page.goto(`/app?menu=${width}-${companion}#tasks`);
    const trigger = page.locator("#profile");
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1500));
    await trigger.click();
    const menu = page.locator("#settings-menu");
    const header = menu.locator(".identity");
    const close = menu.getByRole("button", {name:"閉じる", exact:true});
    await expect(menu.locator("#profile-name")).toHaveText(name);
    await expect(page.locator("body")).toHaveAttribute("data-companion", companion);
    const incoming = page.locator(".settings-traveler");
    await expect(close).toBeFocused();
    if (width === 390) {
      await expect(incoming).toHaveCount(1);
      await expect(incoming).toHaveCSS("pointer-events", "none");
      await expect(incoming).toHaveAttribute("aria-hidden", "true");
      expect(await incoming.evaluate(el => el.matches(":popover-open"))).toBe(true);
      const delta = (selector: string) => incoming.evaluate((el, target) => {
        const a = el.getBoundingClientRect(), b = document.querySelector(target)!.getBoundingClientRect();
        return Math.hypot(a.x + a.width/2 - b.x - b.width/2, a.y + a.height/2 - b.y - b.height/2);
      }, selector);
      const origin = await delta("nav .home-icon .bird");
      expect(origin).toBeLessThan(4);
      await page.clock.runFor(320);
      await expect(close).toHaveCSS("background-image", "none");
      await expect(page.locator("nav .home-icon .bird")).toHaveCSS("opacity", "0");
      if (process.env.TAKA_SCREENSHOTS)
        await page.screenshot({path: process.env.TAKA_SCREENSHOTS + "/entry-" + companion + ".png"});
      await page.clock.runFor(320);
      const landing = await delta("#settings-menu .dialog-dismiss");
      console.log(companion, "entry distance", origin, landing);
      expect(landing).toBeLessThan(4);
      await page.clock.runFor(60);
    }
    await expect(incoming).toHaveCount(0);
    await page.clock.resume();
    await menu.evaluate(async el => {
      await Promise.all(el.getAnimations().map(a => a.finished));
      const header = el.querySelector(".identity")!;
      await Promise.all([getComputedStyle(header, "::before"), getComputedStyle(header.querySelector("button")!)].map(style => {
        const img = new Image();
        img.src = style.backgroundImage.slice(5,-2);
        return img.decode();
      }));
    });
    await expect(close).toHaveText("");
    await expect(header.getByRole("button")).toHaveCount(1);
    if (process.env.TAKA_SCREENSHOTS)
      await page.screenshot({path: `${process.env.TAKA_SCREENSHOTS}/menu-${width}-${companion}.png`});
    const layout = await header.evaluate(el => {
      const field = el.querySelector("#profile-name")!.getBoundingClientRect();
      const dismiss = el.querySelector("button")!.getBoundingClientRect();
      const bird = getComputedStyle(el.querySelector("button")!);
      const hills = getComputedStyle(el, "::before");
      const right = el.getBoundingClientRect().right;
      return { nameGap: dismiss.left - field.right, closeGap: right - dismiss.right,
        closeSize: Math.min(dismiss.width, dismiss.height), overflow: el.scrollWidth - el.clientWidth,
        filter: hills.filter, mask: hills.maskImage, scene: hills.backgroundImage, art: bird.backgroundImage };
    });
    console.log(width, companion, layout.nameGap, layout.closeGap, layout.closeSize);
    expect(layout.art).toContain("/brand/" + art + ".svg");
    expect(layout.scene).toContain("settings-" + scene + ".svg#settings-still");
    expect(layout.mask).toContain("radial-gradient");
    expect(layout.filter).toBe(theme === "dark" ? "brightness(0.57)" : "none");
    expect(layout.nameGap).toBeGreaterThanOrEqual(0);
    expect(layout.closeGap).toBeGreaterThanOrEqual(0);
    expect(layout.closeSize).toBeGreaterThanOrEqual(44);
    expect(layout.overflow).toBe(0);
    const traveler = page.locator(".settings-traveler");
    const orb = page.locator("nav .home-icon .bird");
    // Freeze only the idle bob so the resting pose is a fixed reference.
    await orb.evaluate(el => el.style.setProperty("animation", "none", "important"));
    const home = await orb.boundingBox();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1500));
    if (width < 500) await close.tap();
    else await close.click();
    await expect(menu).toBeHidden();
    if (width === 390) {
      await expect(traveler).toHaveCount(1);
      await expect(orb).toHaveCSS("opacity", "0");
      await page.clock.runFor(320);
      if (process.env.TAKA_SCREENSHOTS)
        await page.screenshot({path: `${process.env.TAKA_SCREENSHOTS}/return-${companion}.png`});
      await page.clock.runFor(320);
      const landing = await traveler.boundingBox();
      expect(Math.abs(landing!.x + landing!.width / 2 - (home!.x + home!.width / 2))).toBeLessThan(4);
      expect(Math.abs(landing!.y + landing!.height / 2 - (home!.y + home!.height / 2))).toBeLessThan(4);
      await page.clock.runFor(60);
      await expect(orb).toHaveCSS("opacity", "1");
      expect(await orb.boundingBox()).toEqual(home);
    }
    await expect(traveler).toHaveCount(0);
    await page.clock.resume();
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(/#tasks$/);
  }
  for (const key of ["Enter", "Space", "Escape", "outside"]) {
    const trigger = page.locator("#profile");
    await trigger.press("Enter");
    const menu = page.locator("#settings-menu");
    const close = menu.getByRole("button", {name:"閉じる", exact:true});
    await expect(close).toBeFocused();
    if (key === "outside") await page.mouse.click(10, 400);
    else await page.keyboard.press(key);
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  }
});

test("Todoの挨拶から開いたメニューは相棒で閉じると元の挨拶に戻る", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginByAPI(page.request, "menu-greeting@example.test");
  await page.clock.install();
  await page.goto("/app#todo");
  const greeting = page.locator("#todo-greeting-replay");
  await expect(greeting).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1500));
  const offset = await page.locator("#profile").evaluate((el: HTMLElement) => {
    const origin = document.querySelector("#todo-greeting-replay .hayate-lift svg")!.getBoundingClientRect();
    el.click();
    const bird = document.querySelector(".settings-traveler")!.getBoundingClientRect();
    return Math.hypot(origin.x + origin.width/2 - bird.x - bird.width/2,
      origin.y + origin.height/2 - bird.y - bird.height/2);
  });
  expect(offset).toBeLessThan(4);
  const close = page.locator("#settings-menu").getByRole("button", { name: "閉じる", exact: true });
  await expect(close).toBeVisible();
  await page.clock.runFor(700);
  await expect(page.locator(".settings-traveler")).toHaveCount(0);
  await close.tap();
  await expect(greeting).toHaveCSS("opacity", "0");
  await page.clock.runFor(1184);
  const delta = await page.evaluate(() => {
    const source = document.querySelector(".settings-traveler")!.getBoundingClientRect();
    const target = document.querySelector("#todo-greeting-replay .hayate-lift svg")!.getBoundingClientRect();
    return Math.hypot(source.x + source.width / 2 - target.x - target.width / 2,
      source.y + source.height / 2 - target.y - target.height / 2);
  });
  expect(delta).toBeLessThan(6);
  await page.clock.runFor(64);
  await expect(page.locator(".settings-traveler")).toHaveCount(0);
  await expect(greeting).toHaveCSS("opacity", "1");
  await expect(page.locator("#profile")).toBeFocused();
});

test("入場中のEscape、閉じる操作と帰還中のタブ移動で相棒を残さない", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await loginByAPI(page.request, "menu-interrupt@example.test");
  await seedDisplay(page, { theme: "dark", textSize: "largest", companion: "nagi" });
  await page.clock.install();
  await page.goto("/app#tasks");
  const profile = page.locator("#profile");
  const traveler = page.locator(".settings-traveler");
  await expect(profile).toBeVisible();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1500));
  await profile.tap();
  await page.clock.runFor(320);
  await expect(traveler).toHaveCount(1);
  if (process.env.TAKA_SCREENSHOTS)
    await page.screenshot({ path: process.env.TAKA_SCREENSHOTS + "/entry-320.png" });
  await page.keyboard.press("Escape");
  await expect(traveler).toHaveCount(0);
  await expect(profile).toBeFocused();
  await profile.tap();
  await page.clock.runFor(320);
  await page.locator("#settings-menu .identity .dialog-dismiss").tap();
  await expect(traveler).toHaveCount(1);
  await expect(page.locator("body")).toHaveAttribute("data-settings-flight", "out");
  await expect(profile).toBeFocused();
  await page.locator('nav a[href="#todo"]').tap();
  await expect(page).toHaveURL(/#todo$/);
  await expect(traveler).toHaveCount(0);
  await page.clock.runFor(800);
  await expect(page.locator("body")).not.toHaveAttribute("data-settings-flight", /.+/);
});
