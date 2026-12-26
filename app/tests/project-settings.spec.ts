import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";
import { login, loginByAPI } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.54" } });

test("短い画面でもプロジェクトを追加でき、プロジェクト詳細から長い名前のタグを編集できる", async ({
  page,
}) => {
  await login(page, "project-settings@example.test");
  const origin = new URL(page.url()).origin;
  const longName = "long-project-name-".repeat(2) + "abcdef";
  const seeded = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: longName, color: "#8354d6" },
  });
  expect(seeded.ok()).toBe(true);

  const openSettings = async () => {
    await page.locator("#profile").click();
    await page
      .getByRole("dialog", { name: "設定" })
      .getByRole("link", { name: "プロジェクト管理" })
      .click();
  };
  await page.setViewportSize({ width: 320, height: 300 });
  await page.reload();
  await openSettings();
  const add = page.getByRole("button", { name: "プロジェクトを追加" });
  await expect(add).toBeInViewport({ ratio: 1 });
  const row = page.getByRole("link", { name: new RegExp(longName) });
  await expect(row).toBeVisible();

  await add.click();
  const editor = page.getByRole("dialog", { name: "プロジェクトを追加" });
  await editor.getByRole("textbox", { name: "プロジェクト名" }).fill("新しいタグ");
  await editor.getByRole("button", { name: "追加", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByRole("link", { name: /新しいタグ/ })).toBeVisible();

  await page.setViewportSize({ width: 1200, height: 500 });
  await expect(add).toBeInViewport({ ratio: 1 });
  expect(await row.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(
    await row.evaluate((el) => el.clientWidth),
  );
  await row.focus();
  await page.keyboard.press("Enter");
  const detail = page.locator("#project-detail");
  await expect(detail).toBeVisible();
  await expect(page.locator(".settings-detail-head h1")).toHaveText(longName);
  const name = detail.getByRole("textbox", { name: "プロジェクト名" });
  await expect(name).toHaveValue(longName);
  await name.fill("更新済み");
  await detail.getByRole("button", { name: "保存" }).click();
  await expect(detail.locator("#project-edit-status")).toHaveText("変更を保存しました。");
  await expect(page.locator(".settings-detail-head h1")).toHaveText("更新済み");

  await page.getByRole("link", { name: "プロジェクト管理に戻る" }).click();
  await expect(page).toHaveURL(/#projects$/);
  await expect(page.getByRole("link", { name: /更新済み/ })).toBeVisible();
});

test.describe("タッチ操作のプロジェクト管理", () => {
  test.use({ isMobile: true, hasTouch: true });

  test("プロジェクト詳細を開くだけでは文字入力を開始せず、色の変更と名前の編集・スワイプバックができる", async ({ page }) => {
    await loginByAPI(page.request, "project-focus@example.test");
    await page.goto("/app#projects");
    await page.getByRole("button", { name: "プロジェクトを追加" }).tap();
    const dialog = page.locator("#edit-setting");
    const modalName = dialog.getByRole("textbox", { name: "プロジェクト名" });
    await expect(dialog.getByRole("button", { name: "閉じる" })).toBeFocused();
    await expect(modalName).not.toBeFocused();
    await modalName.tap();
    await expect(modalName).toBeFocused();
    await modalName.fill("春の企画");
    await dialog.getByRole("button", { name: "追加", exact: true }).tap();
    const project = page.getByRole("link", { name: /春の企画/ });
    await expect(project).toBeVisible();

    await page.locator("#settings-content").evaluate(el => {
      el.addEventListener("focusin", event => {
        if (event.target instanceof Element && event.target.matches("input[name=name],textarea"))
          el.setAttribute("data-text-focused", "");
      });
    });
    await project.tap();
    const detail = page.locator("#project-detail");
    const detailName = detail.getByRole("textbox", { name: "プロジェクト名" });
    await expect(detailName).toHaveValue("春の企画");
    await expect(page.locator("#settings-content")).not.toHaveAttribute("data-text-focused", "");
    await expect(page.locator(".settings-up")).toBeFocused();
    await capture(page, "project-edit-390");
    await detail.getByRole("radio", { name: "緑", exact: true }).tap();
    await expect(page.locator("#settings-content")).not.toHaveAttribute("data-text-focused", "");
    await detail.getByRole("button", { name: "保存" }).tap();
    await expect(detail.locator("#project-edit-status")).toHaveText("変更を保存しました。");

    // Swipe right to return from Project Detail to Project Management list
    await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
    await page.evaluate(() => {
      const target = document.querySelector(".settings-detail-head") || document.body;
      const rect = target.getBoundingClientRect();
      const y = Math.round(rect.top + rect.height / 2);
      const base = { pointerId: 11, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
      target.dispatchEvent(new PointerEvent("pointerdown", { ...base, clientX: 48, clientY: y }));
      target.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: 110, clientY: y + 2 }));
      target.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: 190, clientY: y + 4 }));
      target.dispatchEvent(new PointerEvent("pointerup", { ...base, clientX: 190, clientY: y + 4 }));
    });
    await expect(page).toHaveURL(/#projects$/);

    await page.setViewportSize({ width: 320, height: 600 });
    await project.tap();
    await expect(detail.getByRole("radio", { name: "緑", exact: true })).toBeChecked();
    await expect(page.locator("#settings-content")).not.toHaveAttribute("data-text-focused", "");
    await detailName.tap();
    await expect(detailName).toBeFocused();
    await detailName.fill("夏の企画");
    await detail.getByRole("button", { name: "保存" }).tap();
    await expect(detail.locator("#project-edit-status")).toHaveText("変更を保存しました。");
    await page.locator(".settings-up").tap();
    await expect(page.getByRole("link", { name: /夏の企画/ })).toBeVisible();
  });
});

