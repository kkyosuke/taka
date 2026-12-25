import { test, expect } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test("スマホの鷹を動かし、返信件数に応じて飛び方を切り替える", async ({
  page,
}) => {
  await page.addInitScript(() => { Math.random = () => 0; });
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
  expect(box.width).toBeCloseTo(box.height, 0);
  expect(box.height).toBeGreaterThanOrEqual(64);
  const nav = page.getByRole("navigation", { name: "メイン" });
  const label = page.locator("nav .home-label");
  const labelBox = (await label.boundingBox())!;
  const badgeBox = (await badge.boundingBox())!;
  const offset = (await nav.boundingBox())!.y - box.y;
  expect(offset).toBeGreaterThanOrEqual(16);
  expect(offset).toBeLessThanOrEqual(19);
  expect(labelBox.y - (box.y + box.height)).toBeGreaterThanOrEqual(3);
  await expect(label).toHaveCSS("font-size", "13px");
  await expect(icon).toHaveCSS("outline-width", "1px");
  await expect(icon).toHaveCSS("background-image", "none");
  await expect(icon).toHaveCSS("box-shadow", "none");
  expect(await icon.evaluate(el => getComputedStyle(el, "::after").content)).toBe("none");
  await expect(bird).toHaveCSS("animation-name", "todo-orbit");
  await expect(bird).toHaveCSS("animation-iteration-count", "1");
  await expect(bird).toHaveCSS("animation-name", "none");
  expect(await label.boundingBox()).toEqual(labelBox);
  expect(await badge.boundingBox()).toEqual(badgeBox);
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
  await expect(bird).toHaveCSS("animation-name", "todo-swoop");
  await expect(page.locator("#nav-feathers")).toHaveCount(1);
  await expect(page.locator("#feathers")).toHaveCount(1);
  await page.getByRole("button", { name: "スキップ" }).click();
  await expect(icon).toHaveAttribute("data-flight", "dash");
  for (const remaining of [2, 1, 0]) {
    const form = page.locator("#cards .deck:not([inert]) form");
    await form.getByRole("textbox").fill("確認しました");
    await form.getByRole("button", { name: "送信" }).click();
    await expect(badge).toHaveText(String(remaining));
    if (remaining === 2) await expect(icon).toHaveAttribute("data-flight", "hover");
    if (remaining === 0) await expect(icon).toHaveAttribute("data-flight", "rest");
  }
  await expect(badge).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(icon).toBeVisible();
  const phoneBox = (await icon.boundingBox())!;
  expect(phoneBox.width).toBeCloseTo(phoneBox.height, 0);
  expect((await nav.boundingBox())!.y - phoneBox.y).toBeGreaterThanOrEqual(16);
  expect((await nav.boundingBox())!.y - phoneBox.y).toBeLessThanOrEqual(19);
  expect((await label.boundingBox())!.y - (phoneBox.y + phoneBox.height)).toBeGreaterThanOrEqual(3);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await icon.evaluate((el) => el.getAnimations({ subtree: true }).length),
  ).toBe(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(icon).toBeHidden();
  await expect(page.locator("nav .home > svg")).toBeVisible();
});


