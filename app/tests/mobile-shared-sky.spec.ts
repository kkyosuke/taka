import { devices, expect, test, type Locator } from "@playwright/test";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

const cloudX = (clouds: Locator) => clouds.evaluate((el) => {
  const matrix = getComputedStyle(el).transform;
  return matrix === "none" ? 0 : Math.round(new DOMMatrixReadOnly(matrix).m41);
});

const sunX = (sky: Locator) => sky.evaluate(async (el) => {
  const sunAnimations = el.getAnimations({ subtree: true }).filter((animation) => {
    const effect = animation.effect;
    if (!(effect instanceof KeyframeEffect)) return false;
    if (effect.target !== el || effect.pseudoElement !== "::before") return false;
    return Number.isFinite(effect.getComputedTiming().activeDuration);
  });
  await Promise.all(sunAnimations.map((animation) => animation.finished));
  const style = getComputedStyle(el, "::before");
  return parseFloat(style.left) + parseFloat(style.translate) + parseFloat(style.width) / 2;
});

for (const width of [320, 390]) {
  test.describe(`スマホ ${width}px`, () => {
    test.use({
      viewport: { width, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent: devices["Pixel 7"].userAgent,
      extraHTTPHeaders: { "x-forwarded-for": width === 320 ? "192.0.2.235" : "192.0.2.236" },
    });

    test("5入口で同じ空だけが移動し、追加・履歴・フォーカスは従来どおり", async ({ page }, info) => {
      await login(page, `shared-sky-${width}@example.test`);
      const agent = await registerAgent(page, "空の表示確認");
      const origin = new URL(page.url()).origin;
      const quiet = await page.request.patch("/api/tasks/notifications", {
        headers: { origin }, data: { topic: "question", enabled: false },
      });
      expect(quiet.ok()).toBe(true);
      const api = agentClient(page, agent.token);
      const item = await api("", { title: "返信下書きは保存" }, 201);
      await api("/" + item.id + "/claim", { assignedOnly: false });
      await api("/" + item.id + "/questions", { version: 1, message: "確認してください。" });

      await page.clock.setFixedTime(new Date(2026, 0, 15, width === 390 ? 7 : 20));
      await page.goto("/app?shared-sky=initial#tasks");
      const sky = page.locator("#mobile-sky");
      const clouds = sky.locator(".mobile-sky__clouds");
      const nav = page.getByRole("navigation", { name: "メイン" });
      const todo = nav.getByRole("link", { name: /^Todo/ });
      const schedule = nav.getByRole("link", { name: "定期タスク" });
      const notices = nav.getByRole("link", { name: "お知らせ" });
      const tasks = nav.getByRole("link", { name: "タスク一覧" });
      const add = nav.getByRole("link", { name: "タスクを追加" });
      const create = page.locator("#page-create");
      const fixed = async () => Promise.all([
        page.getByRole("banner").boundingBox(), nav.boundingBox(), todo.locator(".home-icon").boundingBox(),
      ]);

      await expect(sky).toBeVisible();
      await expect(sky).toHaveAttribute("aria-hidden", "true");
      await expect(sky).toHaveAttribute("data-sky-slot", "tasks");
      await expect.poll(() => cloudX(clouds)).toBe(0);
      await expect(sky).toHaveCSS("pointer-events", "none");
      await expect(clouds).toHaveCSS("transition-duration", "0.56s");
      expect(await sky.evaluate((el) => {
        const sun = getComputedStyle(el, "::before");
        const cloud = getComputedStyle(el.querySelector(".mobile-sky__clouds")!);
        return sun.transitionDuration === cloud.transitionDuration &&
          sun.transitionTimingFunction === cloud.transitionTimingFunction;
      })).toBe(true);
      await expect(add).toBeEnabled();
      await expect(tasks).toHaveAttribute("aria-current", "page");
      const before = await fixed();
      await expect(sky).toHaveAttribute("data-light", width === 390 ? "morning" : "night");
      const tasksSun = await sunX(sky);
      if (width === 390) await page.screenshot({ path: info.outputPath("mobile-shared-sky.png") });

      const homeX = Math.round(width * -.28);
      const scheduleX = Math.round(width * -.42);
      const noticeX = Math.round(width * -.56);
      const addX = Math.round(width * -.14);
      await todo.tap();
      await expect(sky).toHaveAttribute("data-sky-slot", "todo");
      await expect.poll(() => clouds.evaluate((el) => el.getAnimations().map((animation) => animation.playState))).toContain("running");
      await expect.poll(() => cloudX(clouds)).toBe(homeX);
      const todoSun = await sunX(sky);
      const reply = page.locator("#cards textarea");
      await reply.fill("あとで確認します。");
      await expect(reply).toBeFocused();
      await reply.blur();
      await schedule.tap();
      await expect(sky).toHaveAttribute("data-sky-slot", "schedules");
      await expect.poll(() => cloudX(clouds)).toBe(scheduleX);
      const scheduleSun = await sunX(sky);
      await notices.tap();
      await expect(sky).toHaveAttribute("data-sky-slot", "notices");
      await expect.poll(() => cloudX(clouds)).toBe(noticeX);
      const noticesSun = await sunX(sky);
      await expect(page.getByRole("heading", { name: "お知らせ" })).toBeFocused();
      await expect(page.getByText("新しいお知らせはありません")).toBeVisible();
      expect(await fixed()).toEqual(before);

      const from = page.url();
      const scroll = await page.evaluate(() => scrollY);
      await add.tap();
      await expect(create).toBeVisible();
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      await expect(add).toHaveAttribute("aria-current", "page");
      await expect(sky).toHaveAttribute("data-sky-slot", "add");
      await expect.poll(() => cloudX(clouds)).toBe(addX);
      const addSun = await sunX(sky);
      const positions = [tasksSun, addSun, todoSun, scheduleSun, noticesSun];
      const step = tasksSun - addSun;
      expect(step).toBeGreaterThan(0);
      for (let i = 2; i < positions.length; i++) {
        expect(positions[i], JSON.stringify(positions)).toBeCloseTo(tasksSun - i * step, 1);
      }
      await expect(page).toHaveURL(/#create$/);
      await create.getByRole("button", { name: "キャンセル", exact: true }).click();
      await expect(create).toBeHidden();
      await expect(sky).toHaveAttribute("data-sky-slot", "notices");
      await expect.poll(() => cloudX(clouds)).toBe(noticeX);
      expect(await sunX(sky)).toBeCloseTo(noticesSun);
      expect(page.url()).toBe(from);
      expect(await page.evaluate(() => scrollY)).toBe(scroll);

      await page.goBack();
      await expect(schedule).toHaveAttribute("aria-current", "page");
      await expect.poll(() => cloudX(clouds)).toBe(scheduleX);
      await page.goBack();
      await expect(todo).toHaveAttribute("aria-current", "page");
      await expect.poll(() => cloudX(clouds)).toBe(homeX);
      await expect(reply).toHaveValue("あとで確認します。");
      await expect.poll(() => clouds.evaluate((el) => el.getAnimations().length)).toBe(0);
      expect(await fixed()).toEqual(before);
      await expect(page.locator("main > section:visible")).toHaveCount(1);
    });
  });
}

test("動きを減らす設定、直リンクの読み込みエラー、PCでは空のアニメーションがない", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.237" });
  await loginByAPI(page.request, "sky-no-motion@example.test");
  await page.route("**/api/tasks/board", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/app?shared-sky=error#schedules");
  const sky = page.locator("#mobile-sky");
  const clouds = sky.locator(".mobile-sky__clouds");
  await expect(sky).toHaveAttribute("data-sky-slot", "schedules");
  await expect(page.locator("#plans").getByRole("alert")).toBeVisible();
  await expect(clouds).toHaveCSS("transition-duration", "0s");
  expect(await sky.evaluate((el) => getComputedStyle(el, "::before").transitionDuration)).toBe("0s");
  expect(await cloudX(clouds)).toBe(Math.round((await clouds.boundingBox())!.width * -.21));
  await page.getByRole("navigation").getByRole("link", { name: "タスク一覧" }).click();
  await expect(sky).toHaveAttribute("data-sky-slot", "tasks");
  expect(await cloudX(clouds)).toBe(0);
  expect(await clouds.evaluate((el) => el.getAnimations().length)).toBe(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(sky).toBeHidden();
  await expect(page.getByRole("heading", { name: "タスク一覧" })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "タスクを検索" })).toBeVisible();
});

test.describe("スマホ 390px 空の常時アニメーションとの両立", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent: devices["Pixel 7"].userAgent,
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.238" },
  });

  test("オーロラ・雲海・通過イベント・雨天のアニメーション中でも太陽と月の移動完了だけを測定できる", async ({ page }) => {
    await loginByAPI(page.request, "sky-infinite-anim@example.test");

    await page.clock.setFixedTime(new Date(2026, 0, 15, 20));
    await page.goto("/app?shared-sky=infinite#tasks");
    const sky = page.locator("#mobile-sky");
    const clouds = sky.locator(".mobile-sky__clouds");
    const nav = page.getByRole("navigation", { name: "メイン" });
    const todo = nav.getByRole("link", { name: /^Todo/ });
    const notices = nav.getByRole("link", { name: "お知らせ" });
    const tasks = nav.getByRole("link", { name: "タスク一覧" });

    await expect(sky).toHaveAttribute("data-light", "night");
    await expect(clouds).toHaveCSS("transition-duration", "0.56s");

    // 1. Night: Aurora (infinite) + Night airplane (16.5s flight + infinite beacon).
    await page.evaluate(() => {
      const api = (window as unknown as {
        takaMobileSky: {
          refreshPhenomena: (roll?: number) => unknown;
          spawnVisitor: (kind?: string, direction?: number) => HTMLElement | null;
        };
      }).takaMobileSky;
      api.refreshPhenomena(0);
      api.spawnVisitor("plane", 1);
    });
    await expect(sky).toHaveAttribute("data-rare-sky", "aurora");
    await expect(sky.locator(".sky-visitor--plane")).toBeVisible();

    const nightInfiniteCount = await sky.evaluate((el) =>
      el.getAnimations({ subtree: true }).filter(
        (animation) => !Number.isFinite(animation.effect?.getComputedTiming().activeDuration),
      ).length,
    );
    expect(nightInfiniteCount).toBeGreaterThanOrEqual(3);

    const initialStarted = Date.now();
    const tasksMoon = await sunX(sky);
    expect(Date.now() - initialStarted).toBeLessThan(8000);
    const expectedStep = Math.min(Math.max(390 * 0.04, 390 * 0.25 - 64), 390 * 0.07);

    // Tap Todo and immediately await sunX without waiting for cloudX first so ::before transition must be awaited.
    const started = Date.now();
    await todo.tap();
    await expect(sky).toHaveAttribute("data-sky-slot", "todo");
    const todoMoon = await sunX(sky);
    expect(Date.now() - started).toBeLessThan(8000);
    expect(tasksMoon - todoMoon).toBeCloseTo(2 * expectedStep, 1);

    // 2. Morning: Sea of clouds (infinite) + Birds (13.5s flight + infinite wing flap).
    await page.clock.setFixedTime(new Date(2026, 0, 15, 7));
    await page.evaluate(() => {
      const api = (window as unknown as {
        takaMobileSky: {
          clearVisitors: () => void;
          updateLight: () => void;
          refreshPhenomena: (roll?: number) => unknown;
          spawnVisitor: (kind?: string, direction?: number) => HTMLElement | null;
        };
      }).takaMobileSky;
      api.clearVisitors();
      api.updateLight();
      api.refreshPhenomena(0);
      api.spawnVisitor("birds", -1);
    });
    await expect(sky).toHaveAttribute("data-light", "morning");
    await expect(sky).toHaveAttribute("data-rare-sky", "sea-of-clouds");
    await expect(sky.locator(".sky-visitor--birds")).toBeVisible();

    const morningInfiniteCount = await sky.evaluate((el) =>
      el.getAnimations({ subtree: true }).filter(
        (animation) => !Number.isFinite(animation.effect?.getComputedTiming().activeDuration),
      ).length,
    );
    expect(morningInfiniteCount).toBeGreaterThanOrEqual(4);

    await notices.tap();
    await expect(sky).toHaveAttribute("data-sky-slot", "notices");
    const noticesSun = await sunX(sky);
    expect(todoMoon - noticesSun).toBeCloseTo(2 * expectedStep, 1);

    // 3. Rain weather: .precipitation infinite rainfall animation.
    await page.evaluate(() => {
      const el = document.querySelector("#mobile-sky") as HTMLElement;
      el.dataset.weather = "rain";
      (window as unknown as {
        takaMobileSky: { refreshPhenomena: (roll?: number) => unknown };
      }).takaMobileSky.refreshPhenomena(0);
    });
    await expect(sky).not.toHaveAttribute("data-rare-sky");
    const rainInfiniteCount = await sky.evaluate((el) =>
      el.getAnimations({ subtree: true }).filter(
        (animation) => !Number.isFinite(animation.effect?.getComputedTiming().activeDuration),
      ).length,
    );
    expect(rainInfiniteCount).toBeGreaterThanOrEqual(1);

    await tasks.tap();
    await expect(sky).toHaveAttribute("data-sky-slot", "tasks");
    const backToTasksSun = await sunX(sky);
    expect(backToTasksSun).toBeCloseTo(tasksMoon, 1);
  });
});

