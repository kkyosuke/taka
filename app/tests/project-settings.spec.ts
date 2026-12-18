import { expect, test } from "@playwright/test";
import { login } from "./task-client";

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
  await expect(name).toHaveValue(longName);
  await name.fill("更新済み");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit).toBeHidden();
  await expect(page.getByRole("button", { name: /更新済み/ })).toBeVisible();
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
  await expect(radios).toHaveCount(18);
  await create.getByRole("textbox", { name: "プロジェクト名" }).fill("配色テスト");
  await page.keyboard.press("Tab");
  const blue = palette.getByRole("radio", { name: "青", exact: true });
  await expect(blue).toBeFocused();
  await expect(blue).toBeChecked();
  await expect(blue).toHaveCSS("outline-style", "solid");
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  const lightBlue = palette.getByRole("radio", { name: "水色", exact: true });
  await expect(lightBlue).toBeFocused();
  await expect(lightBlue).toBeChecked();
  const bounds = await radios.evaluateAll((inputs) =>
    inputs.map((input) => {
      const { left, right, top } = input.getBoundingClientRect();
      return { left, right, top };
    }),
  );
  const dialog = (await create.boundingBox())!;
  expect(new Set(bounds.map(({ top }) => top)).size).toBeGreaterThan(1);
  for (const { left, right } of bounds) {
    expect(left).toBeGreaterThan(dialog.x);
    expect(right).toBeLessThan(dialog.x + dialog.width);
  }
  await create.getByRole("button", { name: "追加", exact: true }).click();
  await expect(create).toBeHidden();
  await page.reload();

  await page.getByRole("button", { name: /配色テスト/ }).click();
  const edit = page.getByRole("dialog", { name: "プロジェクトを編集" });
  await expect(edit.getByRole("radio", { name: "水色", exact: true })).toBeChecked();
  await edit.getByRole("radio", { name: "赤", exact: true }).check();
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit).toBeHidden();
  await page.reload();
  await page.getByRole("button", { name: /配色テスト/ }).click();
  await expect(edit.getByRole("radio", { name: "赤", exact: true })).toBeChecked();
  await edit.getByRole("button", { name: "閉じる" }).click();

  await page.getByRole("button", { name: /既存のタグ/ }).click();
  await expect(
    edit.getByRole("radio", { name: "現在の色 (#123abc)", exact: true }),
  ).toBeChecked();
  await edit.getByRole("textbox", { name: "プロジェクト名" }).fill("既存色を維持");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit).toBeHidden();
  await page.reload();
  await page.getByRole("button", { name: /既存色を維持/ }).click();
  await expect(
    edit.getByRole("radio", { name: "現在の色 (#123abc)", exact: true }),
  ).toBeChecked();
});
