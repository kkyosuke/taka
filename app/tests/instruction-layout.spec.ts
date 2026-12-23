import { expect, test } from "@playwright/test";
import { capture } from "./workflow";
import { login } from "./task-client";

test.use({hasTouch:true});
for (const width of [320,390,1280]) test("指示の相談は明示送信まで下書きに留める " + width, async ({page}) => {
  await page.setViewportSize({width,height:844});
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page, "layout-rules-" + width + "@example.test");
  const headers = {origin:new URL(page.url()).origin};
  const project = await (await page.request.post("/api/tasks/projects", {
    headers, data:{name:"読書アプリ",color:"#2555dd"},
  })).json();
  const {boardId} = await (await page.request.get("/api/tasks/instructions")).json();
  const secret = "進捗は結論から、短く報告してください。";
  expect((await page.request.patch("/api/tasks/instructions", {
    headers, data:{boardId, version:0, instructions:secret,project_id:project.id},
  })).ok()).toBe(true);
  await page.evaluate(night => localStorage.setItem("taka.display.v1", JSON.stringify(
    night ? {theme:"dark", textSize:"largest"} : {theme:"light"})), width === 320);
  const sent: Record<string,unknown>[] = [];
  await page.route("**/api/tasks/ask", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({status:503,json:{error:"テスト"}});
  });
  await page.route("**/api/tasks/board", async route => {
    const response = await route.fetch();
    await route.fulfill({response,json:{...await response.json(),hayateUsesGemini:true}});
  });
  const writes: string[] = [];
  page.on("request", req => {
    if (req.url().includes("/api/tasks/instructions") && req.method() !== "GET") writes.push(req.method());
  });
  await page.goto("/app?rule-layout#tasks");
  await page.locator("#profile").click();
  await page.locator("#settings-menu").getByRole("link",{name:"AIへの指示"}).click();
  const rules = page.locator("#board-instructions");
  const field = rules.getByRole("textbox");
  const consult = rules.getByRole("button",{name:"ハヤテに相談"});
  const scope = rules.getByRole("combobox");
  const dialog = page.locator(".hayate-ask[open]");
  const message = dialog.getByRole("textbox");
  await expect(field).toBeEnabled();
  await expect(field).toHaveJSProperty("readOnly",true,{timeout:2500});
  await expect(rules.getByRole("button",{name:/保存|元に戻す/})).toHaveCount(0);
  await consult.press("Enter");
  await expect(message).toHaveValue(/ボード全体.*v1/);
  await expect(message).not.toBeFocused();
  await message.fill("残したい下書き");
  await page.keyboard.press("Escape");
  const discard = dialog.locator(".draft-discard[open]");
  await discard.getByRole("button",{name:"編集に戻る"}).click();
  await expect(message).toHaveValue("残したい下書き");
  await page.keyboard.press("Escape");
  await discard.getByText("破棄して閉じる").click();
  await expect(consult).toBeFocused();
  await scope.click();
  await rules.getByRole("option",{name:"読書アプリ"}).click();
  await expect(field).toHaveValue(secret);
  await expect(field).not.toBeFocused();
  await capture(page,"rules-"+width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (width <= 800) {
    const gap = async () => (await page.locator("nav").boundingBox())!.y - await consult.evaluate(el=>el.getBoundingClientRect().bottom);
    expect(await gap()).toBeGreaterThanOrEqual(34);
    expect(await gap()).toBeLessThanOrEqual(52);
    if (width === 390) await page.setViewportSize({width,height:520});
    await consult.evaluate(el=>el.scrollIntoView({block:"center"}));
    await expect.poll(gap).toBeGreaterThanOrEqual(32);
    await consult.tap();
  } else await consult.press("Enter");
  await expect(message).toHaveValue(/プロジェクト.*v1/);
  await expect(message).not.toBeFocused();
  await expect(dialog.locator(".ask-project-name")).toHaveText("読書アプリ");
  expect(await message.inputValue()).not.toContain(secret);
  await capture(page,"consult-"+width);
  expect(sent).toHaveLength(0);
  await message.fill("案をください");
  await message.press("Control+Enter");
  await expect.poll(()=>sent.length).toBe(1);
  expect(sent[0]).toMatchObject({question:"案をください",projectId:project.id,boardId});
  expect(JSON.stringify(sent)).not.toContain(secret);
  if (width === 390) {
    await page.route("**/api/tasks/board", async route => {
      const response = await route.fetch();
      await route.fulfill({response,json:{...await response.json(),boardId:"other",projects:[]}});
    });
    await page.route("**/api/tasks/instructions*", route => route.fulfill({
      json:{boardId:"other",instructions:"新しいボード",version:7},
    }));
    await page.evaluate(() => (window as unknown as {takaBoard:{sync(force:boolean):Promise<void>}}).takaBoard.sync(true));
    await expect(dialog).toHaveCount(0);
    await expect(field).toHaveValue("新しいボード");
    await expect(scope).toHaveAccessibleDescription("ボード全体");
    await consult.click();
    await expect(message).toHaveValue(/ボード全体.*v7/);
    expect(sent).toHaveLength(1);
  }
  expect(writes).toEqual([]);
});
