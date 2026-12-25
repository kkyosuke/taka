import { expect, test } from "@playwright/test";
import { agentClient, loginByAPI, registerAgent } from "./task-client";

test.use({ hasTouch: true, isMobile: true });

type Splice = { sameBird: boolean; pose: number[]; speed: number[] };

for (const { width, height, elapsed, result, octet } of [
  { width: 320, height: 340, elapsed: 125, result: "zero", octet: 234 },
  { width: 390, height: 820, elapsed: 2630, result: "card", octet: 235 },
  { width: 412, height: 820, elapsed: 630, result: "card", octet: 236 },
]) {
  test(`${width}px: オーブを出て中央で円を描き、結果が見えたら ${result} へ切り替わる`, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `192.0.2.${octet}` });
    await loginByAPI(page.request, `todo-central-orbit-${width}@example.test`);
    if (result === "card") {
      const { token } = await registerAgent(page, "中央ローダー確認");
      const api = agentClient(page, token);
      const { id } = await api("", { title: "すぐ読める実カード" }, 201);
      await api(`/${id}/claim`, { assignedOnly: false });
      await api(`/${id}/questions`, { version: 1, message: "進めてよいですか？" });
    }
    await page.setViewportSize({ width, height });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/tasks/board", async (request) => {
      await gate;
      await request.continue();
    }, { times: 1 });
    try {
      await page.goto("/app?todo-central-orbit=1#todo");
      const cards = page.locator("#cards");
      const stage = page.locator(".todo-flight-stage");
      const bird = stage.locator(".todo-flight-bird");
      const navBird = page.locator(".home-icon .bird");
      await expect(stage).toHaveAttribute("data-phase", "orbit");
      await expect(navBird).toBeHidden();
      await expect(cards).toHaveAttribute("aria-busy", "true");
      await expect(page.getByRole("button", { name: /返信履歴|返信済み/ })).toHaveCount(0);
      const navOrb = page.locator(".home-icon");
      const orbBefore = await navOrb.boundingBox();
      const sides = await bird.evaluate((flock) => {
        const images = Array.from(flock.querySelectorAll("img"));
        return {
          source: images.map((image) => image.getAttribute("src")),
          eyes: images.map((image) => {
            const effect = image.getAnimations()[0].effect as KeyframeEffect;
            const keys = effect.getKeyframes();
            return [Number(keys[0].opacity), Number(keys[Math.floor(keys.length / 2)].opacity)];
          }),
        };
      });
      expect(sides.source).toEqual(["/brand/hayate-profile.svg", "/brand/hayate-profile.svg", "/brand/mascot.svg"]);
      expect(sides.eyes).toEqual([[1, 0], [0, 1], [0, 0]]);

      const geometry = await bird.evaluate((element) => {
        const animation = element.getAnimations()[0];
        const effect = animation.effect as KeyframeEffect;
        const frames = effect.getKeyframes().map((frame) => new DOMMatrixReadOnly(String(frame.transform)));
        const x0 = Math.min(...frames.map((m) => m.e)), x1 = Math.max(...frames.map((m) => m.e));
        const y0 = Math.min(...frames.map((m) => m.f)), y1 = Math.max(...frames.map((m) => m.f));
        const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
        const directions = frames.map((m) => Math.atan2(m.f - y, m.e - x));
        const steps = directions.slice(1).map((a, i) =>
          (a - directions[i] + 2 * Math.PI) % (2 * Math.PI));
        const top = document.querySelector("body > header")!.getBoundingClientRect().bottom;
        const bottom = document.querySelector("nav")!.getBoundingClientRect().top;
        const content = document.querySelector("#page-todo")!.getBoundingClientRect();
        return {
          x, y, x0, x1, y0, y1, top, bottom, midX: content.left + content.width / 2,
          firstX: frames[0].e, firstY: frames[0].f,
          lastX: frames.at(-1)!.e, lastY: frames.at(-1)!.f,
          speedSpread: Math.max(...steps) / Math.min(...steps),
          iterations: effect.getTiming().iterations, duration: Number(effect.getTiming().duration),
        };
      });
      expect(geometry.x).toBeCloseTo(geometry.midX, 1);
      expect(geometry.y).toBeCloseTo((geometry.top + geometry.bottom) / 2, 1);
      expect(geometry.firstX).toBeCloseTo(geometry.x, 1);
      expect(geometry.firstY).toBeCloseTo(geometry.y0, 1);
      expect(geometry.lastX).toBeCloseTo(geometry.firstX, 2);
      expect(geometry.lastY).toBeCloseTo(geometry.firstY, 2);
      expect((geometry.y1 - geometry.y0) / (geometry.x1 - geometry.x0)).toBeCloseTo(1, 2);
      expect(geometry.x1 - geometry.x0).toBeLessThan(74);
      expect(geometry.y0 - 27).toBeGreaterThan(geometry.top);
      expect(geometry.y1 + 27).toBeLessThan(geometry.bottom);
      expect(geometry.speedSpread).toBeLessThan(1.04);
      expect(geometry.iterations).toBe(Infinity);
      if (width === 390) {
        // Real time above the full two rotations, not only an infinite flag.
        await expect.poll(() => bird.evaluate((element) =>
          Number(element.getAnimations()[0].currentTime),
        )).toBeGreaterThan(2 * geometry.duration);
        await expect(stage).toHaveAttribute("data-phase", "orbit");
        expect(await navOrb.boundingBox()).toEqual(orbBefore);
      }

      const handoff = await bird.evaluateHandle(async (element, at) => {
        const animation = element.getAnimations()[0];
        animation.pause();
        await animation.ready;
        const read = () => {
          const style = getComputedStyle(element), m = new DOMMatrixReadOnly(style.transform);
          return [m.e, m.f, Math.hypot(m.a, m.b), Math.atan2(m.b, m.a) * 180 / Math.PI, Number(style.opacity)];
        };
        animation.currentTime = at - 2;
        const before = read();
        animation.currentTime = at + 2;
        const after = read();
        animation.currentTime = at;
        return { element, oldPose: read(), oldVelocity: after.map((v, i) => (v - before[i]) / 4) };
      }, elapsed);
      await page.evaluate(() => window.visualViewport?.dispatchEvent(new Event("resize")));
      await expect(stage).toHaveAttribute("data-phase", "orbit");
      // Observe the exact next native animation, not the outgoing effect
      // briefly listed by Chromium during a compositing style flush.
      await page.evaluate((reference) => {
        const state = window as typeof window & { todoMeasuredSplice?: Promise<Splice> };
        const original = Element.prototype.animate;
        state.todoMeasuredSplice = new Promise<Splice>((resolve, reject) => {
          const timer = setTimeout(() => {
            Element.prototype.animate = original;
            reject(new Error("Missing incoming bird animation"));
          }, 2500);
          Element.prototype.animate = function (frames, options) {
            const incoming = original.call(this, frames, options);
            if (!this.matches(".todo-flight-bird")) return incoming;
            Element.prototype.animate = original;
            clearTimeout(timer);
            const effect = incoming.effect as KeyframeEffect;
            const sampled = effect.getKeyframes();
            const read = (entry: ComputedKeyframe) => {
              const m = new DOMMatrixReadOnly(String(entry.transform));
              return [m.e, m.f, Math.hypot(m.a, m.b), Math.atan2(m.b, m.a) * 180 / Math.PI, Number(entry.opacity)];
            };
            const a = read(sampled[0]), b = read(sampled[1]);
            const step = Number(effect.getTiming().duration) * sampled[1].computedOffset!;
            resolve({ sameBird: this === reference.element, pose: a, speed: a.map((v, i) => (b[i] - v) / step) });
            return incoming;
          };
        });
      }, handoff);

      release();
      await expect(cards).not.toHaveAttribute("aria-busy", "true");
      if (result === "zero") {
        await expect(page.getByRole("heading", { name: /お疲れさま.*0件/ })).toBeVisible();
        await expect(cards.getByRole("article")).toHaveCount(0);
      } else {
        await expect(cards.getByRole("article").getByRole("heading", { name: "すぐ読める実カード" })).toBeVisible();
      }
      const joined = await page.evaluate(() => (
        window as typeof window & { todoMeasuredSplice: Promise<Splice> }
      ).todoMeasuredSplice);
      expect(joined.sameBird).toBe(true);
      const { oldPose, oldVelocity } = await handoff.evaluate(({ oldPose, oldVelocity }) => ({ oldPose, oldVelocity }));
      for (const [i, previous] of oldPose.entries()) expect(joined.pose[i]).toBeCloseTo(previous, 3);
      expect(Math.hypot(joined.speed[0] - oldVelocity[0], joined.speed[1] - oldVelocity[1])).toBeLessThan(.11);
      await expect(stage).toHaveCount(0);
      const resting = page.locator(result === "zero" ? "#todo-greeting-replay" : ".todo-perched-bird");
      await expect(resting).toBeVisible();
      if (result === "zero") {
        await expect(resting.locator(".hayate-wave")).toHaveCSS("animation-name", "hayate-wave");
      } else {
        await expect(resting).toHaveAttribute("src", "/brand/mascot.svg");
      }
      await expect(page.getByRole("button", { name: /返信履歴|返信済み/ })).toHaveCount(0);
      expect(await navOrb.boundingBox()).toEqual(orbBefore);
    } finally {
      release();
    }
  });
}
