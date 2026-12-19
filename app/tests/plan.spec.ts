import { expect, test } from "@playwright/test";
import { agentClient, authenticate, confirmPolicies, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.214" } });

test("未ログイン時は表示せず、同意済みアカウントが現在のプランを確認できる", async ({ page }) => {
  await page.goto("/account");
  await expect(page).toHaveURL(/\/login$/);
  const heading = page.getByRole("heading", { name: "ボードのプラン" });
  await expect(heading).toHaveCount(0);

  await authenticate(page, "storage-plan@example.test");
  await expect(heading).toHaveCount(0);
  await confirmPolicies(page);
  const plan = page.getByRole("region", { name: "ボードのプラン" });
  await expect(plan.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(plan.getByText("保存容量の上限：未設定", { exact: true })).toBeVisible();
  await expect(plan.getByRole("button")).toHaveCount(0);
  await expect(plan.getByRole("link")).toHaveCount(0);

  await page.getByRole("link", { name: "Todo を開く" }).click();
  const { token } = await registerAgent(page, "storage plan test");
  expect((await agentClient(page, token)("")).tasks).toEqual([]);

  await page.setViewportSize({ width: 1200, height: 800 });
  await page.getByRole("button", { name: "設定" }).click();
  await page.getByRole("link", { name: "アカウント設定" }).click();
  const group = page.locator("#account-controls details").filter({ hasText: "ボードのプラン" });
  await group.locator("summary").click();
  await expect(group.getByText("現在のプラン：無料", { exact: true })).toBeVisible();
  await expect(group.getByText("保存容量の上限：未設定", { exact: true })).toBeVisible();
  await expect(group.getByRole("button")).toHaveCount(0);
  await expect(group.getByRole("link")).toHaveCount(0);
});
