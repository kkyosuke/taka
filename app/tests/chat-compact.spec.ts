import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";
import { openHayate, proposeQuick } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";
import { readable } from "./contrast";
import { PNG } from "pngjs";

test.use({hasTouch:true});
for (const width of [320,390,1280]) test("画像枠と作成中の相棒 "+width, async ({page}) => {
  const dark = width===320;
  await page.setViewportSize({width,height:dark ? 600 : 844});
  await page.emulateMedia({reducedMotion:dark ? "reduce" : "no-preference"});
  await setup(page,"compact-chat-"+width);
  await page.addInitScript(night=>localStorage.setItem("taka.display.v1",JSON.stringify(night ?
    {theme:"dark",textSize:"largest",companion:"nagi"} : {theme:"light"})),dark);
  await stubHayate(page);
  await page.goto("/?compact-chat#todo");
  const name = dark ? "ナギ" : "ハヤテ";
  const chat = await openHayate(page,width!==1280,name);
  const info = chat.getByLabel("送信データについて");
  await info.click();
  const panel = chat.locator(".ask-data-info-panel");
  await expect(panel).toBeVisible();
  await capture(page,"info-"+width);
  await readable(panel.locator("p"));
  if (dark) await readable(info);
  await info.click();
  const field = chat.getByRole("textbox");
  const form = chat.locator("form");
  const pick = chat.getByRole("button",{name:"ファイルを添付",exact:true});
  const positions = () => form.evaluate(el=>[el,...el.querySelectorAll(".hayate-attach-button,.voice-button,[type=submit]")].map(node=>{
    const {x,y,width,height}=node.getBoundingClientRect();
    return [x,y,width,height].map(Math.round);
  }));
  const png = new PNG({width:32,height:32});
  for (let i=0;i<png.data.length;i+=4) png.data.set([38,120,209,255],i);
  for (const stage of ["初回","会話中"]) {
    if (stage==="会話中") {
      await field.fill("こんにちは");
      await field.press("Enter");
      await expect(chat.locator(".hayate-answer")).toContainText("こんにちは");
      await expect.poll(()=>chat.evaluate(el=>el.getAnimations({subtree:true}).filter(a=>a.id.startsWith("hayate-chat-") && a.playState==="running").length)).toBe(0);
    }
    await field.fill("週末のお知らせを準備");
    const before=await positions();
    const files = chat.locator(".hayate-attach-list li");
    let firstWidth;
    for (let n=1;n<=3;n++) {
      const [chooser]=await Promise.all([page.waitForEvent("filechooser"),pick.click()]);
      await chooser.setFiles({name:"資料-"+n+".png",mimeType:"image/png",buffer:PNG.sync.write(png)});
      await expect(files.nth(n-1).locator(".hayate-mark-button")).toBeEnabled();
      firstWidth ??= (await files.first().boundingBox())!.width;
      expect((await files.first().boundingBox())!.width).toBe(firstWidth);
      expect(await positions()).toEqual(before);
      await expect(field).not.toBeFocused();
    }
    await capture(page,(stage==="初回"?"files-":"chat-")+width);
    for(let n=3;n>0;n--) {
      const remove=files.last().getByRole("button",{name:/添付から外す/});
      expect((await remove.boundingBox())!.width).toBeGreaterThanOrEqual(44);
      await remove.click();
      await expect(files).toHaveCount(n-1);
      expect(await positions()).toEqual(before);
      await expect(field).not.toBeFocused();
    }
    await expect(field).toHaveValue("週末のお知らせを準備");
  }
  let posts=0;
  const gate=Promise.withResolvers<void>();
  await page.route("**/api/tasks/requests",async route=>{
    if (++posts===1) {
      await gate.promise;
      return route.abort();
    }
    await route.continue();
  });
  await proposeQuick(chat,"来週の案内を準備したい");
  const modal=chat.getByRole("dialog",{name:"タスク案の確認"});
  const create=modal.getByRole("button",{name:"タスクを作成",exact:true});
  const loading=modal.locator(".hayate-thinking");
  try {
    await create.click();
    await expect(loading).toBeVisible();
    await expect(loading).toContainText(name);
    await expect(loading.locator("img")).toHaveAttribute("src", dark ? "/brand/nagi.svg" : "/brand/mascot.svg");
    await expect(create).toBeDisabled();
    await create.dispatchEvent("click");
    await expect.poll(()=>posts).toBe(1);
    await expect(loading.locator(".thinking-dots i").first()).toHaveCSS("animation-name",dark ? "none" : "hayate-thinking-dot");
    expect(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await capture(page,"saving-"+width);
  } finally { gate.resolve(); }
  await expect(modal.getByRole("status")).toContainText("通信に失敗");
  await expect(loading).toHaveCount(0);
  await expect(create).toBeEnabled();
  await create.click();
  await expect(chat.getByRole("link",{name:/作成したタスクを見る/})).toBeVisible();
  expect(posts).toBe(2);
});
