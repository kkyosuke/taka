import { capture } from "./workflow";
import { chooseOption } from "./board-choice";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { agentClient, login, registerAgent } from "./task-client";

test.use({ viewport: { width: 320, height: 844 }, reducedMotion: "reduce",
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.138" } });

async function display(page: Page) {
  await page.locator("#profile").click();
  await page.locator("[data-display]:visible").click();
  const form = page.locator("#display-settings");
  await expect(form).toBeVisible();
  return form;
}

const size = (node: Locator) => node.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
const noOverflow = (page: Page) => page.evaluate(() =>
  document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);

test("文字サイズは6段階をプレビューでき、保存した端末でTodo・一覧・詳細に反映する", async ({ page }, info) => {
  await login(page, "board-type-scale@example.test");
  const quiet = await page.request.patch("/api/tasks/notifications", {
    headers: { origin: new URL(page.url()).origin },
    data: { topic: "question", enabled: false },
  });
  expect(quiet.ok()).toBe(true);
  const api = agentClient(page, (await registerAgent(page, "確認担当")).token);
  const title = "スマートフォンでも読みやすい文字の大きさを確認する";
  const replyTask = await api("", { title, description: "長めの説明もタスク詳細で読みやすく表示することを確認します。" }, 201);
  await api("/" + replyTask.id + "/claim", { assignedOnly: false });
  await api("/" + replyTask.id + "/questions", { version: 1, message: "見出しと本文が狭い画面でも読みやすく折り返すか確認してください。" });
  await page.goto("/app?text-size#todo");
  const deck = page.locator("#cards .deck");
  const heading = deck.getByRole("heading", { name: title });
  const question = deck.locator(".question");
  const submit = deck.locator("button[type=submit]");
  await expect(heading).toBeVisible();
  const baseline = await size(heading);
  const baselineQuestion = await size(question);
  const baselineButtonHeight = (await submit.boundingBox())!.height;
  const navBox = async () => (await page.locator("nav a.home").boundingBox())!;
  const navBefore = await navBox();

  let form = await display(page);
  let options = form.getByRole("slider", { name: "文字サイズ" });
  await expect(options).toHaveValue("2");
  await expect(options).toHaveAttribute("aria-valuetext", "標準");
  expect((await options.boundingBox())!.width).toBeGreaterThan(240);
  expect((await options.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const preview = form.locator(".text-size-preview strong");
  const observed: number[] = [];
  await options.press("Home");
  for (const [i, label] of ["極小", "小さめ", "標準", "やや大きめ", "大きめ", "最大"].entries()) {
    await expect(options).toHaveValue(String(i));
    await expect(options).toHaveAttribute("aria-valuetext", label);
    observed.push(await size(preview));
    if (i < 5) await options.press("ArrowRight");
  }
  expect(observed.map(x => Math.round(x * 100))).toEqual([1584, 1692, 1800, 1944, 2088, 2232]);
  expect(await noOverflow(page)).toBe(true);
  if (process.env.TAKA_TEXT_SIZE_EVIDENCE) {
    await options.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("text-size-settings-320.png") });
  }

  await page.goto("/app#todo");
  await expect(heading).toBeVisible();
  expect(await size(heading)).toBe(baseline);
  form = await display(page);
  options = form.getByRole("slider", { name: "文字サイズ" });
  await expect(options).toHaveValue("2");
  await options.press("Home");
  await chooseOption(form.getByLabel("スマホの配色"), "dark");
  await options.scrollIntoViewIfNeeded();
  await capture(page, "tiny-slider-320");
  await form.getByRole("button", { name: "この端末に保存" }).click();
  await page.goto("/app?tiny#todo");
  await expect(heading).toBeVisible();
  expect(await size(heading)).toBeCloseTo(baseline * .88, 2);
  expect(await size(question)).toBeCloseTo(baselineQuestion * .88, 2);
  expect(await size(deck.getByRole("textbox"))).toBeGreaterThanOrEqual(16);
  expect((await submit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await navBox()).toEqual(navBefore);
  expect(await noOverflow(page)).toBe(true);
  await capture(page, "tiny-todo-320");
  form = await display(page);
  options = form.getByRole("slider", { name: "文字サイズ" });
  await expect(options).toHaveValue("0");
  await expect(options).toHaveAttribute("aria-valuetext", "極小");
  await options.press("End");
  await chooseOption(form.getByLabel("スマホの配色"), "dark");
  await form.getByRole("button", { name: "この端末に保存" }).click();
  await page.goto("/app#todo");
  await expect(heading).toBeVisible();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  expect(await size(heading)).toBeCloseTo(baseline * 1.24, 2);
  expect(await size(question)).toBeCloseTo(baselineQuestion * 1.24, 2);
  expect((await submit.boundingBox())!.height).toBeGreaterThanOrEqual(Math.min(44, baselineButtonHeight));
  expect(await navBox()).toEqual(navBefore);
  expect(await noOverflow(page)).toBe(true);
  if (process.env.TAKA_TEXT_SIZE_EVIDENCE)
    await page.screenshot({ path: info.outputPath("text-size-todo-320-night.png") });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(heading).toBeVisible();
  expect(await size(heading)).toBeCloseTo(18.72 * 1.24, 1);
  expect(await noOverflow(page)).toBe(true);

  await page.goto("/app#tasks");
  const taskList = page.locator("#list").getByRole("link", { name: title, exact: true });
  await expect(taskList).toBeVisible();
  expect(await size(taskList.locator("strong"))).toBeCloseTo(15 * 1.24, 2);
  await taskList.click();
  const detail = page.locator("#w-title");
  await expect(detail).toHaveText(title);
  await expect(detail).toHaveCSS("font-size", "24.8px");
  expect(await noOverflow(page)).toBe(true);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/app#tasks");
  const desktop = page.locator("#board .stack strong").filter({ hasText: title });
  await expect(desktop).toBeVisible();
  expect(await size(desktop)).toBeCloseTo(16 * 1.24, 2);
  const setting = await display(page);
  const choice = setting.getByRole("slider", { name: "文字サイズ" });
  await expect(choice).toHaveValue("5");
  await choice.press("Home");
  await choice.press("ArrowRight");
  await expect(choice).toHaveAttribute("aria-valuetext", "小さめ");
  await setting.getByRole("button", { name: "この端末に保存" }).click();
  await page.goto("/app#tasks");
  await expect(desktop).toBeVisible();
  expect(await size(desktop)).toBeCloseTo(16 * .94, 2);
  expect(await noOverflow(page)).toBe(true);

  const desktopSettings = await display(page);
  const slider = desktopSettings.getByRole("slider", { name: "文字サイズ" });
  await expect(slider).toHaveValue("1");
  await slider.press("Home");
  await chooseOption(desktopSettings.getByLabel("スマホの配色"), "light");
  await desktopSettings.getByRole("button", { name: "この端末に保存" }).click();
  await page.goto("/app?tiny-pc#tasks");
  await expect(desktop).toBeVisible();
  expect(await size(desktop)).toBeCloseTo(16 * .88, 2);
  expect(await noOverflow(page)).toBe(true);
  await capture(page, "tiny-list-1280");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(taskList).toBeVisible();
  expect(await size(taskList.locator("strong"))).toBeCloseTo(15 * .88, 2);
  await capture(page, "tiny-list-390");
  await taskList.click();
  await expect(detail).toHaveText(title);
  await expect(page.locator("#w02 .w-info")).toBeVisible();
  await expect(detail).toHaveCSS("font-size", "17.6px");
  expect(await noOverflow(page)).toBe(true);
  await capture(page, "tiny-detail-390");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/app#tasks");

  await page.evaluate(() => {
    const key = "taka.display.v1";
    const saved = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...saved, textSize: "invalid" }));
  });
  await page.reload();
  await expect(desktop).toBeVisible();
  expect(await size(desktop)).toBe(16);
});
