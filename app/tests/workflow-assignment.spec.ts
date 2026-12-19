import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";

test("ざっくり依頼で明示した担当だけが受け取る", async ({page}) => {
  const {agent, api} = await setup(page, "assignment-choice");
  await page.reload();
  await page.locator("#mobile-new-request").click();
  const form = page.locator("#create-editor");
  await form.locator("[name=quickText]").fill("公開前のリンク確認");
  const toggle = form.getByRole("switch", { name: "自動で割り振る" });
  await toggle.check();
  await form.locator("[name=assignedAgentId]").selectOption(agent.id);
  await expect(toggle).toBeDisabled();
  await expect(toggle).not.toBeChecked();
  await capture(page, "assignment");
  await form.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/#tasks\//);
  expect((await api("?assigned_only=true")).tasks[0].assignedAgentId).toBe(agent.id);
});
