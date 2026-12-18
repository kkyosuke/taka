import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ hasTouch: true, isMobile: true });

type Splice = { sameBird: boolean; pose: number[]; speed: number[] };

for (const { width, elapsed, result, octet } of [
  { width: 320, elapsed: 100, result: "zero", octet: 234 },
  { width: 390, elapsed: 630, result: "card", octet: 235 },
  { width: 412, elapsed: 1140, result: "card", octet: 236 },
]) {
  test(`${width}px: ${elapsed}msの軌道を保ち、${result} に継ぎ目なく着地する`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 820 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `192.0.2.${octet}` });
    await login(page, `todo-continuity-${width}-${info.repeatEachIndex}@example.test`);
    if (result === "card") {
      const { token } = await registerAgent(page, "連続軌道");
      const api = agentClient(page, token);
      const { id } = await api("", { title: "すぐ読める実カード" }, 201);
      await api(`/${id}/claim`, {});
      await api(`/${id}/questions`, { version: 1, message: "進めてよいですか？" });
    }

    // Pin the compositor clock on the very first painted orbit, even when
    // the browser test runner or login is slow. The app itself stays intact.
    await page.addInitScript((at) => {
      const observe = new MutationObserver(() => {
        const bird = document.querySelector(".todo-flight-stage[data-phase=orbit] img");
        const animation = bird?.getAnimations()[0];
        if (!animation) return;
        observe.disconnect();
        animation.pause();
        animation.currentTime = at;
      });
      observe.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-phase"] });
    }, elapsed);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/tasks/board", async (request) => {
      await gate;
      await request.continue();
    }, { times: 1 });
    try {
      await page.goto("/?todo-continuity=1#todo");
      const stage = page.locator(".todo-flight-stage");
      const bird = stage.locator("img");
      await expect(stage).toHaveAttribute("data-phase", "orbit");

      const orbit = await bird.evaluate(async (element, elapsed) => {
        const flight = element.getAnimations()[0];
        const keyframes = (flight.effect as KeyframeEffect).getKeyframes();
        flight.pause();
        await flight.ready;
        flight.currentTime = elapsed;
        const live = getComputedStyle(element);
        const angles = keyframes.map((entry) =>
          new DOMMatrixReadOnly(String(entry.transform)));
        const deltas = angles.slice(1).map((m, i) => [m.e - angles[i].e, m.f - angles[i].f]);
        const biggestKink = Math.max(...deltas.slice(1).map((d, i) =>
          Math.hypot(d[0] - deltas[i][0], d[1] - deltas[i][1])));
        // Discard the initial climb and final descent; measure a full loop
        // from compositor keyframes rather than a hard-coded radius value.
        const loop = angles.filter((_, i) =>
          keyframes[i].computedOffset! >= .30 && keyframes[i].computedOffset! <= .747);
        const minX = Math.min(...loop.map((m) => m.e)), maxX = Math.max(...loop.map((m) => m.e));
        const minY = Math.min(...loop.map((m) => m.f)), maxY = Math.max(...loop.map((m) => m.f));
        const rx = (maxX - minX) / 2, ry = (maxY - minY) / 2;
        const directions = loop.map((m) =>
          Math.atan2((m.f - minY - ry) / ry, (m.e - minX - rx) / rx));
        const steps = directions.slice(1).map((a, i) =>
          (a - directions[i] + 2 * Math.PI) % (2 * Math.PI));
        return {
          count: keyframes.length, biggestKink, pose: live.transform,
          ratio: ry / rx, travel: steps.reduce((sum, step) => sum + step, 0),
          speedSpread: Math.max(...steps) / Math.min(...steps),
        };
      }, elapsed);
      // The former 7 straight legs change finite-difference velocity sharply.
      expect(orbit.count).toBeGreaterThan(120);
      expect(orbit.biggestKink).toBeLessThan(2);
      expect(orbit.ratio).toBeGreaterThan(.78);
      expect(orbit.ratio).toBeLessThan(.90);
      expect(orbit.travel).toBeGreaterThan(6);
      expect(orbit.speedSpread).toBeLessThan(1.1);

      const handoff = await bird.evaluateHandle((element) => {
        const state = {
          element,
          oldPose: [] as number[],
          oldVelocity: [] as number[],
        };
        const read = () => {
          const computed = getComputedStyle(element);
          const matrix = new DOMMatrixReadOnly(computed.transform);
          return [matrix.e, matrix.f, Math.hypot(matrix.a, matrix.b),
            Math.atan2(matrix.b, matrix.a) * 180 / Math.PI, Number(computed.opacity)];
        };
        const animation = element.getAnimations()[0];
        const now = Number(animation.currentTime);
        animation.currentTime = now - 2;
        const before = read();
        animation.currentTime = now + 2;
        const after = read();
        animation.currentTime = now;
        state.oldPose = read();
        state.oldVelocity = after.map((value, index) => (value - before[index]) / 4);
        return state;
      });

      // Simulate a mobile toolbar resize and a browser layout-height change.
      await page.evaluate(() => window.visualViewport?.dispatchEvent(new Event("resize")));
      await page.setViewportSize({ width, height: 760 });
      await expect(stage).toHaveAttribute("data-phase", "orbit");
      expect(await bird.evaluate((node) => getComputedStyle(node).transform)).toBe(orbit.pose);

      // Observe the next call to native WAAPI synchronously. A style flush
      // can expose the outgoing effect in getAnimations() during handoff.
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
      const expectedHeading = result === "zero" ? /おつかれさま.*0件/ : "すぐ読める実カード";
      await expect(page.getByRole("heading", { name: expectedHeading })).toBeVisible();
      const joined = await page.evaluate(() => (
        window as typeof window & { todoMeasuredSplice: Promise<Splice> }
      ).todoMeasuredSplice);
      expect(joined.sameBird).toBe(true);
      const { oldPose, oldVelocity } = await handoff.evaluate(({ oldPose, oldVelocity }) => ({ oldPose, oldVelocity }));
      for (const [i, previous] of oldPose.entries()) expect(joined.pose[i]).toBeCloseTo(previous, 3);
      expect(Math.hypot(joined.speed[0] - oldVelocity[0], joined.speed[1] - oldVelocity[1])).toBeLessThan(.11);
      await expect(stage).toHaveCount(0);
    } finally {
      release();
    }
  });
}
