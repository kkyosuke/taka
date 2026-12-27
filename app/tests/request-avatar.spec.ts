import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";
import { seedDisplay } from "./contrast";
import { localOrigin, loginByAPI } from "./task-client";
import { capture, fetchUnconditional } from "./workflow";

test.use({hasTouch:true});
// Creating the last request can leave a board refresh in fetchUnconditional.
// Finish the handler before Playwright closes the page and starts the next spec.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

test("作成の担当候補と選択欄で同じアイコンを表示する（320 / 390 / 1280px）", async ({page}) => {
  await page.emulateMedia({reducedMotion:"reduce"});
  await loginByAPI(page.request, `request-avatar-${test.info().repeatEachIndex}@example.test`);
  const headers = {origin:localOrigin()};
  const agent = await page.request.post("/api/tasks/agents",{headers,data:{name:"ChatGPT"}});
  expect(agent.ok()).toBe(true);
  const {id} = await agent.json();
  // Include extra local display fixtures without issuing API keys or changing a plan.
  await page.route("**/api/tasks/board",async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    const extra = ["Gemini","Grok Bot","調査と検証を担当する長い名前のエージェント"].map((name,i)=>({
      ...data.agents[0],name,id:"display-only-"+i,
    }));
    await route.fulfill({response,json:{...data,agents:[...data.agents,...extra]}});
  });
  // 390px は個人アイコンを保存するため最後に検証する。
  for (const width of [320,1280,390] as const) {
    await page.setViewportSize({width,height:844});
    await seedDisplay(page, width === 320 ? {theme:"dark",textSize:"largest"} : {theme:"light"});
    if (width === 390) {
      await page.goto("/app#account");
      await page.getByLabel("プロフィールを編集").click();
      const region = page.getByRole("region",{name:"個人のアイコン"});
      const image = new PNG({width:4,height:4});
      image.data.fill(255);
      for (let i=0;i<16;i++) image.data.set(i%3 ? [14,138,140] : [255,210,100],i*4);
      await region.locator("input[type=file]").setInputFiles({name:"pattern.png",mimeType:"image/png",buffer:PNG.sync.write(image)});
      await region.getByRole("button",{name:"アイコンを保存"}).click();
      await expect(page.locator("#profile .initials img")).toHaveJSProperty("naturalWidth",128);
    }
    await page.goto("/app?avatar-test=" + width + "#tasks");
    const mobile = width < 800;
    if (mobile) await page.locator('nav a[href="#create"]').tap();
    else await page.getByRole("button",{name:"依頼する",exact:true}).click();
    const form = page.locator(mobile ? "#create-editor" : "#request-editor");
    const control = form.getByRole("combobox",{name:"担当"});
    await expect(control).toHaveAccessibleDescription("指定しない");
    await control.evaluate(el=>el.scrollIntoView({block:"center"}));
    await control.press("Enter");
    const list = form.getByRole("listbox");
    const option = (name:string) => list.getByRole("option",{name,exact:true});
    await expect(list.getByRole("option",{name:/指定しない/}).locator("svg")).toBeVisible();
    await expect(option("ChatGPT").locator(".agent")).toHaveAttribute("data-agent-icon","chatgpt",{timeout:2500});
    await expect(option("ChatGPT").locator(".agent svg")).toBeVisible();
    await expect(option("Gemini").locator(".agent")).toHaveAttribute("data-agent-icon","gemini");
    await expect(option("Gemini").locator(".agent svg")).toBeVisible();
    await expect(option("Grok Bot").locator(".agent")).toHaveAttribute("data-agent-icon","grok");
    await expect(option("Grok Bot").locator(".agent svg")).toBeVisible();
    await expect(list.getByRole("option",{name:/調査と検証/}).locator(".agent")).toHaveText("調");
    await capture(page,"options-"+width);
    await control.press("End");
    await control.press("Enter");
    await expect(control).toHaveAccessibleDescription("自分");
    if (width === 390) {
      await expect(control.locator("img")).toHaveJSProperty("naturalWidth",128);
      await control.locator("img").dispatchEvent("error");
      await expect(control.locator("img")).toHaveCount(0);
    }
    await expect(control.locator(".agent")).toHaveText("自");
    await control.press("Enter");
    await control.press("ArrowUp");
    await control.press("Enter");
    await expect(control.locator(".agent")).toHaveText("調");
    await expect(control).toHaveAccessibleDescription(/調査と検証/);
    await capture(page,"long-"+width);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await control.tap();
    await option("ChatGPT").tap();
    await expect(control.locator(".agent")).toHaveAttribute("data-agent-icon","chatgpt");
    await expect(control.locator(".agent svg")).toBeVisible();
    await expect(control).toHaveAccessibleDescription("ChatGPT");
    await expect(control).toHaveAttribute("data-value",id);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await capture(page,"assignee-"+width);
    await form.getByLabel("タイトル").fill("表示を確認 " + width);
    const created = page.waitForResponse(res=>res.url().endsWith("/api/tasks/requests") && res.request().method()==="POST");
    await form.getByRole("button",{name:"依頼を登録"}).click();
    const response = await created;
    expect(response.request().postDataJSON()).toMatchObject({assignedAgentId:id});
    expect(response.ok()).toBe(true);
  }
});
