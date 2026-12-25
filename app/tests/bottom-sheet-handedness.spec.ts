import { expect, test } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { seedDisplay, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({
  isMobile: true,
  hasTouch: true,
  extraHTTPHeaders: { "x-forwarded-for": "192.0.2.237" },
});

test("案A+D：利き手モードは送信/スキップ順を保ち補助操作のみ左へ寄せ、スキップ上フリックで期間を1ストローク選択、重いシートは下部統一＆下スワイプ閉じできる", async ({
  page,
}) => {
  const { ask } = await setup(page, "handedness-sheet");
  await ask("片手操作とスキップフリックの確認");
  await seedDisplay(page, { theme: "light" });

  await page.goto("/app#todo");
  await expect(page.locator("body")).toHaveAttribute("data-handedness", "right");

  const skipBtn = page.locator("#cards .deck form.reply .skip");
  const submitBtn = page.locator('#cards .deck form.reply button[type="submit"]');
  const laterBtn = page.locator("#cards .deck .later-trigger");
  const micBtn = page.locator("#cards .deck .review-decision .voice-button");
  await expect(skipBtn).toBeVisible();

  const rightMicBox = (await micBtn.boundingBox())!;
  const rightLaterBox = (await laterBtn.boundingBox())!;
  expect(rightMicBox.x).toBeGreaterThan(220);

  // Switch to left-handed mode via Display settings BoardChoice combobox.
  await page.getByRole("button", { name: "設定を開く" }).click();
  await page.locator("[data-display]:visible").click();
  await expect(page).toHaveURL(/#display$/);
  await chooseOption(page.getByRole("combobox", { name: "利き手モード（スマホ操作）" }), "left");
  await page.getByRole("button", { name: "この端末に保存" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-handedness", "left");

  // Reload: Plan A preserves Skip (left) / Send (right) & author "あとで" position, while moving auxiliary voice button left.
  await page.goto("/app#todo");
  await expect(page.locator("body")).toHaveAttribute("data-handedness", "left");
  const leftSkipBox = (await skipBtn.boundingBox())!;
  const leftSubmitBox = (await submitBtn.boundingBox())!;
  const leftLaterBox = (await laterBtn.boundingBox())!;
  const leftMicBox = (await micBtn.boundingBox())!;
  expect(leftSubmitBox.x).toBeGreaterThan(leftSkipBox.x);
  expect(Math.abs(leftLaterBox.x - rightLaterBox.x)).toBeLessThan(12);
  expect(leftMicBox.x).toBeLessThan(120);

  // Plan D + Skip upward flick: dragging up from Skip opens button-anchored later-popup (NOT a bottom sheet),
  // highlights the hovered duration pill, and commits snooze on release in 1 stroke.
  const sx = leftSkipBox.x + leftSkipBox.width / 2;
  const sy = leftSkipBox.y + leftSkipBox.height / 2;
  await skipBtn.dispatchEvent("pointerdown", {
    pointerId: 41,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: sx,
    clientY: sy,
  });
  await page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 41,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: sx, y: sy - 36 },
  );

  const laterPopup = page.locator("dialog.later-popup[open]");
  await expect(laterPopup).toBeVisible();
  await expect(laterPopup).not.toHaveAttribute("data-mobile-sheet", "");
  await expect(laterPopup).toHaveAttribute("data-later-flick", "true");
  const popupBox = (await laterPopup.boundingBox())!;
  expect(popupBox.y + popupBox.height).toBeLessThanOrEqual(leftSkipBox.y + 4);

  const firstOption = laterPopup.locator(".hayate-choices button").first();
  const optBox = (await firstOption.boundingBox())!;
  await page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 41,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: optBox.x + optBox.width / 2, y: optBox.y + optBox.height / 2 },
  );
  await expect(firstOption).toHaveClass(/is-flick-hot/);
  await capture(page, "skip-flick-later-390");

  // Release on highlighted option -> commits snooze and shows left-handed Undo snackbar (action on left).
  await page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 41,
          pointerType: "touch",
          isPrimary: true,
          clientX: x,
          clientY: y,
        }),
      );
    },
    { x: optBox.x + optBox.width / 2, y: optBox.y + optBox.height / 2 },
  );
  await expect(laterPopup).toHaveCount(0);
  const bar = page.locator(".undo-snackbar");
  await expect(bar).toContainText("「あとで確認」に移動しました");
  const barUndoBox = (await bar.getByRole("button", { name: "元に戻す" }).boundingBox())!;
  const barTextBox = (await bar.locator(".undo-snackbar__text").boundingBox())!;
  expect(barUndoBox.x).toBeLessThan(barTextBox.x);
  await capture(page, "handedness-left-aux-390");

  // Dark mode: heavy multi-field filter sheet opens as unified bottom sheet and dismisses on swipe down.
  await setDarkMode(page);
  await page.goto("/app?dark#tasks");
  await page.getByRole("button", { name: /^絞り込み/ }).click();
  const filterSheet = page.locator("dialog#task-filter-sheet[open]");
  await expect(filterSheet).toBeVisible();
  await expect(filterSheet).toHaveAttribute("data-mobile-sheet", "");
  await expect(filterSheet.locator(".taka-sheet-handle")).toBeVisible();
  await capture(page, "bottom-sheet-dark-390");

  const fBox = (await filterSheet.boundingBox())!;
  await filterSheet.locator(".taka-sheet-handle").dispatchEvent("pointerdown", {
    pointerId: 42,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: fBox.x + fBox.width / 2,
    clientY: fBox.y + 18,
  });
  await filterSheet.locator(".taka-sheet-handle").dispatchEvent("pointermove", {
    pointerId: 42,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: fBox.x + fBox.width / 2,
    clientY: fBox.y + 135,
  });
  await filterSheet.locator(".taka-sheet-handle").dispatchEvent("pointerup", {
    pointerId: 42,
    pointerType: "touch",
    button: 0,
    isPrimary: true,
    clientX: fBox.x + fBox.width / 2,
    clientY: fBox.y + 135,
  });
  await expect(filterSheet).toHaveCount(0);
});
