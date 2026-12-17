import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.use({ viewport: { width: 1366, height: 930 } });

test("運営者専用の PC デモでユーザー管理・お知らせ・権限変更を試す", async ({
  page,
}) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login$/);
  const email = "operator@example.test";
  await page.getByLabel("メールアドレス").fill(email);
  await page.getByRole("button", { name: "確認コードを送信" }).click();
  await expect(page.getByLabel("確認コード")).toBeVisible();
  const [recipient, code] = (
    await readFile(process.env.TAKA_TEST_DIR + "/last-email.txt", "utf8")
  ).split("\n");
  expect(recipient).toBe(email);
  await page.getByLabel("確認コード").fill(code);
  await page.getByRole("button", { name: "確認して続ける" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await page.goto("/admin");
  const goto = (name: string) =>
    page.getByRole("navigation").getByRole("link", { name }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await expect(
    page.getByRole("heading", { name: "ダッシュボード" }),
  ).toBeVisible();
  await button("過去7日").click();
  await button("タスク数").click();
  await expect(page.getByRole("img", { name: /タスク数の推移/ })).toBeVisible();
  await goto("ユーザー管理");
  await page.getByRole("searchbox").fill("U-11284");
  await button("詳細").click();
  await button("利用を停止").click();
  await page.getByLabel("停止理由").fill("運営確認");
  await button("停止する").click();
  await expect(page.locator("tbody")).toContainText("利用停止");
  await button("詳細").click();
  await button("停止を解除").click();
  await button("解除する").click();
  await expect(page.locator("tbody")).toContainText("利用中");
  await goto("お知らせ管理");
  await button("お知らせを作成").click();
  await page.getByLabel("タイトル").fill("テスト告知");
  await page.getByLabel("本文").fill("新機能のお知らせ");
  await button("公開する").click();
  await expect(
    page.getByRole("row").filter({ hasText: "テスト告知" }),
  ).toContainText("公開中");
  await goto("運営者管理");
  await button("運営者を追加").click();
  await page.getByLabel("名前").fill("新規管理者");
  await page.getByLabel("メールアドレス").fill("new@example.test");
  await page.getByLabel("権限").selectOption({ label: "管理者" });
  await button("追加する").click();
  await goto("システムログ");
  await button("監査ログ").click();
  await expect(page.locator("tbody")).toContainText("運営者を追加");
  await expect(page.locator("tbody")).toContainText("ユーザーの利用を停止");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "システムログ" }),
  ).toBeVisible();
  await expect(page.locator("tbody")).not.toContainText("運営者を追加");
});
