import { expect, test, type Page } from "@playwright/test";
import { capture } from "./workflow";
import { login, submitEmailCode } from "./task-client";

const startup = (page: Page) => page.locator(".pwa-startup");
const todo = (page: Page) => page.locator("#page-todo");
async function holdBoard(page: Page) {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/board", async route => {
    await waiting;
    await route.continue();
  }, { times: 1 });
  return release;
}

async function observeLanding(page: Page, pause = false) {
  await page.addInitScript(hold => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      queueMicrotask(() => {
        if (animation.id !== "pwa-hayate-land") return;
        if (hold) animation.pause();
        document.documentElement.setAttribute("data-test-startup-landed",
          document.querySelector(".pwa-startup")?.getAttribute("data-startup-destination") ?? "unknown");
      });
      return animation;
    };
  }, pause);
}

test("ホーム画面からログイン・同意しても通常画面を操作でき、Todoへ戻る", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.217" });
  await page.setViewportSize({width: 320, height: 760});
  await page.goto("/login");
  await expect(startup(page)).toHaveCount(0);
  const hydrationErrors: string[] = [];
  page.on("console", message => {
    if (/hydrated|hydration/i.test(message.text())) hydrationErrors.push(message.text());
  });
  await page.goto("/?launch=home");
  await expect(page).toHaveURL(/\/login\?launch=home#todo$/);
  await expect(startup(page).locator("img")).toHaveAttribute("src", "/brand/mascot.svg");
  await expect(page.getByRole("heading", {name:"TAKAにログイン"})).toBeVisible();
  await submitEmailCode(page, "pwa-startup-login@example.test");
  await expect(page).toHaveURL(/\/consent\?launch=home/);
  await page.getByRole("checkbox", {name:"利用規約に同意する"}).check();
  await page.getByRole("checkbox", {name:"プライバシーポリシーに同意する"}).check();
  await page.getByRole("button", {name:"同意して続ける"}).click();
  await expect(todo(page)).toBeVisible();
  await expect(startup(page)).toBeHidden();
  await expect(page).not.toHaveURL(/launch=home/);
  await expect(page.getByRole("link", {name:"タスク一覧", exact:true}).first()).toBeVisible();
  expect(hydrationErrors).toEqual([]);
});

test("起動中の一羽がTodoオーブに着地し、通常の一覧には出さない", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.219" });
  await page.setViewportSize({width: 390, height: 844});
  await login(page, "pwa-startup-motion@example.test");
  await observeLanding(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/board", async route => {
    await held;
    await route.continue();
  });
  try {
    await page.goto("/?launch=home", {waitUntil:"domcontentloaded"});
    const label = startup(page).getByText("起動中…");
    await expect(label).toBeVisible();
    const centre = await startup(page).locator("img").boundingBox();
    const surface = await startup(page).boundingBox();
    expect(centre!.x + centre!.width / 2).toBeCloseTo(surface!.x + surface!.width / 2, 0);
    expect(Math.abs(centre!.y + centre!.height / 2 - surface!.y - surface!.height / 2)).toBeLessThan(24);
    await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  } finally { release(); }
  await expect(page.locator("html")).toHaveAttribute("data-test-startup-landed", "todo-orb");
  await expect(startup(page)).toBeHidden();
  await expect(page.locator(".pwa-startup-target,.todo-flight-stage")).toHaveCount(0);
  await expect(todo(page)).toHaveAttribute("data-todo-compact", "");
  await page.goto("/?launch=invalid#tasks");
  await expect(page.locator("#page-tasks")).toBeVisible();
  await expect(startup(page)).toHaveCount(0);
});

test("オーブへの降下中に取得した挨拶の相棒は、着地まで表示しない", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.215" });
  await login(page, "pwa-late-greeting@example.test");
  await observeLanding(page, true);
  const release = await holdBoard(page);
  try {
    await page.goto("/?launch=home", { waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("data-test-startup-landed", "todo-orb");
    await expect(todo(page)).toHaveAttribute("data-todo-loading", "");
  } finally { release(); }
  const art = page.locator("#todo-greeting-replay svg");
  await expect(todo(page)).toHaveAttribute("data-todo-compact", "");
  await expect(art).toHaveCSS("opacity", "0");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  if (process.env.TAKA_SCREENSHOTS) {
    await startup(page).locator("img").evaluate(el => {
      el.getAnimations().find(a => a.id === "pwa-hayate-land")!.currentTime = 240;
    });
    await capture(page, "startup-late-greeting", "allow");
  }
  await startup(page).locator("img").evaluate(el => el.getAnimations().forEach(a => a.finish()));
  await expect(startup(page)).toHaveCount(0);
  await expect(art).toHaveCSS("opacity", "1");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
});

test("起動画面を閉じても取得中なら中央の旋回を引き継ぐ", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.218" });
  await login(page, "pwa-pending-flight@example.test");
  await observeLanding(page, true);
  const release = await holdBoard(page);
  try {
    await page.goto("/?launch=home", { waitUntil: "domcontentloaded" });
    await expect(startup(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(startup(page)).toHaveCount(0);
    await expect(page.locator(".todo-flight-stage")).toHaveAttribute("data-phase", "orbit");
  } finally { release(); }
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
});

test("起動中に初回取得が失敗しても、再試行の待機中は旋回する", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.216" });
  await login(page, "pwa-retry-flight@example.test");
  await page.route("**/api/tasks/board", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/?launch=home");
  const retry = page.locator("#cards [data-board-retry]");
  await expect(retry).toBeVisible();
  await expect(startup(page)).toHaveCount(0);
  const release = await holdBoard(page);
  try {
    await retry.click();
    await expect(page.locator(".todo-flight-stage")).toHaveAttribute("data-phase", "orbit");
  } finally { release(); }
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
});

test("視差を減らす設定では飛ばず、通常URLもインストール先も保つ", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.220" });
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.setViewportSize({width: 320, height: 760});
  await login(page, "pwa-startup-reduced@example.test");
  await observeLanding(page);
  await page.goto("/?launch=home");
  await expect(todo(page)).toBeVisible();
  await expect(startup(page)).toBeHidden();
  await expect(page.locator("html")).not.toHaveAttribute("data-test-startup-landed");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await page.goto("/?ordinary-visit=1#todo");
  await expect(startup(page)).toHaveCount(0);
  await expect(todo(page)).toBeVisible();
});
