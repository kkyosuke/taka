import { expect, test, type Locator } from "@playwright/test";
import { setup } from "./workflow";

test.use({ hasTouch: true, isMobile: true });

// Hold idle motion at its upper point so restarting it cannot mask a missing hop.
async function checkHop(button: Locator, art: Locator) {
  await art.evaluate(el => {
    for (const idle of el.getAnimations()) {
      idle.pause();
      idle.currentTime = Number(idle.effect!.getTiming().duration) * .45;
    }
  });
  const target = await button.boundingBox();
  const rest = (await art.boundingBox())!;
  await button.tap();
  await expect(button).toHaveAttribute("data-todo-reacting", "");
  const frames = await art.evaluate(el => {
    const hop = el.getAnimations().find(a => a.id === "todo-companion-hop")!;
    const sample = (at: number) => {
      hop.currentTime = Number(hop.effect!.getTiming().duration) * at;
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        y: box.y + box.height / 2,
        clip: getComputedStyle(el.querySelector("svg") ?? el).clipPath,
        background: style.backgroundImage,
        position: style.objectPosition,
      };
    };
    return [sample(0), sample(.45), sample(1)];
  });
  const y = rest.y + rest.height / 2;
  expect(frames[0].y).toBeCloseTo(y, 0);
  expect(frames[1].y).toBeLessThan(y - 12);
  expect(frames[2].y).toBeCloseTo(y, 0);
  expect(frames[1]).toMatchObject({ clip: "none", background: "none", position: "50% 50%" });
  expect(await button.boundingBox()).toEqual(target);
  await expect(button).not.toHaveAttribute("data-todo-reacting");
}

test("スマホTodoの待機中の相棒が小さく跳ね、返信や設定は変えない", async ({ page }) => {
  const { ask } = await setup(page, "todo-react-hop");
  const todo = page.locator("#page-todo");
  const greeting = todo.getByRole("button", { name: "ハヤテに声をかける" });
  await expect(greeting).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  const preferences = () => page.evaluate(() => localStorage.getItem("taka.display.v1"));
  const before = await preferences();
  await checkHop(greeting, greeting.locator(".hayate-lift"));
  expect(await preferences()).toBe(before);
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await ask("相棒がカードに来る");
  await page.reload();
  await expect(todo.getByRole("heading", { name: "相棒がカードに来る" })).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  const perch = todo.getByRole("button", { name: "ハヤテに声をかける" });
  await checkHop(perch, todo.locator(".todo-perched-bird"));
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
  await checkHop(greeting, greeting.locator(".hayate-lift"));
});

test("ナギも正面を保ってその場から跳ねる", async ({ page }) => {
  await setup(page, "todo-react-nagi");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ companion: "nagi" })));
  await page.reload();
  const greeting = page.getByRole("button", { name: "ナギに声をかける" });
  await expect(greeting).toBeVisible();
  await expect(page.locator(".todo-flight-stage")).toHaveCount(0);
  await checkHop(greeting, greeting.locator(".hayate-lift"));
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