test("狭い画面で色をキーボードで選択し、作成・詳細編集後の色を維持する", async ({
  page,
}) => {
  await login(page, "project-colors@example.test");
  const headers = { origin: new URL(page.url()).origin };
  const seed = await page.request.post("/api/tasks/projects", {
    headers,
    data: { name: "既存のタグ", color: "#123abc" },
  });
  expect(seed.ok()).toBe(true);

  await page.setViewportSize({ width: 320, height: 600 });
  await page.reload();
  await page.locator("#profile").click();
  await page
    .getByRole("dialog", { name: "設定" })
    .getByRole("link", { name: "プロジェクト管理" })
    .click();
  await page.getByRole("button", { name: "プロジェクトを追加" }).click();
  const create = page.getByRole("dialog", { name: "プロジェクトを追加" });
  const palette = create.getByRole("group", { name: "タグの色" });
  const radios = palette.getByRole("radio");
  await expect(radios).toHaveCount(4);
  await create.getByRole("textbox", { name: "プロジェクト名" }).fill("配色テスト");
  await page.keyboard.press("Tab");
  const blue = palette.getByRole("radio", { name: "青", exact: true });
  await expect(blue).toBeFocused();
  await expect(blue).toBeChecked();
  await expect(blue).toHaveCSS("outline-style", "solid");
  for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowRight");
  const green = palette.getByRole("radio", { name: "緑", exact: true });
  await expect(green).toBeFocused();
  await expect(green).toBeChecked();
  const bounds = await radios.evaluateAll((inputs) =>
    inputs.map((input) => {
      const { left, right, top } = input.getBoundingClientRect();
      return { left, right, top };
    }),
  );
  const dialog = (await create.boundingBox())!;
  expect(new Set(bounds.map(({ top }) => top)).size).toBe(1);
  for (const { left, right } of bounds) {
    expect(left).toBeGreaterThan(dialog.x);
    expect(right).toBeLessThan(dialog.x + dialog.width);
  }
  await create.getByRole("button", { name: "追加", exact: true }).click();
  await expect(create).toBeHidden();
  await page.reload();

  await page.getByRole("link", { name: /配色テスト/ }).click();
  const detail = page.locator("#project-detail");
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("radio", { name: "緑", exact: true })).toBeChecked();
  await detail.getByRole("radio", { name: "紫", exact: true }).check();
  await detail.getByRole("button", { name: "保存" }).click();
  await expect(detail.locator("#project-edit-status")).toHaveText("変更を保存しました。");
  await page.reload();
  await expect(detail.getByRole("radio", { name: "紫", exact: true })).toBeChecked();
  await page.getByRole("link", { name: "プロジェクト管理に戻る" }).click();

  await page.getByRole("link", { name: /既存のタグ/ }).click();
  await expect(detail.getByLabel("その他の色")).toHaveValue("#123abc");
  await detail.getByRole("textbox", { name: "プロジェクト名" }).fill("既存色を維持");
  await detail.getByRole("button", { name: "保存" }).click();
  await expect(detail.locator("#project-edit-status")).toHaveText("変更を保存しました。");
  await page.reload();
  await expect(detail.getByLabel("その他の色")).toHaveValue("#123abc");
});

