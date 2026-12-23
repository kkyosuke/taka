import { openHayateShortcut } from "./hayate-quick";
import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test, type Page } from "@playwright/test";
import { login, loginByAPI } from "./task-client";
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
    const checkShortcut = async (name: string) => {
      const mobile = width === 320;
      const menu = page.locator("#settings-menu");
      if (mobile) await header.getByRole("button", { name: "設定を開く" }).click();
      await expect((mobile ? menu : header).getByRole("button", { name: name + "に聞く", exact: true })).toBeVisible();
      if (mobile) {
        await page.keyboard.press("Escape");
        await expect(menu).toBeHidden();
      }
    };
    const group = page.getByRole("group", {name:"相棒キャラクター"});
    const previous = group.getByRole("button", {name:"前のキャラクター"});
    const next = group.getByRole("button", {name:"次のキャラクター"});
    const name = group.getByRole("status");
    const art = group.locator(".settings-hayate svg");
    const dots = group.locator(".companion-dots");
    const checkPosition = async (index: number) => {
      await expect(dots).toHaveAccessibleName(`全3体のうち${index + 1}体目`);
      await expect(dots.locator("i")).toHaveCount(3);
      await expect(dots.locator("[data-current]")).toHaveCount(1);
      await expect(dots.locator("i").nth(index)).toHaveAttribute("data-current", "");
    };
    const save = page.getByRole("button", {name:"この端末に保存"});
    const orbBird = page.locator("nav .home-icon svg.bird");
    await checkShortcut("ハヤテ");
    await page.getByRole("button", { name: "設定を開く" }).click();
    await page.locator('#settings-menu a[href="#projects"]').click();
    const scene = page.locator(".settings-scene");
    const otherTitle = (await scene.locator("h1").boundingBox())!;
    const otherBird = (await scene.locator(".settings-hayate").boundingBox())!;
    await page.locator(".settings-up").click();
    await openDisplay(page);
    await expect(name).toHaveText("ハヤテ");
    await checkPosition(0);
    await expect(dots).toBeVisible();
    expect((await dots.boundingBox())!.y).toBeGreaterThan((await name.boundingBox())!.y);
    await expect(previous.locator("svg")).toHaveCSS("width", "16px");
    await expect(next.locator("svg")).toHaveCSS("width", "16px");
    await capture(page, `companion-picker-${width}-hayate`);
    const title = page.getByRole("heading", {name:"表示と振動", level:1});
    const [heading, left, center, right] = await Promise.all(
      [title, previous, art, next].map(node => node.boundingBox()),
    );
    expect(heading!.x + heading!.width).toBeLessThanOrEqual(left!.x);
    expect(left!.x + left!.width).toBeLessThanOrEqual(center!.x);
    expect(center!.x + center!.width).toBeLessThanOrEqual(right!.x);
    expect(right!.x + right!.width).toBeLessThanOrEqual(width);
    expect(heading).toMatchObject({ x: otherTitle.x, y: otherTitle.y, height: otherTitle.height });
    expect(center).toMatchObject({ y: otherBird.y, height: otherBird.height });
    expect(Math.abs(center!.x - otherBird.x)).toBeLessThanOrEqual(24);
    const markers = (await dots.boundingBox())!;
    const landscape = (await scene.boundingBox())!;
    expect(markers.y + markers.height).toBeLessThanOrEqual(landscape.y + landscape.height);
    expect(Math.abs(markers.x + markers.width / 2 - center!.x - center!.width / 2)).toBeLessThan(1);
    expect(Math.min(left!.width, left!.height, right!.width, right!.height)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await previous.focus();
    await previous.press("Enter");
    await expect(name).toHaveText("アカネ");
    await checkPosition(2);
    await expect(previous).toBeFocused();
    await previous.press("Enter");
    await expect(name).toHaveText("ナギ");
    await checkPosition(1);
    await expect(scene.locator(".settings-hills")).toHaveCSS("background-image", /settings-coast.svg#settings-still/);
    await expect(art).toHaveAttribute("data-companion-id", "nagi");
    await expect(previous).toBeFocused();
    await previous.click();
    await expect(name).toHaveText("ハヤテ");
    await next.click();
    await expect(name).toHaveText("ナギ");
    await next.click();
    await expect(name).toHaveText("アカネ");
    await checkPosition(2);
    await next.click();
    await expect(name).toHaveText("ハヤテ");
    await checkPosition(0);
    await next.click();
    await checkShortcut("ハヤテ");
    await home.click();
    await expect(page).toHaveURL(/#todo$/);
    await openDisplay(page);
    await expect(name).toHaveText("ハヤテ");
    await checkPosition(0);

    await next.click();
    await save.click();
    await expect(body).toHaveAttribute("data-companion", "nagi");
    await checkShortcut("ナギ");
    await expect(brand).toHaveAttribute("src", brandImage!);
    if (width === 320) await expect(orbBird).toHaveAttribute("data-companion-id", "nagi");
    await home.click();
    await expect(page).toHaveURL(/#todo$/);
    await page.reload();
    await checkShortcut("ナギ");
    await openDisplay(page);
    await expect(name).toHaveText("ナギ");
    await checkPosition(1);
    await capture(page, `companion-picker-${width}-nagi`);
    await previous.click();
    await save.click();
    await checkShortcut("ハヤテ");
    await expect(brand).toHaveAttribute("src", brandImage!);
  });
}

test("選んだナギがTodoのカードと質問画面に出て、SVGの定義を共有しない", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({
    companion: "nagi", theme: "dark",
  })));
  await stubHayate(page);
  const { ask } = await setup(page, "companion-nagi-surfaces");
  await ask("相棒表示を確認");
  await page.goto("/app?companion-test#todo");
  await expect(page.getByRole("heading", { name: "相棒表示を確認" })).toBeVisible();
  await expect(page.locator(".todo-perched-bird")).toHaveAttribute("src", "/brand/nagi.svg");
  await expect(page.locator("nav .home-icon svg.bird")).toHaveAttribute("data-companion-id", "nagi");
  await openHayateShortcut(page);
  const dialog = page.getByRole("dialog", { name: "ナギに聞く" });
  await expect(dialog.getByRole("textbox", { name: "ナギへのメッセージ" })).not.toBeFocused();
  await expect(dialog.locator(".ask-sky img")).toHaveAttribute("src", "/brand/nagi.svg");
  await dialog.getByRole("textbox").fill("こんにちは！");
  await dialog.getByRole("textbox").press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toContainText("こんにちは！ナギです");
  await dialog.getByRole("button", { name: "閉じる" }).click();

  const marks = await page.locator("body [data-companion-id] [id]").evaluateAll(nodes => nodes.map(n => n.id));
  expect(marks.length).toBeGreaterThan(1);
  expect(new Set(marks).size).toBe(marks.length);
});

