import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ hasTouch: true, isMobile: true });
for (const { width, height, motion, octet } of [
  { width: 320, height: 590, motion: "reduce", octet: 246 },
  { width: 390, height: 790, motion: "no-preference", octet: 247 },
  { width: 412, height: 840, motion: "no-preference", octet: 248 },
] as const) {
  test(`${width}px: ハヤテの全身がカード上辺に留まり、スクロールについていく (${motion})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: motion });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `192.0.2.${octet}` });
    await login(page, `todo-perch-${width}@example.test`);
    const { token } = await registerAgent(page, "全身のハヤテ");
    const api = agentClient(page, token);
    const { id } = await api("", { title: "カードの上でひと休み" }, 201);
    await api(`/${id}/claim`, {});
    await api(`/${id}/questions`, { version: 1, message: "表示が自然に見えますか。".repeat(50) });
    const stage = page.locator(".todo-flight-stage");
    const cards = page.locator("#cards");
    const perched = cards.locator(".deck:not(.outgoing) .todo-perched-bird");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/tasks/board", async (request) => {
      await gate;
      await request.continue();
    }, { times: 1 });
    try {
      await page.goto("/app?todo-perch=1#todo");
      let landed: Promise<{ x: number; y: number; scale: number; opacity: number }> | undefined;
      if (motion === "no-preference") {
        await expect(stage).toHaveAttribute("data-phase", "orbit");
        landed = page.evaluate(async () => {
          const stage = document.querySelector<HTMLElement>(".todo-flight-stage")!;
          return new Promise<{ x: number; y: number; scale: number; opacity: number }>((resolve) => {
            const observe = new MutationObserver(() => {
              if (stage.dataset.phase !== "land") return;
              observe.disconnect();
              const effect = stage.querySelector(".todo-flight-bird")!.getAnimations()
                .find((animation) => animation.id === "todo-flight-land")!.effect as KeyframeEffect;
              const finish = effect.getKeyframes().at(-1)!;
              const m = new DOMMatrixReadOnly(String(finish.transform));
              resolve({ x: m.e, y: m.f, scale: m.a, opacity: Number(finish.opacity) });
            });
            observe.observe(stage, { attributes: true, attributeFilter: ["data-phase"] });
          });
        });
      }
      release();
      await expect(cards.getByRole("heading", { name: "カードの上でひと休み" })).toBeVisible();
      await expect(stage).toHaveCount(0);
      await expect(perched).toBeVisible();
      await expect(perched).toHaveAttribute("alt", "");
      await expect(perched).toHaveCSS("pointer-events", "none");
      await expect(cards.locator(".deck .hawk")).toHaveCSS("visibility", "hidden");

      const placement = () => perched.evaluate((bird) => {
        const perch = bird.getBoundingClientRect();
        const card = bird.closest("article")!.getBoundingClientRect();
        return {
          x: perch.left + perch.width / 2, y: perch.top + perch.height / 2,
          width: perch.width, height: perch.height, birdTop: perch.top,
          foot: perch.top + perch.height * .81 - card.top,
          cardTop: card.top, headerBottom: document.querySelector("header")!.getBoundingClientRect().bottom,
          scroll: window.scrollY,
        };
      });
      const initial = await placement();
      expect(initial.width).toBe(54);
      expect(initial.height).toBe(54);
      expect(initial.birdTop).toBeGreaterThan(initial.headerBottom);
      expect(Math.abs(initial.foot)).toBeLessThan(2);
      if (landed) {
        const last = await landed;
        expect(last.x).toBeCloseTo(initial.x, 2);
        expect(last.y).toBeCloseTo(initial.y, 2);
        expect(last.scale).toBe(1);
        expect(last.opacity).toBe(1);
      }

      await cards.getByRole("button", { name: "全文を表示" }).tap();
      await page.evaluate(() => window.scrollTo(0, 100));
      await expect.poll(async () => (await placement()).scroll).toBeGreaterThan(60);
      const scrolled = await placement();
      expect(scrolled.birdTop).toBeLessThan(scrolled.headerBottom);
      expect(scrolled.y - initial.y).toBeCloseTo(initial.scroll - scrolled.scroll, 1);
      expect(scrolled.foot).toBeCloseTo(initial.foot, 1);
      // Test the paint order, not only geometry behind the sticky header.
      expect(await perched.evaluate((bird: HTMLImageElement) => {
        const header = document.querySelector("body > header")!;
        const box = bird.getBoundingClientRect();
        const y = Math.max(1, Math.min(box.bottom - 2, header.getBoundingClientRect().bottom - 2));
        bird.style.pointerEvents = "auto";
        try {
          return document.elementFromPoint(box.left + box.width / 2, y)?.closest("header") === header;
        } finally {
          bird.style.removeProperty("pointer-events");
        }
      })).toBe(true);

      const textbox = cards.getByRole("textbox");
      await textbox.focus();
      await page.setViewportSize({ width, height: height - 200 });
      await expect(textbox).toBeFocused();
      await textbox.fill("返信欄は今までどおり使えます");
      expect((await placement()).foot).toBeCloseTo(initial.foot, 1);
      await expect(stage).toHaveCount(0);

      await cards.getByRole("button", { name: "スキップ" }).tap();
      await expect(cards.getByText("最後の1件をスキップしました")).toBeVisible();
      await expect(perched).toHaveCount(0);
      await cards.getByRole("button", { name: "もう一度表示" }).tap();
      await expect(perched).toBeVisible();
      await expect(stage).toHaveCount(0);
    } finally {
      release();
    }
  });
}
