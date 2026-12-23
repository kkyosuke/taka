import { expect, test, type Page, type Route } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { capture, setup } from "./workflow";
import { loginByAPI, submitEmailCode } from "./task-client";

test.use({ isMobile: true, hasTouch: true });

const startup = (page: Page) => page.locator(".pwa-startup");
const todo = (page: Page) => page.locator("#page-todo");
async function holdBoard(page: Page) {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  const handler = async (route: Route) => {
    if (held) return route.fallback();
    held = true;
    await waiting;
    await route.continue();
    await page.unroute("**/api/tasks/board", handler);
  };
  await page.route("**/api/tasks/board", handler);
  return release;
}

async function observeLanding(page: Page, pause = false) {
  await page.addInitScript(hold => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      queueMicrotask(() => {
        if (hold && ["todo-flight-resume", "todo-flight-later"].includes(animation.id)) animation.pause();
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
  await page.goto("/app?launch=home");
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

// Check the actual handoff, including the last frame before the resting pose
// takes over. A destination name alone cannot catch a trip via the empty orb.
async function expectLanding(page: Page, selector: string, screenshot: string) {
  const target = page.locator(selector);
  await expect(page.locator("html")).toHaveAttribute("data-test-startup-landed");
  await expect(target).toHaveCSS("opacity", "0");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  const motion = await startup(page).locator("svg").evaluate((bird, selector) => {
    const flight = bird.getAnimations().find(a => a.id === "pwa-hayate-land")!;
    const measure = (el: Element) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const art = (bird as SVGSVGElement).viewBox.baseVal;
      const ratio = art.width / art.height;
      return { x: x + width / 2, y: y + height / 2, size: Math.min(width / ratio, height) };
    };
    const at = (fraction: number) => {
      flight.currentTime = Number(flight.effect!.getTiming().duration) * fraction;
      return measure(bird);
    };
    const start = at(0);
    const end = at(.9999);
    const opacity = getComputedStyle(bird).opacity;
    return { start, end, opacity, mid: at(.5), target: measure(document.querySelector(selector)!) };
  }, selector);
  for (const key of ["x", "y", "size"] as const) {
    expect(motion.end[key]).toBeCloseTo(motion.target[key], 0);
    expect(motion.mid[key]).toBeGreaterThanOrEqual(Math.min(motion.start[key], motion.target[key]) - 1);
    expect(motion.mid[key]).toBeLessThanOrEqual(Math.max(motion.start[key], motion.target[key]) + 1);
  }
  expect(motion.opacity).toBe("1");
  await capture(page, screenshot + "-moving", "allow");
  await startup(page).locator("svg").evaluate(el => el.getAnimations().forEach(a => a.finish()));
  await expect(startup(page)).toHaveCount(0);
  await expect(target).toHaveCSS("opacity", "1");
  await expect(page.locator(".pwa-startup-target,.todo-flight-stage")).toHaveCount(0);
  await capture(page, screenshot, "allow");
}

test("中央の相棒の下に起動中を表示し、空のオーブを経由せず挨拶へつなぐ", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.219" });
  await page.setViewportSize({width: 390, height: 844});
  await loginByAPI(page.request, "pwa-startup-motion@example.test");
  await observeLanding(page, true);
  const release = await holdBoard(page);
  try {
    await page.goto("/app?launch=home", {waitUntil:"domcontentloaded"});
    const label = startup(page).getByText("起動中…");
    await expect(label).toBeVisible();
    const centre = (await startup(page).locator("svg").boundingBox())!;
    const surface = (await startup(page).boundingBox())!;
    expect(centre.x + centre.width / 2).toBeCloseTo(surface.x + surface.width / 2, 0);
    expect(centre.y + centre.height / 2).toBeCloseTo(surface.y + surface.height / 2, 0);
    expect((await label.boundingBox())!.y).toBeGreaterThan(centre.y + centre.height);
    await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
    await capture(page, "startup", "allow");
  } finally { release(); }
  await expectLanding(page, "#todo-greeting-replay svg", "startup-greeting");
  await expect(todo(page)).toHaveAttribute("data-todo-compact", "");
  await page.goto("/app?launch=invalid#tasks");
  await expect(page.locator("#page-tasks")).toBeVisible();
  await expect(startup(page)).toHaveCount(0);
});

test("選んだアカネがカードの上、全件保留時は預かりメモに直接着地する", async ({ page }) => {
  const { ask } = await setup(page, "pwa-card");
  const id = await ask("公開日の確認");
  await seedDisplay(page, { companion: "akane" });
  await observeLanding(page, true);
  await page.goto("/app?launch=home#todo");
  await expect(startup(page).locator("svg")).toHaveAttribute("data-companion-id", "akane");
  await expectLanding(page, ".todo-perched-bird", "startup-card");
  await page.locator("#cards .later-trigger").click();
  await page.getByRole("button", { name: "30分後" }).click();
  await expect(page.locator("#todo-later[data-featured]")).toBeVisible();
  await page.goto("/app?launch=home");
  await expectLanding(page, ".later-note-companion img", "startup-later");
  await page.getByRole("button", { name: "今すぐ戻す" }).click();
  await expect(page.locator(".todo-perched-bird")).toBeVisible();
  await page.goto("/app?launch=home#tasks/" + id);
  await expect(page.locator("#w02")).toBeVisible();
  await expect(startup(page)).toBeHidden();
  await expect(page.locator("html")).not.toHaveAttribute("data-test-startup-landed");
});

test("Todo以外のタブではオーブ内の相棒に着地し、起動先を維持する", async ({ page }) => {
  await setup(page, "pwa-orb");
  await observeLanding(page, true);
  for (const tab of ["tasks", "schedules", "create", "notices"]) {
    await page.goto("/app?launch=home#" + tab);
    await expectLanding(page, "nav .home-icon .bird", "startup-orb-" + tab);
    await expect(page).toHaveURL("/app#" + tab);
  }
});

test.describe("PC", () => {
  test.use({ isMobile: false, hasTouch: false });
  test("Todoの見出しの相棒に合わせる", async ({ page }) => {
    await setup(page, "pwa-desktop");
    await observeLanding(page, true);
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto("/app?launch=home");
    await expectLanding(page, "#page-todo .hero img", "startup-desktop");
    // Unlike the phone, the desktop already has a perch while loading.
    const release = await holdBoard(page);
    // Let the CSS fallback clock start before the launch script arrives.
    await page.route("**/live/pwa-startup.js", async route => {
      await page.waitForFunction(() =>
        Number(document.querySelector(".pwa-startup")?.getAnimations()[0]?.currentTime) >= 550);
      await route.continue();
    }, { times: 1 });
    try {
      await page.goto("/app?launch=home", { waitUntil: "domcontentloaded" });
      await expectLanding(page, "#page-todo .hero img", "startup-desktop-loading");
    } finally { release(); }
    await expect(todo(page)).not.toHaveAttribute("data-todo-loading");
  });
});

test("起動時の大きさで旋回を始め、途中で全件保留と分かればメモの上に移る", async ({ page }) => {
  const { ask } = await setup(page, "pwa-late-note");
  await ask("日程の確認");
  await page.goto("/app");
  await page.locator("#cards .later-trigger").click();
  await page.getByRole("button", { name: "30分後" }).click();
  await expect(page.locator("#todo-later[data-featured]")).toBeVisible();
  await observeLanding(page, true);
  const release = await holdBoard(page);
  const flight = page.locator(".todo-flight-stage");
  try {
    await page.goto("/app?launch=home", { waitUntil: "domcontentloaded" });
    const start = await startup(page).locator("svg").boundingBox();
    await expect(flight).toHaveAttribute("data-phase", "resume");
    const bounds = await flight.locator(".todo-flight-bird").boundingBox();
    for (const key of ["x", "y", "width", "height"] as const)
      expect(bounds![key]).toBeCloseTo(start![key], 0);
  } finally { release(); }
  await expect(flight).toHaveAttribute("data-phase", "later");
  await expect(page.locator(".later-note-companion img")).toBeHidden();
  await flight.locator(".todo-flight-bird").evaluate(el => el.getAnimations()[0].finish());
  await expect(flight).toHaveCount(0);
  await expect(page.locator(".later-note-companion img")).toBeVisible();
});

test("起動表示の期限を過ぎてもオーブには向かわず、中央から旋回して挨拶へ移る", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.215" });
  await loginByAPI(page.request, "pwa-late-greeting@example.test");
  await observeLanding(page);
  const release = await holdBoard(page);
  try {
    await page.goto("/app?launch=home", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".todo-flight-stage")).toHaveAttribute("data-phase", "orbit");
    await expect(page.locator("html")).not.toHaveAttribute("data-test-startup-landed");
    await expect(startup(page)).toHaveCount(0);
  } finally { release(); }
  await expect(page.locator("#todo-greeting-replay svg")).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
});

test("起動画面を閉じても取得中なら中央の旋回を引き継ぐ", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.218" });
  await loginByAPI(page.request, "pwa-pending-flight@example.test");
  await observeLanding(page);
  const release = await holdBoard(page);
  try {
    await page.goto("/app?launch=home", { waitUntil: "domcontentloaded" });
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
  await loginByAPI(page.request, "pwa-retry-flight@example.test");
  await observeLanding(page);
  await page.route("**/api/tasks/board", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/app?launch=home");
  const retry = page.locator("#cards [data-board-retry]");
  await expect(retry).toBeVisible();
  await expect(startup(page)).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-test-startup-landed");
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
  await loginByAPI(page.request, "pwa-startup-reduced@example.test");
  await observeLanding(page);
  await page.goto("/app?launch=home");
  await expect(todo(page)).toBeVisible();
  await expect(startup(page)).toBeHidden();
  await expect(page.locator("html")).not.toHaveAttribute("data-test-startup-landed");
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await page.goto("/app?ordinary-visit=1#todo");
  await expect(startup(page)).toHaveCount(0);
  await expect(todo(page)).toBeVisible();
});
