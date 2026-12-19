import { expect, test, type Page } from "@playwright/test";
import { login } from "./task-client";
import { capture, setup } from "./workflow";

async function openDisplay(page: Page) {
  await page.getByRole("button", { name: "設定を開く" }).click();
  await page.locator("[data-display]:visible").click();
  await expect(page).toHaveURL(/#display$/);
}

for (const [width, ip] of [[320, "192.0.2.231"], [1366, "192.0.2.232"]] as const) {
  test(`${width}pxで相棒の選択は保存後に反映し、元に戻せる`, async ({page}) => {
    await page.setExtraHTTPHeaders({"x-forwarded-for":ip});
    await page.setViewportSize({width, height:820});
    await page.emulateMedia({reducedMotion:"reduce"});
    await login(page, `companion-picker-${width}@example.test`);
    const body = page.locator("body");
    const header = page.getByRole("banner");
    const home = header.getByRole("link", {name:"taka ホーム"});
    const brand = home.locator("img.brand-icon");
    const brandImage = await brand.getAttribute("src");
    const ask = (name: string) => header.getByRole("button", {name: name + "に聞く", exact:true});
    const group = page.getByRole("group", {name:"相棒キャラクター"});
    const hayate = group.getByRole("radio", {name:"ハヤテ"});
    const nagi = group.getByRole("radio", {name:"ナギ"});
    const save = page.getByRole("button", {name:"この端末に保存"});
    const orbBird = page.locator("nav .home-icon svg.bird");
    await expect(ask("ハヤテ")).toBeVisible();
    await openDisplay(page);
    await expect(hayate).toBeChecked();
    await capture(page, `companion-picker-${width}-hayate`);
    const cards = await group.locator(".companion-choice").evaluateAll(nodes =>
      nodes.map(node => {
        const {left, right, top, width} = node.getBoundingClientRect();
        return {left, right, top, width};
      }),
    );
    expect(cards).toHaveLength(2);
    expect(cards[0].top).toBeCloseTo(cards[1].top);
    expect(cards[0].width).toBeCloseTo(cards[1].width, 0);
    expect(cards[0].right).toBeLessThan(cards[1].left);
    expect(cards[1].right).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await hayate.focus();
    await hayate.press("ArrowRight");
    await expect(nagi).toBeChecked();
    await expect(ask("ハヤテ")).toBeVisible();
    await home.click();
    await expect(page).toHaveURL(/#todo$/);
    await openDisplay(page);
    await expect(hayate).toBeChecked();

    await nagi.check();
    await save.click();
    await expect(body).toHaveAttribute("data-companion", "nagi");
    await expect(ask("ナギ")).toBeVisible();
    await expect(brand).toHaveAttribute("src", brandImage!);
    if (width === 320) await expect(orbBird).toHaveAttribute("data-companion-id", "nagi");
    await home.click();
    await expect(page).toHaveURL(/#todo$/);
    await page.reload();
    await expect(ask("ナギ")).toBeVisible();
    await openDisplay(page);
    await expect(nagi).toBeChecked();
    await capture(page, `companion-picker-${width}-nagi`);
    await hayate.check();
    await save.click();
    await expect(ask("ハヤテ")).toBeVisible();
    await expect(brand).toHaveAttribute("src", brandImage!);
  });
}

test("選んだナギがTodoのカードと質問画面に出て、SVGの定義を共有しない", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({
    companion: "nagi", theme: "dark",
  })));
  const { ask } = await setup(page, "companion-nagi-surfaces");
  await ask("相棒表示を確認");
  await page.goto("/?companion-test#todo");
  await expect(page.getByRole("heading", { name: "相棒表示を確認" })).toBeVisible();
  await expect(page.locator(".todo-perched-bird")).toHaveAttribute("src", "/brand/nagi.svg");
  await expect(page.locator("nav .home-icon svg.bird")).toHaveAttribute("data-companion-id", "nagi");
  await page.getByRole("button", { name: "ナギに聞く" }).click();
  const dialog = page.getByRole("dialog", { name: "ナギに聞く" });
  await expect(dialog.getByRole("textbox", { name: "ナギへのメッセージ" })).not.toBeFocused();
  await expect(dialog.locator(".ask-sky img")).toHaveAttribute("src", "/brand/nagi.svg");
  await dialog.getByRole("button", { name: "閉じる" }).click();

  const marks = await page.locator("body [data-companion-id] [id]").evaluateAll(nodes => nodes.map(n => n.id));
  expect(marks.length).toBeGreaterThan(1);
  expect(new Set(marks).size).toBe(marks.length);
});

test("ログイン済みのPWA起動と静止表示も保存済みのナギから始まる", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({ companion: "nagi" })));
  await login(page, "companion-nagi-startup@example.test");
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/board", async route => {
    await hold;
    await route.continue();
  });
  try {
    await page.goto("/?launch=home#todo", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".pwa-startup img")).toHaveAttribute("src", "/brand/nagi.svg");
    await expect(page.locator("nav .home-icon svg.bird")).toHaveAttribute("data-companion-id", "nagi");
  } finally { release(); }
  await expect(page.locator(".pwa-startup")).toBeHidden();
  await expect(page.locator("#todo-greeting-replay svg")).toHaveAttribute("data-companion-id", "nagi");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
});

test("ナギの横向きの飛行から正面に着地し、長押しでもナギが現れる", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({
    companion: "nagi", theme: "light",
  })));
  const { ask } = await setup(page, "companion-nagi-flight");
  await ask("ナギの着地確認");
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/board", async route => {
    await hold;
    await route.continue();
  });
  try {
    await page.goto("/?companion-flight#todo", { waitUntil: "domcontentloaded" });
    const motion = page.locator(".todo-flight-stage");
    await expect(motion.locator('img[data-facing="right"]')).toHaveAttribute("src", "/brand/nagi-profile.svg");
    await expect(motion.locator('img[data-facing="front"]')).toHaveAttribute("src", "/brand/nagi.svg");
  } finally { release(); }
  await expect(page.locator(".todo-perched-bird")).toBeVisible();
  const orb = await page.locator("nav .home-icon").boundingBox();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart", touchPoints: [{ x: orb!.x + orb!.width / 2, y: orb!.y + orb!.height / 2 }],
  });
  try {
    await expect(page.getByRole("dialog", { name: "ナギに聞く" }).locator("svg.ask-bird")).toHaveAttribute("data-companion-id", "nagi");
  } finally {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  }
  await expect(page.getByRole("textbox", { name: "ナギへのメッセージ" })).not.toBeFocused();
  await capture(page, "companion-nagi-question");
});
