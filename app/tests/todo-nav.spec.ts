import { test, expect } from "@playwright/test";

test("スマホの鷹を動かし、返信件数に応じて飛び方を切り替える", async ({
  page,
}) => {
  // Start the demo just above the busy threshold. Reply through the real form.
  await page.route("**/demo/data.js", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body:
        (await response.text()) +
        "\nquestions.push({...questions[0], id: 131}); rows.push(questions.at(-1));",
    });
  });
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/demo/preview.html#tasks");
  const icon = page.locator("nav .home-icon");
  const bird = icon.locator(".bird");
  const badge = page.locator("#badge");
  await expect(icon).toHaveAttribute("data-flight", "dash");
  await expect(badge).toHaveText("3");
  const box = (await icon.boundingBox())!;
  expect(box.width).toBeGreaterThan(box.height * 1.5);
  expect(box.height).toBeGreaterThanOrEqual(44);
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 25, y, { steps: 5 });
  await expect(icon).toHaveClass(/steering/);
  const moved = (await bird.boundingBox())!;
  expect(moved.x + moved.width / 2).toBeGreaterThan(x + 10);
  expect(await icon.boundingBox()).toEqual(box);
  await page.mouse.up();
  await expect(icon).not.toHaveClass(/steering/);
  await expect(page).toHaveURL(/#tasks$/);
  await icon.click();
  await expect(page).toHaveURL(/#todo$/);
  await expect(bird).toHaveCSS("animation-name", "dash-hawk");
  await expect(page.locator("#nav-feathers")).toHaveCount(1);
  await expect(page.locator("#feathers")).toHaveCount(1);
  await page.getByRole("button", { name: "スキップ" }).click();
  await expect(icon).toHaveAttribute("data-flight", "dash");
  for (const remaining of [2, 1, 0]) {
    const form = page.locator("#cards .deck:not([inert]) form");
    await form.getByRole("textbox").fill("確認しました");
    await form.getByRole("button", { name: "送信" }).click();
    await expect(badge).toHaveText(String(remaining));
    await expect(bird).toHaveCSS(
      "animation-name",
      remaining ? "hover-hawk" : "float-hawk",
    );
  }
  await expect(badge).toBeHidden();
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await icon.evaluate((el) => el.getAnimations({ subtree: true }).length),
  ).toBe(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(icon).toBeHidden();
  await expect(page.locator("nav .home > svg")).toBeVisible();
});
