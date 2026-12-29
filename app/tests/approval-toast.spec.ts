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
    await undo.click();
    await expect(bar).toHaveCount(0);
    expect((await api("/" + id)).events.at(-1).kind).toBe("question");
  }
});
