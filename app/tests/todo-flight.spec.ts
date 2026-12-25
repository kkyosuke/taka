import { expect, test, type Page } from "@playwright/test";
import { capture } from "./workflow";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

test.use({
  viewport: { width: 390, height: 820 },
  hasTouch: true,
  isMobile: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.219" },
});

const route = "**/api/tasks/board";
function gate() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  return { release, waiting };
}

type FlightTrace = {
  phase: string;
  hidden: string | null;
  hitTesting: string;
  frames: ComputedKeyframe[];
  viewport: number[][];
};

async function recordFlights(page: Page) {
  await page.addInitScript(() => {
    const state = window as typeof window & { todoFlightTrace?: FlightTrace[] };
    state.todoFlightTrace = [];
    const last = new WeakMap<HTMLElement, string>();
    const spy = new MutationObserver((records) => {
      for (const record of records) {
        const candidates = record.type === "attributes" ? [record.target] : record.addedNodes;
        for (const node of candidates) {
          if (!(node instanceof HTMLElement) || !node.matches(".todo-flight-stage")) continue;
          const phase = node.dataset.phase ?? "";
          if (!phase || last.get(node) === phase) continue;
          last.set(node, phase);
          const trace = {
            phase,
            hidden: node.getAttribute("aria-hidden"),
            hitTesting: getComputedStyle(node).pointerEvents,
            frames: (node.querySelector(".todo-flight-bird")?.getAnimations()
              .find((animation) => animation.id === "todo-flight-" + phase)?.effect as KeyframeEffect)
              ?.getKeyframes() ?? [],
            viewport: [] as number[][],
          };
          state.todoFlightTrace?.push(trace);
          const sample = () => {
            if (!node.isConnected || node.dataset.phase !== phase) return;
            trace.viewport.push([
              innerWidth, visualViewport?.width ?? innerWidth,
              document.querySelector("nav")!.getBoundingClientRect().top,
            ]);
            requestAnimationFrame(sample);
          };
          sample();
        }
      }
    });
    spy.observe(document, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["data-phase"],
    });
  });
}

const traces = (page: Page) => page.evaluate(() =>
  (window as typeof window & { todoFlightTrace?: FlightTrace[] }).todoFlightTrace ?? [],
);
const phases = async (page: Page) => (await traces(page)).map((flight) => flight.phase);

