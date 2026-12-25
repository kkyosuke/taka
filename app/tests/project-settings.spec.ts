import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";
import { login, loginByAPI } from "./task-client";
import { capture } from "./workflow";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.54" } });

test("短い画面でもプロジェクトを追加でき、長い名前のタグを編集できる", async ({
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
  const row = page.getByRole("button", { name: new RegExp(longName) });
  await expect(row).toBeVisible();

  await add.click();
  const editor = page.getByRole("dialog", { name: "プロジェクトを追加" });
  await editor.getByRole("textbox", { name: "プロジェクト名" }).fill("新しいタグ");
  await editor.getByRole("button", { name: "追加", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByRole("button", { name: /新しいタグ/ })).toBeVisible();

  await page.setViewportSize({ width: 1200, height: 380 });
  await expect(add).toBeInViewport({ ratio: 1 });
  expect(await row.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(
    await row.evaluate((el) => el.clientWidth),
  );
  await row.focus();
  await page.keyboard.press("Enter");
  const edit = page.getByRole("dialog", { name: "プロジェクトを編集" });
  const name = edit.getByRole("textbox", { name: "プロジェクト名" });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue(longName);
  await name.fill("更新済み");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit).toBeHidden();
  await expect(page.getByRole("button", { name: /更新済み/ })).toBeVisible();
});

test.describe("タッチ操作のプロジェクト管理", () => {
  test.use({ isMobile: true, hasTouch: true });

  test("編集を開くだけでは文字入力を開始せず、色の変更と名前の編集を選べる", async ({ page }) => {
    await loginByAPI(page.request, "project-focus@example.test");
    await page.goto("/app#projects");
    await page.getByRole("button", { name: "プロジェクトを追加" }).tap();
    const dialog = page.locator("#edit-setting");
    const name = dialog.getByRole("textbox", { name: "プロジェクト名" });
    await expect(dialog.getByRole("button", { name: "閉じる" })).toBeFocused();
    await expect(name).not.toBeFocused();
    await name.tap();
    await expect(name).toBeFocused();
    await name.fill("春の企画");
    await dialog.getByRole("button", { name: "追加", exact: true }).tap();
    const project = page.getByRole("button", { name: /春の企画/ });
    await expect(project).toBeVisible();
    // A subsequent blur would still briefly raise the software keyboard.
    await dialog.evaluate(el => {
      el.addEventListener("focusin", event => {
        if (event.target instanceof Element && event.target.matches("input[name=name],textarea"))
          el.setAttribute("data-text-focused", "");
      });
    });
    await project.click();
    await expect(name).toHaveValue("春の企画");
    await expect(dialog).not.toHaveAttribute("data-text-focused", "");
    const close = dialog.getByRole("button", { name: "閉じる" });
    await expect(close).toBeFocused();
    await capture(page, "project-edit-390");
    await dialog.getByRole("radio", { name: "緑", exact: true }).tap();
    await expect(dialog).not.toHaveAttribute("data-text-focused", "");
    await dialog.getByRole("button", { name: "保存" }).tap();
    await expect(dialog).toBeHidden();
    await page.setViewportSize({ width: 1024, height: 768 });
    await project.tap();
    await expect(close).toBeFocused();
    await expect(dialog).not.toHaveAttribute("data-text-focused", "");
    await close.tap();
    await page.setViewportSize({ width: 320, height: 600 });
    await project.tap();
    await expect(close).toBeFocused();
    await expect(dialog.getByRole("radio", { name: "緑", exact: true })).toBeChecked();
    await expect(dialog).not.toHaveAttribute("data-text-focused", "");
    await name.tap();
    await expect(name).toBeFocused();
    await name.fill("夏の企画");
    await dialog.getByRole("button", { name: "保存" }).tap();
    await expect(page.getByRole("button", { name: /夏の企画/ })).toBeVisible();
  });
});

test("狭い画面で色をキーボードで選択し、作成・編集後の色を維持する", async ({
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

  await page.getByRole("button", { name: /配色テスト/ }).click();
  const edit = page.getByRole("dialog", { name: "プロジェクトを編集" });
  await expect(edit.getByRole("radio", { name: "緑", exact: true })).toBeChecked();
  await edit.getByRole("radio", { name: "紫", exact: true }).check();
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit).toBeHidden();
  await page.reload();
  await page.getByRole("button", { name: /配色テスト/ }).click();
  await expect(edit.getByRole("radio", { name: "紫", exact: true })).toBeChecked();
  await edit.getByRole("button", { name: "閉じる" }).click();

  await page.getByRole("button", { name: /既存のタグ/ }).click();
  await expect(
    edit.getByLabel("その他の色"),
  ).toHaveValue("#123abc");
  await edit.getByRole("textbox", { name: "プロジェクト名" }).fill("既存色を維持");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit).toBeHidden();
  await page.reload();
  await page.getByRole("button", { name: /既存色を維持/ }).click();
  await expect(
    edit.getByLabel("その他の色"),
  ).toHaveValue("#123abc");
});

test("プロジェクト追加・編集モーダルは「詳細」と担当AI共有の注記を表示し、保存内容が引き継がれる", async ({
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
  await page.getByRole("button", { name: /デモ案件/ }).click();
  const edit = page.getByRole("dialog", { name: "プロジェクトを編集" });
  const editDetails = edit.getByRole("textbox", { name: "詳細", exact: true });
  await expect(editDetails).toHaveValue("公開前にスクリーンショットを確認する。");
  await expect(edit).toContainText("詳細は担当AIに共有されます。秘密情報は入力しないでください。");
  await expect(edit).not.toContainText("作業・レビューのルール");
  await expect(edit).not.toContainText("ルールは担当AIに共有されます");
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-edit-desktop-1280.png` });
  }

  await editDetails.fill("リリース前にスマホとPCの両方で確認する。");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit).toBeHidden();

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
  await page.reload();
  await page.getByRole("button", { name: /デモ案件/ }).click();
  await expect(edit).toBeVisible();
  await expect(edit.getByRole("textbox", { name: "詳細", exact: true })).toHaveValue(
    "リリース前にスマホとPCの両方で確認する。",
  );
  await expect(edit).toContainText("詳細は担当AIに共有されます。秘密情報は入力しないでください。");
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-edit-mobile-dark-390.png` });
  }
  await edit.getByRole("button", { name: "閉じる" }).click();

  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light", sky: "off" }));
  });
  await page.reload();
  await page.getByRole("button", { name: /デモ案件/ }).click();
  await expect(edit).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-edit-mobile-light-390.png` });
  }
});

test("アイコン設定済みプロジェクトの編集モーダルで「アイコンを選ぶ」枠右端の×ボタンから削除でき、謎のボックスが出ない", async ({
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
  await page.getByRole("button", { name: /アイコン付き案件/ }).click();
  const edit = page.getByRole("dialog", { name: "プロジェクトを編集" });
  await expect(edit).toBeVisible();

  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-edit-icon-mobile-light-390.png` });
  }

  const clearBtn = edit.getByRole("button", { name: "アイコンを削除" });
  await expect(clearBtn).toBeVisible();
  await expect(edit.locator('input[type="checkbox"][name="removeIcon"]')).toHaveCount(0);

  const layout = await edit.evaluate(() => {
    const upload = document.querySelector("#edit-setting .project-upload");
    const pick = document.querySelector("#edit-setting .project-upload-pick");
    const clear = document.querySelector("#edit-setting .project-icon-clear");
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
  await edit.getByRole("button", { name: "閉じる" }).click();
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "dark", sky: "off" }));
  });
  await page.reload();
  await page.getByRole("button", { name: /アイコン付き案件/ }).click();
  await expect(edit).toBeVisible();
  await expect(clearBtn).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-edit-icon-mobile-dark-390.png` });
  }
  await edit.getByRole("button", { name: "閉じる" }).click();

  // PC 表示 (1280x820) でも崩れないことを確認し、×ボタン削除→プレビュー切替→保存を検証
  await page.evaluate(() => {
    localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light", sky: "off" }));
  });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.reload();
  await page.getByRole("button", { name: /アイコン付き案件/ }).click();
  await expect(edit).toBeVisible();
  if (process.env.TAKA_EVIDENCE_DIR) {
    await page.screenshot({ path: `${process.env.TAKA_EVIDENCE_DIR}/project-edit-icon-desktop-1280.png` });
  }

  await expect(edit.locator(".project-upload .s-tile img")).toHaveCount(1);
  await clearBtn.click();
  await expect(edit.locator(".project-upload .s-tile img")).toHaveCount(0);
  await expect(clearBtn).toBeHidden();

  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit).toBeHidden();

  await page.reload();
  await page.getByRole("button", { name: /アイコン付き案件/ }).click();
  await expect(edit).toBeVisible();
  await expect(edit.locator(".project-upload .s-tile img")).toHaveCount(0);
  await expect(clearBtn).toBeHidden();
});