test("プロジェクト追加と詳細画面は「詳細」と担当AI共有の注記を表示し、保存内容が引き継がれる", async ({
  page,
}) => {
  await loginByAPI(page.request, "project-details-label@example.test");
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto("/app#projects");

  await page.getByRole("button", { name: "プロジェクトを追加" }).click();
  const create = page.getByRole("dialog", { name: "プロジェクトを追加" });
  const createDetails = create.getByRole("textbox", { name: "詳細", exact: true });
  await expect(createDetails).toBeVisible();
  await expect(create).toContainText("詳細は担当AIに共有されます。秘密情報は入力しないでください。");
  await expect(create).not.toContainText("作業・レビューのルール");
  await expect(create).not.toContainText("ルールは担当AIに共有されます");

  await create.getByRole("textbox", { name: "プロジェクト名" }).fill("デモ案件");
  await createDetails.fill("公開前にスクリーンショットを確認する。");
  await create.getByRole("button", { name: "追加", exact: true }).click();
  await expect(create).toBeHidden();

  await page.reload();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-list-desktop-1280.png` });
  }
  await page.getByRole("link", { name: /デモ案件/ }).click();
  const detail = page.locator("#project-detail");
  await expect(detail).toBeVisible();
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
  const editDetails = detail.getByRole("textbox", { name: "詳細", exact: true });
  await expect(editDetails).toHaveValue("公開前にスクリーンショットを確認する。");
  await expect(detail).toContainText("詳細は担当AIに共有されます。秘密情報は入力しないでください。");
  await expect(detail).not.toContainText("作業・レビューのルール");
  await expect(detail).not.toContainText("ルールは担当AIに共有されます");
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-edit-desktop-1280.png` });
  }

  await editDetails.fill("リリース前にスマホとPCの両方で確認する。");
  await detail.getByRole("button", { name: "保存" }).click();
  await expect(detail.locator("#project-edit-status")).toHaveText("変更を保存しました。");

  // Verify saved 詳細 syncs with project on_claim instructions API.
  const board = await (await page.request.get("/api/tasks/board")).json();
  const demoProject = board.projects.find((p: { name: string }) => p.name === "デモ案件");
  expect(demoProject).toBeTruthy();
  const instructions = await (
    await page.request.get(`/api/tasks/instructions?project_id=${encodeURIComponent(demoProject.id)}&hook=on_claim`)
  ).json();
  expect(instructions.instructions).toBe("リリース前にスマホとPCの両方で確認する。");

  // Mobile dark & light checks matching real usage.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", sky: "off" }));
  });
  await page.goto("/app#projects");
  await page.reload();
  await expect(page.locator("#mobile-sky")).toHaveAttribute("data-light", "night");
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-list-mobile-dark-390.png` });
  }
  await page.getByRole("link", { name: /デモ案件/ }).click();
  await expect(detail).toBeVisible();
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
  await expect(detail.getByRole("textbox", { name: "詳細", exact: true })).toHaveValue(
    "リリース前にスマホとPCの両方で確認する。",
  );
  await expect(detail).toContainText("詳細は担当AIに共有されます。秘密情報は入力しないでください。");
  const darkUploadBg = await detail.locator(".project-upload").evaluate((el) => getComputedStyle(el).backgroundColor);
  const darkRgb = darkUploadBg.match(/\d+/g)?.map(Number) ?? [];
  expect(darkRgb.length).toBeGreaterThanOrEqual(3);
  expect(darkRgb[0]).toBeLessThan(80);
  expect(darkRgb[1]).toBeLessThan(100);
  expect(darkRgb[2]).toBeLessThan(140);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-edit-mobile-dark-390.png` });
  }
  await page.getByRole("link", { name: "プロジェクト管理に戻る" }).click();
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);

  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light", sky: "off" }));
  });
  await page.reload();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-list-mobile-light-390.png` });
  }
  await page.getByRole("link", { name: /デモ案件/ }).click();
  await expect(detail).toBeVisible();
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-detail-edit-mobile-light-390.png` });
  }
});

