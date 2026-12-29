import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { capture, setup } from "./workflow";

test.use({ isMobile: true, hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.236" } });

test("Todoの承認通知がオーブを避け、選択中の相棒が上を右へ飛ぶ", async ({ page }) => {
  const { api } = await setup(page, "approval-flight");
  const { id } = await api("", { title: "春の展示会のポスター" }, 201);
  await api("/" + id + "/claim", { assignedOnly: false });
  await api("/" + id + "/questions", { version: 1, questionType: "review", message: "配色を確認してください。" });
  for (const [width, theme, companion, reduce] of [
    [320, "dark", "nagi", false], [390, "light", "hayate", false], [390, "dark", "akane", true],
  ] as const) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
    await seedDisplay(page, { theme, companion, textSize: "largest" });
    await page.goto("/app?approval=" + companion + "#todo");
    const card = page.locator("#cards .deck[data-binary-swipe=review] article.card");
    await expect(card).toBeVisible();
    const toast = page.locator(".taka-toast");
    const notify = (duration?: number) => page.evaluate(ms => {
      const { takaToast } = window as unknown as { takaToast: { info: (text: string, opts: { duration?: number }) => void } };
      takaToast.info("表示を更新しました", { duration: ms });
    }, duration);
    const hide = () => page.evaluate(() => (window as unknown as { takaToast: { hide: () => void } }).takaToast.hide());
    const first = companion !== "hayate";
    if (first) await notify(10000);
    const touch = { pointerId: 11, pointerType: "touch", isPrimary: true, clientY: 210 };
    await card.dispatchEvent("pointerdown", { ...touch, clientX: 85 });
    await card.dispatchEvent("pointermove", { ...touch, clientX: 185 });
    await card.dispatchEvent("pointerup", { ...touch, clientX: 195 });
    const bar = page.getByRole("region", { name: "操作の取り消し" });
    const undo = bar.getByRole("button", { name: "元に戻す" });
    await undo.focus();
    await expect(bar.getByRole("status")).toHaveText("「承認」で送信します…");
    await expect(bar).toHaveAttribute("data-paused", "");
    await expect(bar).toHaveAttribute("data-approval", "");
    const box = (await bar.boundingBox())!;
    const orb = (await page.locator("nav .home-icon").boundingBox())!;
    const gap = orb.y - box.y - box.height;
    console.log(width, companion, box, "orb gap", gap);
    expect(gap).toBeGreaterThanOrEqual(8);
    const bird = bar.locator(".undo-snackbar__flight");
    await expect(bird).toHaveAttribute("src", "/brand/" + companion + "-profile.svg");
    await expect(bird).toHaveAttribute("aria-hidden", "true");
    await bird.evaluate(el => (el as HTMLImageElement).decode());
    await expect(page.locator("#cards .outgoing")).toBeHidden();
    await expect(page.locator(".todo-swipe-wait img")).toBeHidden();
    await expect(page.locator("#page-todo .todo-flight-stage")).toBeHidden();
    await expect(bird).toHaveCSS("pointer-events", "none");
    await expect(bar.getByRole("status")).toHaveAttribute("aria-live", "polite");
    expect(await bar.evaluate(el => el.style.getPropertyValue("--undo-duration"))).toBe("3000ms");
    const header = (await page.locator("body > header").boundingBox())!;
    const checkStack = async (name: string) => {
      await expect(toast).toBeVisible();
      await toast.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).then(() => {}));
      const message = (await toast.boundingBox())!;
      const flight = (await bird.boundingBox())!;
      const distance = flight.y - message.y - message.height;
      console.log(name, "toast to companion", distance, "toast to Undo", (await bar.boundingBox())!.y - message.y - message.height);
      expect(distance).toBeGreaterThanOrEqual(8);
      expect(message.y).toBeGreaterThan(header.y + header.height);
      await expect(undo).toBeFocused();
      await expect(toast).toHaveAttribute("role", "status");
      await capture(page, name, "allow");
    };
    let last = -1;
    for (const progress of reduce ? [0] : [0, 0.5, 1]) {
      await bird.evaluate((el, p) => {
        const animation = el.getAnimations()[0];
        if (animation) {
          animation.pause();
          animation.currentTime = p * Number(animation.effect!.getTiming().duration);
        }
      }, progress);
      const pos = (await bird.boundingBox())!;
      expect(pos.x).toBeGreaterThan(last);
      expect(pos.x).toBeGreaterThanOrEqual(box.x);
      expect(pos.x + pos.width).toBeLessThanOrEqual(box.x + box.width);
      expect(pos.y).toBeGreaterThan(header.y + header.height);
      expect(pos.y + pos.height).toBeLessThanOrEqual(box.y);
      last = pos.x;
      if (reduce || progress === 0.5) {
        if (!first) await notify(10000);
        await checkStack("stack-" + companion);
        await hide();
        await expect(toast).toHaveCount(0);
        expect(await bar.boundingBox()).toEqual(box);
        await notify();
        await checkStack("again-" + companion);
        await expect(toast).toHaveCount(0);
        await expect(undo).toBeFocused();
        expect(await bar.boundingBox()).toEqual(box);
      }
      if (reduce || progress === 0.5 || companion === "hayate")
        await capture(page, "approval-" + companion + "-" + progress, "allow");
    }
    if (reduce) await expect(bird).toHaveCSS("animation-name", "none");
    if (companion === "hayate") {
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(undo).toBeInViewport();
      await capture(page, "approval-resize", "allow");
    }
    if (width === 320) await expect(undo).toBeInViewport({ ratio: 1 });
    await notify(10000);
    await checkStack("end-" + companion);
    await undo.click();
    await expect(toast).not.toHaveAttribute("data-above-undo", "true");
    await expect(toast).toBeVisible();
    const restored = (await toast.boundingBox())!;
    const inset = page.viewportSize()!.height - restored.y - restored.height;
    expect(inset).toBe(page.viewportSize()!.width > 800 ? 24 : 119);
    await hide();
    await expect(bar).toHaveCount(0);
    expect((await api("/" + id)).events.at(-1).kind).toBe("question");
  }
});
