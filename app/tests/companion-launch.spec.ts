import { expect, test, type Page } from "@playwright/test";
import { readable, setDarkMode } from "./contrast";
import { submitEmailCode } from "./task-client";
import { capture, setup } from "./workflow";

const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1";
const chrome = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const toggle = (p: Page) => p.getByRole("switch", {name: "この相棒をホーム画面のアイコンにも使う"});
const next = (p: Page) => p.getByRole("button", {name:"次のキャラクター"});
const manifest = (p: Page) => p.locator('link[rel="manifest"]');
const touch = (p: Page) => p.locator('link[rel="apple-touch-icon"]');
const help = (p: Page) => p.locator("#home-icon-help");
async function display(p: Page) {
  await p.locator("#profile").click();
  await p.locator("[data-display]:visible").click();
  await expect(p.locator("#display-settings")).toBeVisible();
  // The sliding panel is in the DOM before its controls reach their final positions.
  await expect(p.locator("body")).not.toHaveAttribute("data-settings-scene");
}
async function save(p: Page) {
  await p.getByRole("button", {name:"この端末に保存"}).click();
  await expect(p.locator("#page-settings")).toBeHidden();
}

test.describe("ホーム画面の相棒", () => {
  test.use({isMobile:true, hasTouch:true, userAgent:safari, reducedMotion:"reduce"});
  test("プレビューは保存まで反映せず、保存・再読込・相棒変更・解除を全起動画像に反映する", async ({page}) => {
    await setup(page, "home-companion");
    await setDarkMode(page);
    await page.reload();
    const links = page.locator('link[rel="apple-touch-startup-image"]');
    await display(page);
    await expect(toggle(page)).not.toBeChecked();
    await next(page).click();
    await toggle(page).check();
    await expect(page.locator("#display-settings [data-home-preview]")).toHaveAttribute("src", "/brand/nagi-180.png");
    await expect(help(page)).toContainText("Safari");
    await readable(help(page));
    await readable(page.locator(".home-icon-setting label span"));
    await expect(touch(page)).toHaveAttribute("href", "/apple-touch-icon.png");
    await expect(manifest(page)).toHaveAttribute("href", "/taka.webmanifest");
    await capture(page, "home-nagi-ios");
    await page.locator(".settings-up").click();
    await display(page);
    await expect(toggle(page)).not.toBeChecked();
    await next(page).click();
    await toggle(page).check();
    await save(page);
    await expect(touch(page)).toHaveAttribute("href", "/brand/nagi-180.png");
    await expect(manifest(page)).toHaveAttribute("href", "/brand/taka-nagi.webmanifest");
    await expect(links).toHaveCount(26);
    await expect(page.locator('link[rel="apple-touch-startup-image"][href^="/brand/nagi-launch-"]')).toHaveCount(26);
    const html = await (await page.request.get("/app?launch=home")).text();
    expect(html).toContain('href="/brand/nagi-180.png"');
    expect(html).toContain('href="/brand/nagi-launch-1170x2532.png"');
    expect(html).toContain('href="/brand/taka-nagi.webmanifest"');
    expect(html).toContain("--launch-background:#e7faf4");
    await page.reload();
    await display(page);
    await expect(toggle(page)).toBeChecked();
    await next(page).click();
    await save(page);
    await expect(touch(page)).toHaveAttribute("href", "/brand/akane-180.png");
    await expect(manifest(page)).toHaveAttribute("href", "/brand/taka-akane.webmanifest");
    await expect(page.locator('link[rel="apple-touch-startup-image"][href^="/brand/akane-launch-"]')).toHaveCount(26);
    await display(page);
    await toggle(page).uncheck();
    await expect(help(page)).toContainText("標準");
    await save(page);
    await expect(touch(page)).toHaveAttribute("href", "/apple-touch-icon.png");
    await page.reload();
    await expect(manifest(page)).toHaveAttribute("href", "/taka.webmanifest");
    await expect(page.locator('link[rel="apple-touch-startup-image"][href^="/brand/launch-"]')).toHaveCount(26);
    await expect(page.locator("body")).toHaveAttribute("data-companion", "akane");
    expect((await page.context().cookies()).some(c => c.name === "taka-home")).toBe(false);
  });

  test("Cookieだけ引き継ぐ新しいホーム画面アプリでも認証・同意からTodoまでナギで始まる", async ({page, context, baseURL}) => {
    await page.setExtraHTTPHeaders({"x-forwarded-for":"192.0.2.215"});
    await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
    await context.addCookies([{name:"taka-home", value:"nagi", url:baseURL!}]);
    await page.goto("/login");
    await expect(page.locator(".sky img")).toHaveAttribute("alt", "ハヤテ");
    for (const url of ["/register?launch=home", "/app?launch=home", "/?launch=home"]) {
      await page.goto(url);
      await expect(page.locator(".pwa-startup img")).toHaveAttribute("src", "/brand/nagi.svg");
      await expect(page.locator(".pwa-startup-wash")).toHaveCSS("background-color", "rgb(231, 250, 244)");
      await expect(page.locator(".sky img")).toHaveAttribute("alt", "ナギ");
    }
    await expect(page.locator(".pwa-startup")).toBeHidden();
    await capture(page, "home-nagi-login");
    await submitEmailCode(page, "home-standalone@example.test");
    await expect(page).toHaveURL(/\/consent\?launch=home/);
    await expect(page.locator(".pwa-startup img")).toHaveAttribute("src", "/brand/nagi.svg");
    await expect(page.locator(".sky img")).toHaveAttribute("alt", "ナギ");
    await page.getByRole("checkbox", {name:"利用規約に同意する"}).check();
    await page.getByRole("checkbox", {name:"プライバシーポリシーに同意する"}).check();
    await page.getByRole("button", {name:"同意して続ける"}).click();
    await expect(page.locator("#todo-greeting-replay svg")).toHaveAttribute("data-companion-id", "nagi");
    await display(page);
    await expect(toggle(page)).toBeChecked();
    await expect(help(page)).toContainText("Safariでも同じ設定");
  });
});