test("取得待ちだけ中央を旋回し、取得後は実カードを待たずに着地させる", async ({ page }) => {
  await loginByAPI(page.request, "todo-flight-positive@example.test");
  const { token } = await registerAgent(page, "ハヤテ担当");
  const api = agentClient(page, token);
  const { id } = await api("", { title: "すぐ確認できる質問" }, 201);
  await api(`/${id}/claim`, { assignedOnly: false });
  await api(`/${id}/questions`, { version: 1, message: "進めてよいですか？" });
  await recordFlights(page);
  const pending = gate();
  await page.route(route, async (request) => {
    await pending.waiting;
    await request.continue();
  }, { times: 1 });

  try {
    await page.goto("/app?todo-flight=slow#todo");
    const cards = page.locator("#cards");
    const stage = page.locator(".todo-flight-stage");
    await expect(page.locator("#mobile-sky")).toBeVisible();
    await expect(page.locator("#mobile-sky")).toHaveAttribute("aria-hidden", "true");
    await expect(page.getByText("返信待ちを確認中…")).toHaveCount(0);
    await expect(page.locator("#todo-load-status")).toHaveText("返信待ちのタスクを読み込んでいます");
    await expect(cards.getByRole("article")).toHaveCount(0);
    await expect.poll(() => phases(page)).toEqual(["launch", "orbit"]);
    const [takeoff, { hidden, hitTesting, frames: curve, viewport: [restingViewport] }] = await traces(page);
    const orb = page.locator(".home-icon");
    const box = (await orb.boundingBox())!;
    expect(box.width).toBe(76);
    expect(box.height).toBe(box.width);
    const endpoints = await page.evaluate((frames) => frames.map((frame) => {
      const matrix = new DOMMatrixReadOnly(String(frame.transform));
      return [matrix.m41, matrix.m42];
    }), [takeoff.frames[0], takeoff.frames.at(-1)!, curve[0]]);
    expect(endpoints[0][0]).toBeCloseTo(box.x + box.width / 2, 1);
    expect(endpoints[0][1]).toBeCloseTo(box.y + box.height / 2, 1);
    expect(endpoints[1]).toEqual(endpoints[2]);
    await expect(orb.locator(".bird")).toBeHidden();
    expect(hidden).toBe("true");
    expect(hitTesting).toBe("none");
    expect(curve.length).toBeGreaterThan(120);
    expect(curve[0].transform).toBe(curve.at(-1)?.transform);
    const opacity = curve.map((frame) => Number(frame.opacity));
    expect(Math.min(...opacity)).toBeLessThan(.85);
    expect(Math.max(...opacity)).toBeCloseTo(1, 3);
    await expect(stage).toHaveAttribute("data-phase", "orbit");
    await expect.poll(() => stage.locator(".todo-flight-bird").evaluate((element) =>
      Number(element.getAnimations()[0].currentTime))).toBeGreaterThan(1120);
    expect(await phases(page)).toEqual(["launch", "orbit"]);
    await expect(cards).toHaveAttribute("aria-busy", "true");
    await expect(page.locator("#mobile-sky")).toBeVisible();

    pending.release();
    const reply = cards.getByRole("textbox");
    await expect(cards.getByRole("heading", { name: "すぐ確認できる質問" })).toBeVisible();
    await expect.poll(() => phases(page)).toEqual(["launch", "orbit", "land"]);
    await expect(page.locator("#position")).toHaveText("1 / 1");
    const landing = (await traces(page)).find((flight) => flight.phase === "land")!;
    expect(landing.viewport.length).toBeGreaterThan(0);
    for (const point of landing.viewport) expect(point).toEqual(restingViewport);
    await reply.focus();
    await reply.fill("書きかけの返信");
    await expect(reply).toBeFocused();
    await expect(stage).toHaveCount(0);
    const refresh = page.waitForResponse((response) =>
      response.url().endsWith("/api/tasks/board"),
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    // A focused editor suppresses automatic refresh, so use explicit sync.
    await page.evaluate(() =>
      (window as typeof window & { takaBoard: { sync(force: boolean): Promise<unknown> } }).takaBoard.sync(true),
    );
    await refresh;
    await expect(reply).toHaveValue("書きかけの返信");
    await expect(reply).toBeFocused();
    expect(await phases(page)).toEqual(["launch", "orbit", "land"]);

    const nav = page.getByRole("navigation");
    await nav.getByRole("link", { name: "タスク一覧" }).tap();
    await expect(stage).toHaveCount(0);
    await expect(orb.locator(".bird")).toBeVisible();
    await nav.getByRole("link", { name: /Todo/ }).tap();
    await expect(reply).toHaveValue("書きかけの返信");
    await expect(orb.locator(".bird")).toBeHidden();
    await expect(stage).toHaveCount(0);
    expect(await phases(page)).toEqual(["launch", "orbit", "land", "return", "land"]);
    expect(await orb.boundingBox()).toEqual(box);

    // Fast responses are not delayed by the decorative orbit.
    await page.goto("/app?todo-flight=fast#todo");
    await expect(cards.getByRole("heading", { name: "すぐ確認できる質問" })).toBeVisible();
    await expect(cards).not.toHaveAttribute("aria-busy", "true");
    await expect.poll(async () => (await phases(page)).at(-1)).toBe("land");
    expect((await phases(page))[0]).toBe("launch");
  } finally {
    pending.release();
  }
});

test("取得失敗では飛行を消し、再試行で確認した0件だけをねぎらう", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await loginByAPI(page.request, "todo-flight-zero@example.test");
  await registerAgent(page, "ハヤテ担当");
  await recordFlights(page);
  await page.route(route, (request) => request.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/app?todo-flight=error#todo");
  const stage = page.locator(".todo-flight-stage");
  const cards = page.locator("#cards");
  const greeting = page.getByRole("heading", { name: /お疲れさま.*0件/ });
  await expect(cards.getByRole("alert")).toContainText("タスクを取得できませんでした");
  await expect(stage).toHaveCount(0);
  await expect(greeting).toBeHidden();
  await expect(page.locator(".todo-compact-banner")).toBeHidden();

  const retry = gate();
  await page.route(route, async (request) => {
    await retry.waiting;
    await request.continue();
  }, { times: 1 });
  try {
    await cards.getByRole("button", { name: "再読み込み" }).tap();
    await expect.poll(() => phases(page)).toContain("orbit");
    await expect(greeting).toBeHidden();
    await expect(page.getByRole("button", { name: /返信履歴|返信済み/ })).toHaveCount(0);
    retry.release();
    await expect(greeting).toBeVisible();
    await expect(stage).toHaveCount(0);
    await expect(cards.getByRole("article")).toHaveCount(0);
    await expect(page.locator("#todo-empty-status")).toHaveText("いま返信が必要なタスクはありません。");
    expect((await phases(page))?.at(-1)).toBe("greet");
  } finally {
    retry.release();
  }
});


test("モーションの低減時は雲だけを表示し、0件に切り替えても飛行しない", async ({ page }) => {
  // Give this scenario a separate login bucket when run with the picker suite.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.201" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginByAPI(page.request, "todo-flight-reduced@example.test");
  await recordFlights(page);
  const pending = gate();
  await page.route(route, async (request) => {
    await pending.waiting;
    await request.continue();
  }, { times: 1 });
  try {
    await page.goto("/app?todo-flight=reduced#todo");
    await expect(page.locator("#mobile-sky")).toBeVisible();
    await expect(page.locator("#cards")).toHaveAttribute("aria-busy", "true");
    pending.release();
    await expect(page.getByRole("heading", { name: /お疲れさま.*0件/ })).toBeVisible();
    await expect(page.locator(".home-icon .bird")).toBeHidden();
    await page.locator("nav a[href='#tasks']").tap();
    await expect(page.locator(".home-icon .bird")).toBeVisible();
    expect(await phases(page)).toEqual([]);
  } finally {
    pending.release();
  }
});

test("0件のハヤテは吹き出しの下で浮かび、タップとキーボードで翼を振り直せる", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.245" });
  await loginByAPI(page.request, "todo-greeting@example.test");
  await registerAgent(page, "ハヤテ確認");
  await recordFlights(page);
  await page.goto("/app?greeting#tasks");
  const orb = page.locator(".home-icon");
  await expect(orb.locator(".bird")).toBeVisible();
  await expect(page.locator("#cards")).toHaveAttribute("data-todo-state", "ready");
  await expect(page.locator("#list .board-load")).toHaveCount(0);
  await orb.tap();
  const greeting = page.locator(".todo-compact-banner");
  const bird = greeting.getByRole("button", { name: "ハヤテに声をかける" });
  await expect(bird).toBeVisible();
  await expect(orb.locator(".bird")).toBeHidden();
  await expect(greeting.getByRole("heading")).toHaveText("お疲れさま！");
  await expect(greeting).toContainText("返信待ち 0件");
  const link = page.getByRole("link", { name: "タスク一覧へ" });
  for (const [width, height] of [[320, 568], [390, 784]]) {
    await page.setViewportSize({ width, height });
    const box = (await bird.boundingBox())!;
    const bubble = (await greeting.getByRole("heading").boundingBox())!;
    const action = (await link.boundingBox())!;
    expect(bubble.y + bubble.height).toBeLessThan(box.y);
    expect(box.y + box.height).toBeLessThan(action.y);
    expect(action.y + action.height).toBeLessThan((await orb.boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath("greeting-" + width + ".png") });
  }
  const wave = bird.locator(".hayate-wave");
  await expect(wave).toHaveCSS("animation-name", "hayate-wave");
  // The chat dots used to replace these keyframes under the same name.
  const waveFrames = await wave.evaluate(el => {
    const animation = el.getAnimations()[0];
    const frames = (animation.effect as KeyframeEffect).getKeyframes();
    const original = animation.currentTime;
    const duration = Number(animation.effect!.getComputedTiming().duration);
    const samples = [0, .12, .27, .55, .74].map(at => {
      animation.currentTime = duration * at;
      return getComputedStyle(el).opacity;
    });
    animation.currentTime = original;
    return { samples, rotates: frames.some(frame => String(frame.transform).includes("rotate(")) };
  });
  expect(waveFrames).toEqual({ samples: ["1", "1", "1", "1", "1"], rotates: true });
  await expect(bird.locator(".hayate-lift")).toHaveCSS("animation-name", "hayate-lift");
  const before = await link.boundingBox();
  for (const replay of [() => bird.tap(), () => bird.press("Enter")]) {
    await wave.evaluate(el => { el.getAnimations()[0].currentTime = 4000; });
    await replay();
    expect(await wave.evaluate(el => Number(el.getAnimations()[0].currentTime))).toBeLessThan(1500);
    expect(await link.boundingBox()).toEqual(before);
  }
  await link.click();
  await expect(orb.locator(".bird")).toBeVisible();
  const home = (await orb.boundingBox())!;
  const flight = (await traces(page)).find(({ phase }) => phase === "return")!;
  const [x, y] = await page.evaluate(frame => {
    const m = new DOMMatrixReadOnly(String(frame.transform));
    return [m.e, m.f];
  }, flight.frames.at(-1)!);
  expect(x).toBeCloseTo(home.x + home.width / 2, 1);
  expect(y).toBeCloseTo(home.y + home.height / 2, 1);
  await orb.tap();
  await expect(bird).toBeVisible();
  expect((await phases(page)).slice(-2)).toEqual(["return", "greet"]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(bird).toBeEnabled();
  await expect(bird).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  // Observe the short-lived star in the browser while the click is dispatched.
  // The CI runner can return from press() after the marker has already expired.
  await bird.evaluate(el => {
    document.addEventListener("click", event => {
      if (!(event.target instanceof Node) || !el.contains(event.target)) return;
      const banner = el.closest(".todo-compact-banner")!;
      el.setAttribute("data-test-keyboard-reaction", JSON.stringify({
        active: el.hasAttribute("data-todo-reacting"),
        star: getComputedStyle(el, "::after").content,
        animations: banner.getAnimations({ subtree: true }).length,
      }));
    }, { once: true });
  });
  await bird.press("Enter");
  expect(JSON.parse((await bird.getAttribute("data-test-keyboard-reaction"))!)).toEqual({
    active: true,
    star: '""',
    animations: 0,
  });
  await expect(bird).not.toHaveAttribute("data-todo-reacting");
  await link.click();
  await expect(page).toHaveURL(/#tasks$/);
  await expect(greeting).toBeHidden();
});

test("オーブに戻る途中でTodoを開き直しても同じ位置と姿勢から飛ぶ", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.231" });
  await login(page, "todo-interrupt@example.test");
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.closest(".todo-flight-stage")) animation.pause();
      return animation;
    };
  });
  await page.locator('nav a[href="#tasks"]').tap();
  const bird = page.locator(".todo-flight-bird");
  await expect(page.locator(".todo-flight-stage")).toHaveAttribute("data-phase", "return");
  const pose = (ms: number) => bird.evaluate((node, at) => {
    for (const a of node.getAnimations({ subtree: true })) a.currentTime = at;
    const box = node.getBoundingClientRect();
    const face = Array.from(node.querySelectorAll<HTMLElement>("[data-facing]"))
      .find(el => getComputedStyle(el).opacity === "1");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, size: box.height, face: face?.dataset.facing };
  }, ms);
  const mid = await pose(180);
  expect(mid.face).toBe("right");
  await capture(page, "orb-return-180ms", "allow");
  await page.locator("nav .home-icon").tap();
  await expect(page.locator(".todo-flight-stage")).toHaveAttribute("data-phase", "greet");
  const start = await pose(0);
  expect(start.face).toBe(mid.face);
  for (const key of ["x", "y", "size"] as const) expect(start[key]).toBeCloseTo(mid[key], 1);
  await bird.evaluate(el => el.getAnimations()[0].finish());
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
});

