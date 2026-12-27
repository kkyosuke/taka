import { chooseOption } from "./board-choice";
import { expect, test } from "@playwright/test";
import { agentClient, loginByAPI, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.181" } });

test("処理中の重複を代表とまとめ、両側から詳細を開いて解除できる", async ({ page }) => {
  await loginByAPI(page.request, "duplicates@example.test");
  const agent = await registerAgent(page, "対応AI");
  const api = agentClient(page, agent.token);
  const representative = await api("", { title: "販売前に集計する" }, 201);
  const member = await api("", { title: "同じ集計に対応中" }, 201);
  await api("/" + member.id + "/claim", { assignedOnly: false });
  const before = await api("/" + member.id);
  const detailPath = "/app#tasks/" + member.id;
  await page.goto(detailPath);
  const detail = page.locator("#w02");
  const action = detail.getByRole("button", { name: "同じ作業のタスクをまとめる" });
  const picker = page.getByRole("dialog", { name: "代表タスクを選ぶ" });
  const query = picker.getByRole("searchbox", { name: "タスク名・番号で検索" });
  const target = picker.locator("#duplicate-target");
  const submit = picker.getByRole("button", { name: "まとめる", exact: true });
  const open = async (narrow = false) => {
    await action.focus();
    await page.keyboard.press("Enter");
    if (narrow) {
      await expect(picker.getByRole("heading")).toBeFocused();
      await expect(query).not.toBeFocused();
      await page.keyboard.press("Tab");
    }
    await expect(query).toBeFocused();
  };
  await page.setViewportSize({ width: 320, height: 820 });
  await action.focus();
  await page.keyboard.press("Enter");
  await expect(picker.getByRole("heading")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  const dismiss = picker.getByRole("button", { name: "閉じる", exact: true });
  await expect(dismiss).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);
  await expect(action).toBeFocused();
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    await open(width === 320);
    await expect(query).toHaveAttribute("placeholder", "タスク名の一部、または #123");
    await expect(query).toHaveCSS("border-top-width", "1px");
    await expect(query).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(query).not.toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(query).toHaveCSS("outline-style", "solid");
    await expect(query).toHaveCSS("outline-width", "2px");
    const bounds = (await query.boundingBox())!;
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);

    await query.fill("該当しないタスク");
    await expect(target.locator("option")).toHaveCount(1);
    await expect(submit).toBeDisabled();
    await query.fill("販売前");
    await chooseOption(target, representative.id);
    await expect(submit).toBeEnabled();
    await picker.getByRole("button", { name: "キャンセル" }).click();
    await expect(picker).toHaveCount(0);
    await expect(action).toBeFocused();
    expect(await api("/" + member.id)).toEqual(before);
  }
  await open();
  await query.fill("販売前");
  await chooseOption(target, representative.id);
  await submit.click();
  await expect(picker).toHaveCount(0);
  const primaryLink = detail.getByRole("link", { name: /販売前に集計する/ });
  await expect(primaryLink).toBeVisible();
  await expect(primaryLink).toContainText("代表タスク");
  await expect(detail.locator(".task-duplicates .detail-utility-count")).toHaveText("1件");
  expect(await api("/" + member.id)).toEqual(before);
  await primaryLink.click();
  await expect(detail.getByRole("heading", { name: "販売前に集計する" })).toBeVisible();
  const memberLink = detail.getByRole("link", { name: /同じ集計に対応中/ });
  await expect(memberLink).toBeVisible();
  await expect(detail.locator(".task-duplicates .detail-utility-count")).toHaveText("1件");
  await memberLink.click();
  await expect(detail.getByRole("button", { name: "まとめを解除" })).toBeVisible();
  await detail.getByRole("button", { name: "まとめを解除" }).click();
  await expect(action).toBeVisible();
  await expect(primaryLink).toHaveCount(0);
  await expect(detail.locator(".task-duplicates .detail-utility-count")).toHaveText("0件");
  expect(await api("/" + member.id)).toEqual(before);
  await page.goto("/app#tasks");
  await expect(page.getByRole("link", { name: /同じ集計に対応中/ }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /販売前に集計する/ }).filter({ visible: true })).toBeVisible();
});