test("ログイン済みのPWA起動と静止表示も保存済みのナギから始まる", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({ companion: "nagi" })));
  await loginByAPI(page.request, "companion-nagi-startup@example.test");
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/board", async route => {
    await hold;
    await route.continue();
  });
  try {
    await page.goto("/app?launch=home#todo", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".pwa-startup svg")).toHaveAttribute("data-companion-id", "nagi");
    await expect(page.locator("nav .home-icon svg.bird")).toHaveAttribute("data-companion-id", "nagi");
  } finally { release(); }
  await expect(page.locator(".pwa-startup")).toBeHidden();
  await expect(page.locator("#todo-greeting-replay svg")).toHaveAttribute("data-companion-id", "nagi");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
});

async function holdOrb(page: Page, id: string, name: string) {
  const orb = await page.locator("nav .home-icon").boundingBox();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart", touchPoints: [{ x: orb!.x + orb!.width / 2, y: orb!.y + orb!.height / 2 }],
  });
  try {
    const dialog = page.getByRole("dialog", { name: name + "に聞く" });
    await expect(dialog.locator("svg.ask-bird")).toHaveAttribute("data-companion-id", id);
  } finally {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  }
}

test("アカネは挨拶と長押しの質問で頭と足が胴から離れない", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({ companion: "akane" })));
  await setup(page, "akane-geometry", { open: true });
  const greeting = page.locator("#todo-greeting-replay svg");
  await expect(greeting).toBeVisible();
  await expect(greeting).toHaveAttribute("data-companion-id", "akane");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);

  // Read the painted parts in the artwork's coordinates, removing the
  // motion of the entire bird and its ancestors from the measurement.
  const sample = (selector: string, times: number[]) => page.locator(selector).evaluate((el, ticks) => {
    const svg = el as SVGSVGElement;
    const part = (name: string, edge: number) => {
      const node = svg.querySelector<SVGGraphicsElement>(name)!;
      const box = node.getBBox();
      const relative = svg.getScreenCTM()!.inverse().multiply(node.getScreenCTM()!);
      const point = new DOMPoint(box.x + box.width / 2, box.y + box.height * edge).matrixTransform(relative);
      return (point.y - svg.viewBox.baseVal.y) / svg.viewBox.baseVal.height;
    };
    return ticks.map(time => {
      for (const animation of svg.getAnimations({ subtree: true })) {
        if (!(animation instanceof CSSAnimation)) continue;
        animation.pause();
        animation.currentTime = time;
      }
      return { head: part(".hayate-nod", .5), feet: part(".hayate-feet", 1) };
    });
  }, times);
  await expect(greeting.locator(".hayate-nod")).toHaveCSS("animation-name", "hayate-nod");
  const poses = await sample("#todo-greeting-replay svg", [0, 840, 1080, 1710, 3420]);
  expect(poses[1].feet).toBeGreaterThan(poses[0].feet);
  expect(poses[4].head).toBeGreaterThan(poses[0].head);
  await capture(page, "akane-greeting-nod", "allow");
  await holdOrb(page, "akane", "アカネ");
  await expect(page.locator("dialog[open] .hayate-nod")).toHaveCSS("animation-name", "ask-nod");
  const question = await sample("dialog[open] svg.ask-bird", [1700]);
  await expect(page.locator("dialog[open] form")).not.toHaveAttribute("inert");
  await capture(page, "akane-question-nod", "allow");
  for (const { head, feet } of [...poses, ...question]) {
    expect(head).toBeGreaterThan(.28);
    expect(head).toBeLessThan(.46);
    expect(feet).toBeGreaterThan(.76);
    expect(feet).toBeLessThan(.84);
  }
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
    await page.goto("/app?companion-flight#todo", { waitUntil: "domcontentloaded" });
    const motion = page.locator(".todo-flight-stage");
    await expect(motion.locator('img[data-facing="right"]')).toHaveAttribute("src", "/brand/nagi-profile.svg");
    await expect(motion.locator('img[data-facing="front"]')).toHaveAttribute("src", "/brand/nagi.svg");
  } finally { release(); }
  await expect(page.locator(".todo-perched-bird")).toBeVisible();
  await holdOrb(page, "nagi", "ナギ");
  await expect(page.getByRole("textbox", { name: "ナギへのメッセージ" })).not.toBeFocused();
  await capture(page, "companion-nagi-question");
});

