import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";
import { openHayate, proposeQuick } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";
import { readable } from "./contrast";
import { PNG } from "pngjs";

test.use({hasTouch:true});
for (const [width, reduced] of [[320,true],[320,false],[390,false],[1280,false]] as const)
test("画像枠と作成中の相棒 "+width+(reduced?" 動き軽減":""), async ({page}) => {
  const shot = reduced ? "reduced-320" : String(width);
  const dark = width===320;
  await page.setViewportSize({width,height:reduced ? 600 : 844});
  await page.emulateMedia({reducedMotion:reduced ? "reduce" : "no-preference"});
  await setup(page,"compact-chat-"+shot);
  await page.addInitScript(night=>localStorage.setItem("taka.display.v1",JSON.stringify(night ?
    {theme:"dark",textSize:"largest",companion:"nagi"} : {theme:"light"})),dark);
  await stubHayate(page);
  await page.goto("/app?compact-chat#todo");
  const name = dark ? "ナギ" : "ハヤテ";
  const chat = await openHayate(page,width!==1280,name);
  const info = chat.getByLabel("送信データについて");
  await info.click();
  const panel = chat.locator(".ask-data-info-panel");
  await expect(panel).toBeVisible();
  await capture(page,"info-"+shot);
  await readable(panel.locator("p"));
  if (dark) await readable(info);
  await info.click();
  const field = chat.getByRole("textbox");
  const form = chat.locator("form");
  const pick = chat.getByRole("button",{name:"ファイルを添付",exact:true});
  const positions = () => form.evaluate(el=>[...el.querySelectorAll("textarea,.hayate-attach-button,.voice-button,[type=submit]")].map(node=>{
    const {x,y,width,height}=node.getBoundingClientRect();
    return [x,y,width,height].map(Math.round);
  }));
  const png = new PNG({width:32,height:32});
  for (let i=0;i<png.data.length;i+=4) png.data.set([38,120,209,255],i);
  for (const stage of ["初回","会話中"]) {
    if (stage==="会話中") {
      await field.fill("こんにちは");
      await field.press("Control+Enter");
      await expect(chat.locator(".hayate-answer")).toContainText("こんにちは");
      await expect.poll(()=>chat.evaluate(el=>el.getAnimations({subtree:true}).filter(a=>a.id.startsWith("hayate-chat-") && a.playState==="running").length)).toBe(0);
    }
    await field.fill("週末のお知らせを準備");
    const before=await positions();
    const chatWidth=await chat.evaluate(el=>el.scrollWidth);
    const files = chat.locator(".hayate-attach-list li");
    let firstWidth;
    for (let n=1;n<=3;n++) {
      const [chooser]=await Promise.all([page.waitForEvent("filechooser"),pick.click()]);
      png.data[0] = n; // Each fixture represents a different page.
      await chooser.setFiles({name:"資料-"+n+".png",mimeType:"image/png",buffer:PNG.sync.write(png)});
      await expect(files.nth(n-1).locator(".hayate-mark-button")).toBeEnabled();
      firstWidth ??= (await files.first().boundingBox())!.width;
      expect((await files.first().boundingBox())!.width).toBe(firstWidth);
      expect(await positions()).toEqual(before);
      await expect(field).not.toBeFocused();
    }
    const strip=chat.locator(".hayate-attach-list");
    const outer=(await form.boundingBox())!;
    const inner=(await strip.boundingBox())!;
    expect(inner.y).toBeGreaterThanOrEqual(outer.y+6);
    expect(inner.x).toBeGreaterThanOrEqual(outer.x+6);
    expect(inner.x+inner.width).toBeLessThanOrEqual(outer.x+outer.width-6);
    expect(await strip.evaluate(el=>el.getBoundingClientRect().bottom)).toBeLessThanOrEqual((await field.boundingBox())!.y);
    if (width===320) {
      const box=(await strip.boundingBox())!;
      const session=await page.context().newCDPSession(page);
      const point=(x:number)=>[{x:box.x+x,y:box.y+22}];
      await session.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:point(240)});
      for (const x of [175,110,40,12]) await session.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:point(x)});
      await session.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await session.detach();
      await expect(files.last()).toBeInViewport({ratio:0.99});
      await expect(files).toHaveCount(3);
      await expect(page).toHaveURL(/#todo$/);
      await expect(field).not.toBeFocused();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      expect(await chat.evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(chatWidth);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x+box.width).toBeLessThanOrEqual(width);
    }
    await capture(page,(stage==="初回"?"files-":"chat-")+shot);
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
  const [chooser]=await Promise.all([page.waitForEvent("filechooser"),pick.click()]);
  await chooser.setFiles({name:"資料.png",mimeType:"image/png",buffer:PNG.sync.write(png)});
  await expect(chat.locator(".hayate-mark-button")).toBeEnabled();
  const upload=Promise.withResolvers<void>();
  await page.route("**/api/tasks/*/attachments",async route=>{
    if (route.request().method()==="POST") await upload.promise;
    await route.continue();
  });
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
  const bounds=()=>modal.evaluate(el=>[el,...el.querySelectorAll("button")].map(node=>{
    const {x,y,width,height}=node.getBoundingClientRect();
    return [x,y,width,height];
  }));
  await modal.evaluate(el=>Promise.allSettled(el.getAnimations().map(a=>a.finished)));
  const initial=await bounds();
  await expect(modal.locator(".hayate-proposal-project")).toHaveText("未設定");
  await expect(modal.locator(".hayate-proposal-project .ask-project-icon svg")).toBeVisible();

  await capture(page,"confirm-"+shot);
  try {
    if (width===320) await create.tap(); else await create.click();
    await expect(loading).toBeVisible();
    const courier = modal.locator(".hayate-delivery");
    await expect(courier).toBeVisible();
    const orbit = (await courier.boundingBox())!;
    expect(orbit.y).toBeGreaterThanOrEqual(0);
    expect(orbit.y + orbit.height).toBeLessThan((await modal.boundingBox())!.y);
    const bird = courier.locator(".flight-bird");
    await expect(bird).toHaveCSS("animation-name", reduced ? "none" : "flight-lap", {timeout:2000});
    await expect(bird.locator("[data-companion-image=profile]")).toHaveAttribute("src",
      dark ? "/brand/nagi-profile.svg" : "/brand/hayate-profile.svg");
    await expect(loading).toContainText(name);
    await expect(loading.locator("img")).toHaveAttribute("src", dark ? "/brand/nagi.svg" : "/brand/mascot.svg");
    await expect(create).toBeDisabled();
    await expect(modal.locator(".hayate-plan")).toHaveJSProperty("inert", true);
    await page.keyboard.press("Escape");
    await expect(modal).toBeVisible();
    await create.dispatchEvent("click");
    await expect.poll(()=>posts).toBe(1);
    await expect(loading.locator(".thinking-dots i").first()).toHaveCSS("animation-name",reduced ? "none" : "hayate-thinking-dot");
    expect(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    expect(await bounds()).toEqual(initial);
    if (!reduced) await courier.evaluate(el => {
      for (const a of el.getAnimations({subtree:true})) {
        a.pause();
        a.currentTime = Number(a.effect!.getComputedTiming().duration) / 8;
      }
    });
    await capture(page,"saving-"+shot,"allow");
  } finally { gate.resolve(); }
  await expect(modal.getByRole("status")).toContainText("通信に失敗");
  await expect(loading).toHaveCount(0);
  await expect(modal.locator(".hayate-delivery")).toHaveCount(0);
  await expect(create).toBeEnabled();
  await expect(modal.locator(".hayate-plan")).toHaveJSProperty("inert", false);
  expect(await bounds()).toEqual(initial);
  try {
    if (width===320) await create.tap(); else await create.click();
    await expect(loading).toContainText("画像を保存中");
    expect(await bounds()).toEqual(initial);
    await capture(page,"upload-"+shot);
  } finally { upload.resolve(); }
  if (!reduced) {
    const courier = modal.locator(".hayate-delivery[data-carrying]");
    await expect(courier).toBeVisible();
    const seek = (ms:number) => modal.evaluate((el,ms) => {
      // Seek the 180ms turn from the lap as well as the sheet and courier.
      // Otherwise a fast runner can measure a 440ms grip on a still-turning bird.
      const animations = el.getAnimations({subtree:true});
      for (const a of animations) { a.pause(); a.currentTime = ms; }
      return animations.filter(a => a.id.endsWith("-delivery")).length;
    },ms);
    try {
      expect(await seek(0)).toBe(2);
      expect(await bounds()).toEqual(initial);
      await seek(175);
      const folding = (await modal.boundingBox())!;
      expect(folding.width).toBeLessThan(initial[0][2]);
      expect(folding.y).toBeLessThan(initial[0][1]);
      await capture(page,"folding-"+shot,"allow");
      await seek(440);
      const held = (await modal.boundingBox())!;
      const bird = (await courier.locator(".flight-bird").boundingBox())!;
      expect(held.width).toBeLessThan(folding.width);
      expect(held.y).toBeLessThan(bird.y + bird.height);
      expect(held.y).toBeGreaterThan(bird.y + bird.height / 2);
      expect(Math.abs(held.x+held.width/2-bird.x-bird.width/2)).toBeLessThan(2);
      await capture(page,"carrying-"+shot,"allow");
      await seek(640);
      const leaving = (await modal.boundingBox())!;
      expect(leaving.x+leaving.width/2).toBeLessThan(held.x+held.width/2-width*.15);
      const side = courier.locator("[data-companion-image=profile]");
      await expect(side).toHaveCSS("opacity","1");
      expect(await side.evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).a)).toBeLessThan(0);
      await expect(courier.locator("[data-companion-image=front]")).toHaveCSS("opacity","0");
      const wing = (await courier.locator(".flight-bird").boundingBox())!;
      expect(Math.abs(leaving.x+leaving.width/2-wing.x-wing.width/2)).toBeLessThan(2);
      expect(leaving.y).toBeLessThan(held.y);
      await capture(page,"takeoff-"+shot,"allow");
      await seek(790);
      const end = (await modal.boundingBox())!;
      expect(end.x+end.width).toBeLessThan(0);
    } finally {
      await modal.evaluate(el => el.getAnimations({subtree:true}).forEach(a => a.play()));
    }
  }
  await expect(chat.getByRole("link",{name:/作成したタスクを見る/})).toBeVisible();
  expect(posts).toBe(2);
  const saved = chat.getByText("画像をタスクに添付しました。", { exact:true });
  await expect(saved).toBeVisible();
  const gap = () => saved.evaluate(node => node.getBoundingClientRect().top -
    node.previousElementSibling!.getBoundingClientRect().bottom);
  expect(await gap()).toBeGreaterThanOrEqual(8);
  await readable(saved);
  await capture(page,"created-"+shot);
  await field.fill("ありがとう");
  await field.press("Control+Enter");
  await expect(chat.locator(".hayate-answer")).toContainText("どういたしまして");
  expect(await gap()).toBeGreaterThanOrEqual(8);
});
