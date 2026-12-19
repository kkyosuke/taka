import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";

test("ざっくり依頼に詳細の担当を混ぜず、詳細の下書きと担当指定を維持する", async ({page}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const {agent, api} = await setup(page, "assignment-choice");
  await page.reload();
  const add = page.locator("#mobile-new-request");
  await add.click();
  const form = page.locator("#create-editor");
  const assignee = form.locator("[name=assignedAgentId]");
  const detailed = form.getByRole("button", { name: "詳細作成に切り替える" });
  const submit = form.locator("button[type=submit]");
  const title = form.getByLabel("タイトル");
  await detailed.click();
  await title.fill("公開前のリンク確認");
  await assignee.selectOption(agent.id);
  await form.getByRole("button", { name: "ざっくり依頼に切り替える" }).click();
  await expect(assignee).toBeHidden();
  await expect(assignee).toBeDisabled();
  await form.getByLabel("やりたいこと").fill("スマホの検索欄を使いやすくしたい");
  await capture(page, "text-only");
  const saved = page.waitForResponse(r => r.url().endsWith("/api/tasks/requests") && r.request().method() === "POST");
  await submit.click();
  const response = await saved;
  expect(response.request().postDataJSON()).not.toHaveProperty("assignedAgentId");
  expect(await response.json()).toMatchObject({ hayate: "classifying", assignedAgentId: null });
  await expect(page).toHaveURL(/#tasks\//);
  await add.click();
  await detailed.click();
  await expect(title).toHaveValue("公開前のリンク確認");
  await expect(assignee).toHaveValue(agent.id);
  await assignee.scrollIntoViewIfNeeded();
  await capture(page, "assignment");
  await submit.click();
  await expect(page).toHaveURL(/#tasks\//);
  expect((await api("?assigned_only=true")).tasks).toMatchObject([
    { title: "公開前のリンク確認", assignedAgentId: agent.id },
  ]);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto("/#tasks");
  await page.getByRole("button", { name: "依頼する", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "AI にタスクを依頼" });
  const desktopAssignee = dialog.getByRole("combobox", { name: /担当 AI/ });
  await desktopAssignee.selectOption(agent.id);
  await expect(desktopAssignee).toHaveValue(agent.id);
  await capture(page, "assignment-desktop");
});
