import { expect, test } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.237" },
});

test("利き手モード（左手／右手）を保存・復元でき、モバイルのボトムシート統一と下スワイプ閉じが動作する", async ({
  page,
}) => {
  const { ask } = await setup(page, "handedness-sheet");
  await ask("片手操作レイアウトの確認");
  await seedDisplay(page, { theme: "light" });

  await page.goto("/app#todo");
  await expect(page.locator("body")).toHaveAttribute("data-handedness", "right");

  const skipBtn = page.locator("#cards .deck form.reply .skip");
  const submitBtn = page.locator('#cards .deck form.reply button[type="submit"]');
  await expect(skipBtn).toBeVisible();
  const rightSkipBox = (await skipBtn.boundingBox())!;
  const rightSubmitBox = (await submitBtn.boundingBox())!;
  expect(rightSubmitBox.x).toBeGreaterThan(rightSkipBox.x);

  // Switch to left-handed mode via Display settings BoardChoice combobox.
  await page.getByRole("button", { name: "設定を開く" }).click();
  await page.locator("[data-display]:visible").click();
  await expect(page).toHaveURL(/#display$/);
  await chooseOption(page.getByRole("combobox", { name: "利き手モード（スマホ操作）" }), "left");
  await page.getByRole("button", { name: "この端末に保存" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-handedness", "left");

  // Reload and confirm left-handed preference persists and swaps Todo primary button to the left thumb side.
  await page.goto("/app#todo");
  await expect(page.locator("body")).toHaveAttribute("data-handedness", "left");
  const leftSkipBox = (await skipBtn.boundingBox())!;
  const leftSubmitBox = (await submitBtn.boundingBox())!;
  expect(leftSubmitBox.x).toBeLessThan(leftSkipBox.x);
  await capture(page, "handedness-left-todo-390");

  // Open snooze dialog ("あとで") -> rendered as bottom sheet with grab handle; swipe down dismisses it.
  await page.locator("#cards .later-trigger").click();
  const laterSheet = page.locator("dialog.later-popup[open]");
  await expect(laterSheet).toBeVisible();
  await expect(laterSheet).toHaveAttribute("data-mobile-sheet", "");
  await expect(laterSheet.locator(".taka-sheet-handle")).toBeVisible();
  const sheetBox = (await laterSheet.boundingBox())!;
  expect(sheetBox.y + sheetBox.height).toBeGreaterThan(760);
  await capture(page, "bottom-sheet-mobile-390");

  const sx = sheetBox.x + sheetBox.width / 2;
  const sy = sheetBox.y + 24;
  await laterSheet.locator(".taka-sheet-handle").dispatchEvent("pointerdown", {
    pointerId: 31,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: sx,
    clientY: sy,
  });
  await laterSheet.locator(".taka-sheet-handle").dispatchEvent("pointermove", {
    pointerId: 31,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: sx,
    clientY: sy + 115,
  });
  await laterSheet.locator(".taka-sheet-handle").dispatchEvent("pointerup", {
    pointerId: 31,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: sx,
    clientY: sy + 115,
  });
  await expect(laterSheet).toHaveCount(0);

  // Dark mode: filter sheet on Tasks tab renders cleanly as dark bottom sheet and dismisses on swipe down.
  await setDarkMode(page);
  await page.goto("/app?dark#tasks");
  await page.getByRole("button", { name: /^絞り込み/ }).click();
  const filterSheet = page.locator("dialog#task-filter-sheet[open]");
  await expect(filterSheet).toBeVisible();
  await expect(filterSheet).toHaveAttribute("data-mobile-sheet", "");
  await capture(page, "bottom-sheet-dark-390");

  const fBox = (await filterSheet.boundingBox())!;
  await filterSheet.locator(".taka-sheet-handle").dispatchEvent("pointerdown", {
    pointerId: 32,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: fBox.x + fBox.width / 2,
    clientY: fBox.y + 18,
  });
  await filterSheet.locator(".taka-sheet-handle").dispatchEvent("pointermove", {
    pointerId: 32,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: fBox.x + fBox.width / 2,
    clientY: fBox.y + 135,
  });
  await filterSheet.locator(".taka-sheet-handle").dispatchEvent("pointerup", {
    pointerId: 32,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: fBox.x + fBox.width / 2,
    clientY: fBox.y + 135,
  });
  await expect(filterSheet).toHaveCount(0);
});