test.describe("Android のホーム画面", () => {
  test.use({isMobile:true, hasTouch:true, userAgent:chrome, viewport:{width:320, height:760}});
  test("保存後は古い追加確認を使わず、アカネのマニフェストと起動画面に切り替える", async ({page, context}) => {
    await setup(page, "home-android");
    await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({theme:"light"})));
    await page.reload();
    const chip = page.getByRole("button", {name:"ホーム画面に追加", exact:true});
    await expect(chip).toBeVisible();
    const cdp = await context.newCDPSession(page);
    expect((await cdp.send("Page.getAppManifest")).url).toMatch(/\/taka\.webmanifest$/);
    await page.evaluate(() => {
      window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", {cancelable:true}), {
        prompt() { document.body.dataset.oldPrompt = "yes"; },
        userChoice: Promise.resolve({outcome:"dismissed"}),
      }));
    });
    await display(page);
    await toggle(page).check();
    await page.getByRole("button", {name:"前のキャラクター"}).click();
    await expect(help(page)).toContainText("変更の承認");
    await readable(help(page));
    await readable(page.locator(".home-icon-setting label span"));
    await expect(toggle(page)).toBeInViewport({ratio:1});
    await capture(page, "home-akane-android");
    await save(page);
    const current = await cdp.send("Page.getAppManifest");
    expect(current.url).toMatch(/\/brand\/taka-akane\.webmanifest$/);
    expect(JSON.parse(current.data!)).toMatchObject({
      id:"/", scope:"/", start_url:"/app?launch=home", background_color:"#fff0f5",
      icons:[{src:"/brand/akane-192.png"}, {src:"/brand/akane-512.png"}],
    });
    await cdp.detach();
    await chip.click();
    await expect(page.locator("body")).not.toHaveAttribute("data-old-prompt", "yes");
    await expect(page.locator(".install-guide img")).toHaveAttribute("src", "/brand/akane-180.png");
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/tasks/board", async route => {
      await hold;
      await route.continue();
    }, {times:1});
    try {
      await page.goto("/app?launch=home", {waitUntil:"domcontentloaded"});
      await expect(page.locator(".pwa-startup svg")).toHaveAttribute("data-companion-id", "akane");
      await expect(page.locator(".pwa-startup-wash")).toHaveCSS("background-color", "rgb(255, 240, 245)");
      await capture(page, "home-akane-startup", "allow");
    } finally { release(); }
    await expect(page.locator(".pwa-startup")).toBeHidden();
    await expect(page.locator("#todo-greeting-replay svg")).toHaveAttribute("data-companion-id", "akane");
  });
});

test("PCでは未知のIDを無視し、キーボードでハヤテの正面アイコンを選べる", async ({page, context, baseURL}) => {
  await page.setViewportSize({width:1280, height:840});
  await context.addCookies([{name:"taka-home", value:"__proto__", url:baseURL!}]);
  await setup(page, "home-keyboard");
  await expect(touch(page)).toHaveAttribute("href", "/apple-touch-icon.png");
  await display(page);
  await expect(toggle(page)).not.toBeChecked();
  await capture(page, "home-default-pc");
  await toggle(page).press("Space");
  await expect(toggle(page)).toBeChecked();
  await readable(help(page));
  await capture(page, "home-hayate-pc");
  await save(page);
  await page.reload();
  await expect(touch(page)).toHaveAttribute("href", "/brand/hayate-180.png");
  await expect(manifest(page)).toHaveAttribute("href", "/taka.webmanifest");
  expect((await context.cookies()).find(c => c.name === "taka-home")?.value).toBe("hayate");
});

test("端末の保存に失敗した場合は追加用リンクや Cookie を変更せず、次の保存で反映する", async ({page}) => {
  await setup(page, "home-retry");
  await display(page);
  await next(page).click();
  await toggle(page).check();
  await page.evaluate(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key !== "taka.display.v1") return save.call(this, key, value);
      Storage.prototype.setItem = save;
      throw new DOMException("Full", "QuotaExceededError");
    };
  });
  page.once("dialog", dialog => dialog.accept());
  await save(page);
  await expect(manifest(page)).toHaveAttribute("href", "/taka.webmanifest");
  expect((await page.context().cookies()).some(c => c.name === "taka-home")).toBe(false);
  await display(page);
  await save(page);
  await expect(manifest(page)).toHaveAttribute("href", "/brand/taka-nagi.webmanifest");
});
