import { expect, test } from "@playwright/test";
import { loginByAPI } from "./task-client";
import { seedDisplay } from "./contrast";

test("アカウントメニューの風景は相棒の足元でなじみ、名前と閉じる操作を遮らない", async ({ page, baseURL }) => {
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
    [1280, "light", "akane", "akane", "flower-field"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: width === 320 ? "reduce" : "no-preference" });
    await seedDisplay(page, { theme, companion, textSize: width < 500 ? "largest" : "normal" });
    await page.goto(`/app?menu=${width}-${companion}#tasks`);
    const trigger = page.locator("#profile");
    await trigger.click();
    const menu = page.locator("#settings-menu");
    const header = menu.locator(".identity");
    const close = menu.getByRole("button", {name:"閉じる", exact:true});
    await expect(menu.locator("#profile-name")).toHaveText(name);
    await expect(page.locator("body")).toHaveAttribute("data-companion", companion);
    await menu.evaluate(async el => {
      await Promise.all(el.getAnimations().map(a => a.finished));
      const header = el.querySelector(".identity")!;
      await Promise.all(["::before", "::after"].map(pseudo => {
        const img = new Image();
        img.src = getComputedStyle(header, pseudo).backgroundImage.slice(5,-2);
        return img.decode();
      }));
    });
    if (process.env.TAKA_SCREENSHOTS)
      await page.screenshot({path: `${process.env.TAKA_SCREENSHOTS}/menu-${width}-${companion}.png`});
    const layout = await header.evaluate(el => {
      const field = el.querySelector("#profile-name")!.getBoundingClientRect();
      const dismiss = el.querySelector("button")!.getBoundingClientRect();
      const bird = getComputedStyle(el, "::after");
      const hills = getComputedStyle(el, "::before");
      const right = el.getBoundingClientRect().right - parseFloat(bird.right);
      return { nameGap: right - parseFloat(bird.width) - field.right, closeGap: dismiss.left - right,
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
    await close.click();
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  }
});