test("アイコン設定済みプロジェクトの詳細画面で「アイコンを選ぶ」枠右端の×ボタンから削除でき、謎のボックスが出ない", async ({
  page,
  baseURL,
}) => {
  await loginByAPI(page.request, "project-edit-icon-box@example.test");
  const origin = new URL(baseURL!).origin;
  const png = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([32, 91, 218, 255], i);
  const iconDataUrl = "data:image/png;base64," + PNG.sync.write(png).toString("base64");
  const created = await page.request.post("/api/tasks/projects", {
    headers: { origin },
    data: {
      name: "アイコン付き案件",
      color: "#205bda",
      defaults: { icon: iconDataUrl, agentId: null, instructions: "デザイン確認用" },
    },
  });
  expect(created.ok()).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app#projects");
  await page.getByRole("link", { name: /アイコン付き案件/ }).click();
  const detail = page.locator("#project-detail");
  await expect(detail).toBeVisible();
  await expect(page.locator(".settings-slide-stage")).toHaveCount(0);

  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-edit-icon-mobile-light-390.png` });
  }

  const clearBtn = detail.getByRole("button", { name: "アイコンを削除" });
  await expect(clearBtn).toBeVisible();
  await expect(detail.locator('input[type="checkbox"][name="removeIcon"]')).toHaveCount(0);

  const layout = await detail.evaluate(() => {
    const upload = document.querySelector("#project-detail .project-upload");
    const pick = document.querySelector("#project-detail .project-upload-pick");
    const clear = document.querySelector("#project-detail .project-icon-clear");
    if (!upload || !pick || !clear) return null;
    const uploadRect = upload.getBoundingClientRect();
    const pickRect = pick.getBoundingClientRect();
    const clearRect = clear.getBoundingClientRect();
    return {
      uploadRect: {
        left: uploadRect.left,
        right: uploadRect.right,
        top: uploadRect.top,
        bottom: uploadRect.bottom,
      },
      pickRight: pickRect.right,
      clearRect: {
        left: clearRect.left,
        right: clearRect.right,
        top: clearRect.top,
        bottom: clearRect.bottom,
        width: clearRect.width,
        height: clearRect.height,
      },
    };
  });
  expect(layout).not.toBeNull();
  // ×ボタンは 44x44px 以上で、「アイコンを選ぶ」枠の右端に収まり、選択領域と重ならないこと
  expect(layout!.clearRect.width).toBeGreaterThanOrEqual(44);
  expect(layout!.clearRect.height).toBeGreaterThanOrEqual(44);
  expect(layout!.clearRect.left).toBeGreaterThanOrEqual(layout!.pickRight - 1);
  expect(layout!.clearRect.right).toBeLessThanOrEqual(layout!.uploadRect.right + 1);
  expect(layout!.clearRect.top).toBeGreaterThanOrEqual(layout!.uploadRect.top - 1);
  expect(layout!.clearRect.bottom).toBeLessThanOrEqual(layout!.uploadRect.bottom + 1);

  // ダークモードでも同様に崩れないことを確認
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", sky: "off" }));
  });
  await page.reload();
  await expect(detail).toBeVisible();
  await expect(clearBtn).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-edit-icon-mobile-dark-390.png` });
  }

  // PC 表示 (1280x820) でも崩れないことを確認し、×ボタン削除→プレビュー切替→保存を検証
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light", sky: "off" }));
  });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.reload();
  await expect(detail).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-edit-icon-desktop-1280.png` });
  }

  await expect(detail.locator(".project-upload .s-tile img")).toHaveCount(1);
  await clearBtn.click();
  await expect(detail.locator(".project-upload .s-tile img")).toHaveCount(0);
  await expect(clearBtn).toBeHidden();

  await detail.getByRole("button", { name: "保存" }).click();
  await expect(detail.locator("#project-edit-status")).toHaveText("変更を保存しました。");

  await page.reload();
  await expect(detail).toBeVisible();
  await expect(detail.locator(".project-upload .s-tile img")).toHaveCount(0);
  await expect(clearBtn).toBeHidden();
});


