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