test("アカネを保存するとTodoの挨拶と質問に反映し、再読み込みしても保持する", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setup(page, "companion-akane-picker", { open: true });
  await expect(page.locator("#todo-greeting-text")).toHaveText("お疲れさま！");
  await openDisplay(page);
  const picker = page.getByRole("group", { name: "相棒キャラクター" });
  await picker.getByRole("button", { name: "前のキャラクター" }).click();
  await expect(picker.getByRole("status")).toHaveText("アカネ");
  await expect(picker.getByRole("img")).toHaveAccessibleName("全3体のうち3体目");
  await expect(picker.locator("svg[data-companion-id]")).toHaveAttribute("data-companion-id", "akane");
  await expect(page.locator("body")).toHaveAttribute("data-companion", "hayate");
  await capture(page, "companion-akane-settings");
  await page.getByRole("button", { name: "この端末に保存" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-companion", "akane");
  await page.getByRole("link", { name: "taka ホーム" }).click();
  await page.reload();
  await expect(page.locator("#todo-greeting-text")).toHaveText("ひと息つこう！");
  await expect(page.locator("#todo-greeting-replay svg")).toHaveAttribute("data-companion-id", "akane");
  await expect(page.locator(".todo-flight-stage, .todo-trail")).toHaveCount(0);
  await capture(page, "companion-akane-todo");
  await openHayateShortcut(page);
  const dialog = page.getByRole("dialog", { name: "アカネに聞く" });
  await expect(dialog.getByRole("textbox", { name: "アカネへのメッセージ" })).toBeVisible();
  await expect(dialog.locator(".ask-sky img")).toHaveAttribute("src", "/brand/akane.svg");
  await capture(page, "companion-akane-question");
});

test("アカネは横顔で星を残して飛び、正面でカードに着地する", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({
    companion: "akane", theme: "light",
  })));
  const { ask } = await setup(page, "companion-akane-flight");
  await ask("アカネの着地確認");
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/board", async route => {
    await hold;
    await route.continue();
  });
  try {
    await page.goto("/app?akane-flight#todo", { waitUntil: "domcontentloaded" });
    const motion = page.locator(".todo-flight-stage");
    await expect(motion.locator('img[data-facing="right"]')).toHaveAttribute("src", "/brand/akane-profile.svg");
    await expect(motion.locator('img[data-facing="front"]')).toHaveAttribute("src", "/brand/akane.svg");
    const star = motion.locator(".todo-trail .starlight");
    await expect(star).toHaveCount(9);
    await expect(star.first()).toHaveCSS("background-color", "rgb(255, 145, 186)");
  } finally { release(); }
  await expect(page.locator(".todo-perched-bird")).toHaveAttribute("src", "/brand/akane.svg");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
});
