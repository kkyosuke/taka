import { expect, test } from "@playwright/test";
import { setup } from "./workflow";

test.use({ hasTouch: true, isMobile: true });

test("スマホTodoの待機中の相棒が小さく跳ね、返信や設定は変えない", async ({ page }) => {
  const { ask } = await setup(page, "todo-react-hop");
  const todo = page.locator("#page-todo");
  const greeting = todo.getByRole("button", { name: "ハヤテに声をかける" });
  await expect(greeting).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  const preferences = () => page.evaluate(() => localStorage.getItem("taka.display.v1"));
  const before = await preferences();
  await greeting.tap();
  await expect(greeting).toHaveAttribute("data-todo-reacting", "");
  expect(await greeting.evaluate(el =>
    el.getAnimations({ subtree: true }).some(a => a.id === "todo-companion-hop")
  )).toBe(true);
  const hop = await greeting.locator(".hayate-lift").evaluate(el => {
    const motion = el.getAnimations().find(a => a.id === "todo-companion-hop")!;
    const sample = (ms: number) => {
      motion.currentTime = ms;
      const style = getComputedStyle(el);
      return [style.backgroundPositionX, getComputedStyle(el.querySelector("svg")!).clipPath, style.backgroundImage];
    };
    return [sample(210), sample(420)];
  });
  expect(hop[0][0]).toBe("50%");
  expect(hop[0][1]).not.toBe("none");
  expect(hop[0][2]).toContain("/brand/hayate-profile.svg");
  expect(hop[1][0]).not.toBe("50%");
  expect(hop[1][1]).toBe("none");
  await expect(greeting).not.toHaveAttribute("data-todo-reacting");
  expect(await preferences()).toBe(before);
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await ask("相棒がカードに来る");
  await page.reload();
  await expect(todo.getByRole("heading", { name: "相棒がカードに来る" })).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  const perch = todo.getByRole("button", { name: "ハヤテに声をかける" });
  await perch.press("Space");
  await expect(perch).toHaveAttribute("data-todo-reacting", "");
  expect(await todo.locator(".todo-perched-bird").evaluate(el =>
    el.getAnimations().some(a => a.id === "todo-companion-hop")
  )).toBe(true);
  await expect(perch).toBeFocused();
  await todo.getByRole("textbox").fill("返信は通常どおり入力できます");
  await expect(todo.getByRole("button", { name: "送信", exact: true })).toBeEnabled();
  expect(await preferences()).toBe(before);
});

test("横向きの絵を取得できなくても、跳ねている途中で相棒が消えない", async ({ page }) => {
  await page.route("**/brand/hayate-profile.svg", route => route.abort());
  await setup(page, "todo-react-fallback");
  const greeting = page.getByRole("button", { name: "ハヤテに声をかける" });
  await expect(greeting).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await greeting.tap();
  const frame = await greeting.locator(".hayate-lift").evaluate(el => {
    const motion = el.getAnimations().find(a => a.id === "todo-companion-hop")!;
    motion.currentTime = 210;
    const style = getComputedStyle(el);
    return [style.backgroundImage, style.backgroundPositionX];
  });
  expect(frame[0]).toContain("/brand/mascot.svg");
  expect(frame[1]).toBe("50%");
});

test("動きを減らす設定のナギは移動せず、カード上で静止した星で応える", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { ask } = await setup(page, "todo-react-still");
  await ask("いつものカード");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ companion: "nagi" })));
  await page.reload();
  const todo = page.locator("#page-todo");
  const bird = todo.locator(".todo-perched-bird");
  const perch = todo.getByRole("button", { name: "ナギに声をかける" });
  await expect(bird).toHaveAttribute("src", "/brand/nagi.svg");
  const before = await bird.boundingBox();
  await perch.tap();
  await expect(perch).toHaveAttribute("data-todo-reacting", "");
  expect(await perch.evaluate(el => getComputedStyle(el, "::after").content)).toBe('""');
  expect(await bird.boundingBox()).toEqual(before);
  expect(await bird.evaluate(el => el.getAnimations().length)).toBe(0);
  await expect(perch).not.toHaveAttribute("data-todo-reacting");
  await todo.getByRole("button", { name: "スキップ" }).tap();
  await expect(todo.locator(".paused").getByText("最後の1件をスキップしました")).toBeVisible();
  await expect(perch).toHaveCount(0);
});
