import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { PNG } from "pngjs";

test("プロジェクトのアイコンと既定担当を保存し、依頼で解除できる", async ({page}) => {
  const {agent} = await setup(page,"workflow-project-options");
  await page.goto("/#projects");
  await page.reload();
  await page.getByRole("button",{name:"プロジェクトを追加"}).click();
  const modal = page.locator("#edit-setting");
  await modal.locator("[name=name]").fill("週末のイベント");
  await modal.locator("[name=defaultAgent]").selectOption(agent.id);
  await modal.locator("[name=repository]").fill("team/events");
  await modal.locator("textarea").fill("公開前にプレビューを共有");
  await capture(page,"project");
  const png = new PNG({width:8,height:8});
  png.data.fill(255);
  await modal.locator("[name=icon]").setInputFiles({name:"star.png",mimeType:"image/png",buffer:PNG.sync.write(png)});
  await modal.locator("[type=submit]").click();
  await expect(page.locator(".s-project-list img")).toBeVisible();
  await page.locator("#mobile-new-request").click();
  await page.locator('[data-request-mode="detailed"]').click();
  await page.locator("#create-editor [name=projectId]").selectOption({label:"週末のイベント"});
  const select = page.locator("#create-editor [name=assignedAgentId]");
  await expect(select).toHaveValue(agent.id);
  await select.selectOption("");
  await expect(select).toHaveValue("");
});
