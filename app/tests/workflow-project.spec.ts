import { chooseOption } from "./board-choice";
import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
import { PNG } from "pngjs";

test("プロジェクトのアイコンと既定担当を保存し、依頼で解除できる", async ({page}) => {
  const {agent} = await setup(page,"workflow-project-options");
  await page.goto("/app#projects");
  const board = Promise.withResolvers<void>();
  await page.route("**/api/tasks/board",async route => {
    await board.promise;
    await route.continue();
  });
  await page.reload();
  const add = page.getByRole("button",{name:"プロジェクトを追加"});
  try {
    await expect(add).toBeDisabled();
    await expect(page.getByRole("heading", {name:"プロジェクト管理", exact:true})).toBeVisible();
    const pending = page.locator('#settings-content [data-settings-pending="list"]');
    await expect(pending).toBeVisible();
    await expect(pending.getByRole("status")).toHaveText("プロジェクトを取得しています");
    await expect(pending.locator('[aria-busy="true"]')).toBeVisible();
    await expect(pending.locator(".settings-placeholder-line")).toHaveCount(2);
  } finally {
    board.resolve();
  }
  await add.click();
  await page.unrouteAll({behavior:"wait"});
  const modal = page.locator("#edit-setting");
  await modal.locator("[name=name]").fill("週末のイベント");
  await chooseOption(modal.locator("[name=defaultAgent]"), agent.id);
  await expect(modal.locator("[name=repository]")).toHaveCount(0);
  await modal.locator("[name=customColor]").fill("#dc2570");
  await expect(modal.getByRole("radio",{checked:true})).toHaveCount(0);
  await modal.locator("textarea").fill("公開前にプレビューを共有");
  await capture(page,"project");
  const png = new PNG({width:8,height:8});
  for(let i=0;i<png.data.length;i+=4) png.data.set([22,142,117,255],i);
  await modal.locator("[name=icon]").setInputFiles({name:"star.png",mimeType:"image/png",buffer:PNG.sync.write(png)});
  await modal.locator("[type=submit]").click();
  await expect(page.locator(".s-project-list img")).toBeVisible();
  await expect(page.locator(".s-project-list img")).toHaveJSProperty("naturalWidth",64);
  await page.locator("#mobile-new-request").click();
  await chooseOption(page.locator("#create-editor [name=projectId]"), {label:"週末のイベント"});
  const project = page.locator("#create-editor").getByRole("combobox", { name:"プロジェクト" });
  await expect(project.locator("img")).toHaveJSProperty("naturalWidth",64);
  await expect(project).toHaveText("週末のイベント");
  await project.click();
  await expect(page.getByRole("option",{name:"週末のイベント"}).locator("img")).toBeVisible();
  await capture(page,"create-project");
  await project.press("Escape");
  const select = page.locator("#create-editor [name=assignedAgentId]");
  await expect(select).toHaveValue(agent.id);
  await chooseOption(select, "");
  await expect(select).toHaveValue("");
  await page.getByRole("link", { name: "タスク一覧" }).click();
  await page.goBack();
  await expect(page.locator("#create-editor").getByRole("combobox",{name:"担当 AI"})).toBeVisible();
  await expect(select).toHaveValue("");
});
