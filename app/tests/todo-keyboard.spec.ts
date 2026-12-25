import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.175" },
});

test("Todoの返信中だけソフトキーボードに合わせて下部ナビを隠す", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const viewport = window.visualViewport!;
    let drop = 0;
    let scale = 1;
    Object.defineProperties(viewport, {
      height: { get: () => window.innerHeight - drop },
      scale: { get: () => scale },
    });
    window.addEventListener("taka-test-viewport", ((event: CustomEvent) => {
      ({ drop, scale } = event.detail);
      viewport.dispatchEvent(new Event("resize"));
    }) as EventListener);
  });
  const visual = (drop: number, scale = 1) => page.evaluate(
    (detail) => window.dispatchEvent(new CustomEvent("taka-test-viewport", { detail })),
    { drop, scale },
  );

  await login(page, "todo-keyboard@example.test");
  const preference = await page.request.patch("/api/tasks/notifications", {
    headers: { origin: new URL(page.url()).origin },
    data: { topic: "question", enabled: false },
  });
  expect(preference.ok()).toBe(true);
  const { token } = await registerAgent(page, "キーボード確認");
  const api = agentClient(page, token);
  const task = await api("", { title: "下部ナビの位置を確認" }, 201);
  await api("/" + task.id + "/claim", { assignedOnly: false });
  await api("/" + task.id + "/questions", { version: 1, message: "入力できますか？" });

  await page.goto("/app#todo");
  await page.reload();
  const nav = page.locator('nav[aria-label="メイン"]');
  const reply = page.getByRole("textbox");
  await expect(reply).toBeVisible();
  await visual(300);
  await expect(nav).toBeVisible();
  await visual(0);
  const orbMotion = () => nav.locator(".home-icon").evaluate(orb =>
    ["::before", "::after"].map(layer => getComputedStyle(orb, layer).animationPlayState));
  expect(await orbMotion()).toEqual(["running", "running"]);
  await reply.fill("入力途中の下書き");
  expect(await orbMotion()).toEqual(["paused", "paused"]);
  await expect(reply).toBeFocused();
  await expect(nav).toBeVisible();

  await visual(65); // Browser chrome can move while the editor is focused.
  await expect(nav).toBeVisible();
  await visual(300, 1.25); // Pinch zoom alone is not a keyboard.
  await expect(nav).toBeVisible();
  await visual(300);
  await expect(nav).toBeHidden();
  await expect(reply).toBeFocused();
  await expect(reply).toHaveValue("入力途中の下書き");

  // Rotate while the keyboard still reduces the visual viewport.
  await page.setViewportSize({ width: 740, height: 390 });
  await visual(180);
  await expect(nav).toBeHidden();
  await visual(0);
  await expect(nav).toBeVisible();
  await expect(reply).toHaveValue("入力途中の下書き");
  await page.setViewportSize({ width: 390, height: 844 });

  // Some WebViews resize the layout and visual viewports together.
  await reply.focus();
  await page.setViewportSize({ width: 390, height: 530 });
  await expect(nav).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav).toBeVisible();
  await expect(reply).toBeFocused();

  await page.setViewportSize({ width: 1100, height: 820 });
  await visual(300);
  await expect(nav).toBeVisible();
});

test("長い質問でも返信欄と送信ボタンが見える最小限だけ移動する", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "todo-keyboard-spacing@example.test");
  const preference = await page.request.patch("/api/tasks/notifications", {
    headers: { origin: new URL(page.url()).origin },
    data: { topic: "question", enabled: false },
  });
  expect(preference.ok()).toBe(true);
  const { token } = await registerAgent(page, "返信位置確認");
  const api = agentClient(page, token);
  const task = await api("", { title: "長い質問への返信" }, 201);
  await api("/" + task.id + "/claim", { assignedOnly: false });
  await api("/" + task.id + "/questions", {
    version: 1,
    message: "位置を確認してください。長い質問の本文もスクロールできます。\n\n".repeat(16),
  });
  await page.goto("/app#todo");
  await page.reload();
  const nav = page.locator('nav[aria-label="メイン"]');
  const reply = page.getByRole("textbox");
  const send = page.locator('#cards .deck form button[type="submit"]');
  const main = page.locator("main");
  const expectNavClearance = async () => {
    const orb = nav.locator(".home-icon");
    await expect(orb).toBeVisible();
    // Leave 5px above the raised orb, including the bottom safe area in the measurement.
    const clearance = await orb.evaluate(el => innerHeight - el.getBoundingClientRect().top + 5);
    await expect(main).toHaveCSS("padding-bottom", `${clearance}px`);
  };
  await expect(reply).toBeVisible();
  await expectNavClearance();
  // The long question is now collapsed by default; exercise the long layout.
  const questionToggle = page.locator("#cards .deck .todo-question-toggle");
  await expect(questionToggle).toHaveAttribute("aria-expanded", "false");
  await questionToggle.click();
  await expect(questionToggle).toHaveAttribute("aria-expanded", "true");
  await page.evaluate(() => window.scrollTo(0, 60));
  await reply.evaluate((field: HTMLTextAreaElement) => field.focus({ preventScroll: true }));
  await page.keyboard.insertText("下書きを残す");
  await page.setViewportSize({ width: 390, height: 510 });
  await expect(nav).toBeHidden();
  await expect(main).toHaveCSS("padding-bottom", "8px");
  await expect(reply).toHaveCSS("scroll-margin-bottom", "8px");

  const geometry = () => send.evaluate((button) => ({
    gap: (visualViewport?.height ?? innerHeight) + (visualViewport?.offsetTop ?? 0)
      - button.getBoundingClientRect().bottom,
    top: button.closest("form")!.querySelector("textarea")!.getBoundingClientRect().top,
    scroll: scrollY,
  }));
  await expect.poll(async () => Math.round((await geometry()).gap)).toBe(8);
  expect((await geometry()).top).toBeGreaterThan(0);
  const settled = (await geometry()).scroll;
  expect(settled).toBeGreaterThanOrEqual(82);

  // Simulate the browser's extra motion after initially placing the caret.
  // A new viewport resize corrects only the extra movement.
  await page.evaluate(() => window.scrollBy(0, 80));
  expect((await geometry()).scroll).toBeGreaterThan(settled + 4);
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await expect.poll(async () => Math.round((await geometry()).gap)).toBe(8);
  await expect(reply).toBeFocused();
  await expect(reply).toHaveValue("下書きを残す");

  // Normal manual scrolling while the keyboard is open is left alone.
  await page.evaluate(() => window.scrollBy(0, -82));
  await expect.poll(async () => (await geometry()).scroll).toBeLessThan(settled - 50);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav).toBeVisible();
  await expectNavClearance();
  await expect(reply).toHaveValue("下書きを残す");
});
