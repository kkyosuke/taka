import { expect, test } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({
  viewport: { width: 390, height: 830 },
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.237" },
});

test("着地演出中も実カードは定位置で、すぐタップしてスキップできる", async ({ page }) => {
  await login(page, "todo-flight-touch@example.test");
  const { token } = await registerAgent(page, "タップ確認");
  const api = agentClient(page, token);
  const { id } = await api("", { title: "指で押せる確認" }, 201);
  await api(`/${id}/claim`, {});
  await api(`/${id}/questions`, { version: 1, message: "画面を確認してください。" });

  // Pause just the incoming decorative animation at its first frame. The
  // real task must remain readable and tappable underneath it.
  await page.addInitScript(() => {
    const native = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = native.call(this, frames, options);
      if (this.matches(".todo-flight-bird") && options && typeof options === "object" &&
          options.iterations !== Infinity) animation.pause();
      return animation;
    };
  });
  await page.goto("/?todo-flight-touch#todo");
  const stage = page.locator(".todo-flight-stage");
  await expect(stage).toHaveAttribute("data-phase", "land");
  const card = page.locator("#cards .deck:not(.outgoing) article");
  const button = card.getByRole("button", { name: "スキップ" });
  await expect(card.getByRole("heading", { name: "指で押せる確認" })).toBeVisible();
  expect(await card.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  await button.tap();
  await expect(page.getByText("最後の1件をスキップしました")).toBeVisible();
  await expect(stage).toHaveCount(0);
});
