import { chooseOption } from "./board-choice";
import { stubHayate } from "./hayate-provider";
import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { openHayate, proposeQuick } from "./hayate-quick";

test.beforeEach(async ({page}) => { await stubHayate(page); });

test("ざっくり依頼に詳細の担当を混ぜず、詳細の下書きと担当指定を維持する", async ({page}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const {agent, api} = await setup(page, "assignment-choice");
  await page.goto("/account");
  const routing = page.getByRole("switch", {name: "ハヤテに自動で割り振ってもらう"});
  await expect(routing).toBeEnabled();
  await routing.check();
  await page.goto("/app#tasks");
  const add = page.locator("#mobile-new-request");
  await add.click();
  const form = page.locator("#create-editor");
  const assignee = form.locator("[name=assignedAgentId]");
  const submit = form.locator("button[type=submit]");
  const title = form.getByLabel("タイトル");
  await title.fill("公開前のリンク確認");
  await chooseOption(assignee, agent.id);
  const hayate = await openHayate(page, false);
  await proposeQuick(hayate, "スマホの検索欄を改善したい");
  await capture(page, "text-only");
  const saved = page.waitForResponse(r => r.url().endsWith("/api/tasks/requests") && r.request().method() === "POST");
  await hayate.getByRole("button", { name: "タスクを作成", exact: true }).click();
  const response = await saved;
  expect(response.request().postDataJSON()).not.toHaveProperty("assignedAgentId");
  expect(response.request().postDataJSON()).toHaveProperty("autoAssign", true);
  expect(await response.json()).toMatchObject({ hayate: "classifying", assignedAgentId: null });
  await hayate.getByRole("button", { name: "閉じる" }).click();
  await expect(page).toHaveURL(/#create$/);
  await expect(title).toHaveValue("公開前のリンク確認");
  await expect(assignee).toHaveValue(agent.id);
  await form.getByRole("combobox",{name:"担当 AI"}).scrollIntoViewIfNeeded();
  await capture(page, "assignment");
  const detailedSaved = page.waitForResponse(r => r.url().endsWith("/api/tasks/requests") && r.request().method() === "POST");
  await submit.click();
  expect((await detailedSaved).request().postDataJSON()).not.toHaveProperty("autoAssign");
  await expect(page).toHaveURL(/#tasks\//);
  expect((await api("?assigned_only=true")).tasks).toMatchObject([
    { title: "公開前のリンク確認", assignedAgentId: agent.id },
  ]);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto("/app#tasks");
  await page.getByRole("button", { name: "依頼する", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "AI にタスクを依頼" });
  const desktopAssignee = dialog.getByRole("combobox", { name: /担当 AI/ });
  await chooseOption(desktopAssignee, agent.id);
  await expect(desktopAssignee).toHaveAttribute("data-value", agent.id);
  await capture(page, "assignment-desktop");
});
