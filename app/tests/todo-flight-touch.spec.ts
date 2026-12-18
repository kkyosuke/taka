import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({
  viewport: { width: 390, height: 830 },
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.237" },
});

test("運ばれている実カードを指で押すと位置を保ち、通常どおりスキップできる", async ({ page }) => {
  await login(page, "todo-flight-touch@example.test");
  const { token } = await registerAgent(page, "タップ確認");
  const api = agentClient(page, token);
  const { id } = await api("", { title: "指で押せる確認" }, 201);
  await api(`/${id}/claim`, {});
  await api(`/${id}/questions`, { version: 1, message: "画面を確認してください。" });

  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/tasks/board", async (request) => {
    await gate;
    await request.continue();
  }, { times: 1 });
  try {
    await page.goto("/?todo-flight-touch#todo");
    const stage = page.locator(".todo-flight-stage");
    await expect(stage).toHaveAttribute("data-phase", "orbit");
    // Park the sampled phase until CDP dispatches a real touch. The window
    // listener resumes it just before the app's document pointerdown handler.
    const gesture = page.evaluate(async () => {
      const stage = document.querySelector<HTMLElement>(".todo-flight-stage")!;
      return new Promise<{ x: number; y: number; start: number; end: number; backtracking: boolean }>((resolve) => {
        const observer = new MutationObserver(() => {
          if (stage.dataset.phase !== "land") return;
          observer.disconnect();
          const card = document.querySelector<HTMLElement>(".deck article.card")!;
          const button = card.querySelector<HTMLButtonElement>("button.skip")!;
          const bird = stage.querySelector("img")!.getAnimations()[0];
          const slide = card.getAnimations()[0];
          const frames = (slide.effect as KeyframeEffect).getKeyframes();
          const positions = frames.map((frame) => new DOMMatrixReadOnly(String(frame.transform)).e);
          bird.pause();
          slide.pause();
          bird.currentTime = slide.currentTime = 170;
          window.addEventListener("pointerdown", () => { slide.play(); bird.play(); },
            { capture: true, once: true });
          const point = button.getBoundingClientRect();
          resolve({
            x: point.left + point.width / 2, y: point.top + point.height / 2,
            start: positions[0], end: positions.at(-1) ?? -1,
            backtracking: positions.slice(1).some((x, index) => x > positions[index]),
          });
        });
        observer.observe(stage, { attributes: true, attributeFilter: ["data-phase"] });
      });
    });
    release();
    const point = await gesture;
    expect(point.start).toBe(16);
    expect(point.end).toBe(0);
    expect(point.backtracking).toBe(false);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart", touchPoints: [{ x: point.x, y: point.y }],
    });
    const button = page.getByRole("button", { name: "スキップ" });
    const during = await button.boundingBox();
    expect(during).not.toBeNull();
    await page.waitForTimeout(135);
    expect(await button.boundingBox()).toEqual(during);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.getByText("最後の1件をスキップしました")).toBeVisible();
    await expect(stage).toHaveCount(0);
  } finally {
    release();
  }
});