test("通常のハヤテがガラス球の内側で奥から手前へ時計回りに一周する", async ({ page }) => {
  await page.addInitScript(() => { Math.random = () => .99; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/demo/preview.html#tasks");
  const icon = page.locator("nav .home-icon");
  const bird = icon.locator(".bird");
  await expect(icon).toHaveAttribute("data-flight", "hover");
  await expect(bird).toHaveCSS("animation-name", "none");
  await page.evaluate(() => { Math.random = () => 0; });
  await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: /^Todo/ }).press("Enter");
  await expect(page).toHaveURL(/#todo$/);
  await expect(bird).toHaveCSS("animation-name", "todo-orbit");
  const samples = await bird.evaluate((element) => {
    const a = element.getAnimations()[0];
    const duration = Number(a.effect!.getComputedTiming().duration);
    a.pause();
    const orb = element.parentElement!.getBoundingClientRect();
    return [0, .12, .32, .52, .72, .92, .99999].map((p) => {
      a.currentTime = duration * p;
      const r = element.getBoundingClientRect();
      return {
        x: r.left + r.width / 2 - orb.left - orb.width / 2,
        y: r.top + r.height / 2 - orb.top - orb.height / 2,
        height: r.height,
      };
    });
  });
  const [rest, top, right, front, left, upper, returned] = samples;
  expect(top.y).toBeLessThan(-8);
  expect(right.x).toBeGreaterThan(8);
  expect(front.y).toBeGreaterThan(7);
  expect(left.x).toBeLessThan(-8);
  expect(upper.y).toBeLessThan(-8);
  expect(front.height).toBeGreaterThan(top.height + 10);
  expect(returned.x).toBeCloseTo(rest.x, 1);
  expect(returned.y).toBeCloseTo(rest.y, 1);
});


test("件数別の候補から選び、同じ動きを連発せず入力中の待機アニメを止める", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => { Math.random = () => 0; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/demo/preview.html#todo");
  const icon = page.locator("nav .home-icon");
  const bird = icon.locator(".bird");
  await expect(icon).toHaveAttribute("data-flight", "hover");
  await expect(icon).toHaveAttribute("data-hawk-motion", "orbit");
  const finish = async () => {
    await bird.evaluate((node) => node.getAnimations().forEach((a) => a.finish()));
    await expect(icon).not.toHaveClass(/is-flying/);
  };
  await finish();
  const field = page.locator("#cards textarea");
  await field.fill("入力中の下書き");
  await page.clock.runFor(26_000);
  await expect(bird).toHaveCSS("animation-name", "none");
  await expect(field).toHaveValue("入力中の下書き");
  await field.blur();
  await page.clock.runFor(18_300);
  await expect(icon).toHaveAttribute("data-hawk-motion", "glide");
  await expect(icon).toHaveClass(/is-flying/);
  await finish();

  // Synthetic queue bands, not a production write. A repeated DOM update
  // for the same band must not start or restart the idle animation.
  await icon.evaluate((node) => node.setAttribute("data-flight", "rest"));
  await expect(icon).toHaveAttribute("data-hawk-motion", "bob");
  await finish();
  await icon.evaluate((node) => node.setAttribute("data-flight", "rest"));
  await expect(icon).toHaveAttribute("data-hawk-motion", "bob");
  await expect(icon).not.toHaveClass(/is-flying/);
  await page.clock.runFor(18_300);
  await expect(icon).toHaveAttribute("data-hawk-motion", "look");
  await finish();
  await page.evaluate(() => { Math.random = () => .99; });
  await icon.evaluate((node) => node.setAttribute("data-flight", "dash"));
  await expect(icon).toHaveAttribute("data-hawk-motion", "orbit");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(bird).toHaveCSS("animation-name", "none");
  await page.clock.runFor(26_000);
  await expect(icon).not.toHaveClass(/is-flying/);
  await expect(icon).toHaveAttribute("data-hawk-motion", "orbit");
});


test("Todoのスキップ順は画面移動や更新で残り、ページ再読み込みで戻る", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "192.0.2.217" });
  await page.setViewportSize({ width: 1280, height: 880 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "todo-skip-queue@example.test");
  const agent = await registerAgent(page, "スキップの順序確認");
  const api = agentClient(page, agent.token);
  const tasks = [];
  for (const n of [1, 2, 3]) {
    const task = await api("", { title: `スキップ順 ${n}` }, 201);
    tasks.push(task.id);
    await api("/" + task.id + "/claim", { assignedOnly: false });
    await api("/" + task.id + "/questions", { version: 1, message: "確認してください" });
  }
  await page.reload();
  const cards = page.locator("#cards");
  const headings = cards.locator(".cardtitle strong");
  await expect(headings).toHaveCount(3);
  const [first, second, third] = await headings.allTextContents();
  await page.setViewportSize({ width: 320, height: 840 });
  const current = cards.getByRole("heading", { level: 1 });
  const skip = cards.getByRole("button", { name: "スキップ" });
  await expect(current).toHaveText(first);
  await cards.getByRole("textbox").fill("そのまま残す下書き");
  await cards.getByRole("radio", { name: "修正依頼" }).check();
  await skip.focus();
  await page.keyboard.press("Enter");
  await expect(current).toHaveText(second);
  await expect(cards.locator(".cardtitle")).toBeFocused();
  await skip.click();
  await expect(current).toHaveText(third);
  await page.goto("/app#tasks");
  await page.evaluate(() =>
    (window as unknown as { takaBoard: { sync: (force: boolean) => Promise<boolean> } }).takaBoard.sync(true),
  );
  await page.goto("/app#todo");
  await expect(current).toHaveText(third);
  await page.setViewportSize({ width: 1280, height: 880 });
  await expect(headings).toHaveText([third, first, second]);
  await page.setViewportSize({ width: 320, height: 840 });

  await skip.click();
  await expect(current).toHaveText(first);
  await expect(cards.getByRole("textbox")).toHaveValue("そのまま残す下書き");
  await expect(cards.getByRole("radio", { name: "修正依頼" })).toBeChecked();
  await skip.click();
  await expect(current).toHaveText(second);
  await page.setViewportSize({ width: 1280, height: 880 });
  await expect(headings).toHaveText([second, third, first]);
  for (const id of tasks) expect((await api("/" + id)).version).toBe(2);
  await page.reload();
  await expect(headings).toHaveText([first, second, third]);
  await page.setViewportSize({ width: 320, height: 840 });
  await expect(current).toHaveText(first);
});