test("初回の横絵が失敗しても正面を保ち、通信復帰時に旋回中の横絵を取り直す", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.232" });
  await loginByAPI(page.request, "todo-profile-retry@example.test");
  const pending = gate();
  // Keep interception active while the board request is parked. Removing
  // the last handler can resume every paused Chromium request, including it.
  let offline = true;
  await page.route("**/brand/hayate-profile.svg", request => offline ? request.abort() : request.continue());
  await page.route(route, async request => {
    await pending.waiting;
    await request.continue();
  }, { times: 1 });
  try {
    await page.goto("/app?profile-retry#todo");
    const stage = page.locator(".todo-flight-stage");
    await expect(stage).toHaveAttribute("data-phase", "orbit");
    const images = stage.locator('[data-facing="right"], [data-facing="left"]');
    const sources = () => images.evaluateAll(nodes => nodes.map(node =>
      (node as HTMLImageElement).naturalWidth ? node.getAttribute("src") : null));
    await expect.poll(sources).toEqual(["/brand/mascot.svg", "/brand/mascot.svg"]);
    offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(sources).toEqual(["/brand/hayate-profile.svg", "/brand/hayate-profile.svg"]);
    await expect(stage).toHaveAttribute("data-phase", "orbit");
  } finally {
    pending.release();
  }
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
});
