import { expect, test, type Locator, type Page } from "@playwright/test";
import { capture, setup } from "./workflow";
import { openHayate, proposeQuick } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";

test.use({hasTouch:true, isMobile:true, viewport:{width:390,height:844},
  extraHTTPHeaders:{"x-forwarded-for":"198.51.100.164"}});

async function swipe(page:Page, target:Locator, offsets:number[], hold?:()=>Promise<void>, cancel=false) {
  // A cancelled gesture springs back. Measure the next touch on the
  // stationary card even on CI where screenshots do not flush animations.
  await target.evaluate(async el => {
    const surface = el.closest(".parcel, .hayate-task-confirm");
    if (!surface) return;
    await Promise.allSettled(surface.getAnimations().filter(a => a instanceof CSSTransition)
      .map(a => a.finished));
  });
  const rect = (await target.boundingBox())!;
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  const session = await page.context().newCDPSession(page);
  const point = (dy:number) => [{x, y:y-dy}];
  await session.send("Input.dispatchTouchEvent",{type:"touchStart", touchPoints:point(0)});
  try {
    for (const dy of offsets)
      await session.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:point(dy)});
    await hold?.();
  } finally {
    await session.send("Input.dispatchTouchEvent",{type:cancel?"touchCancel":"touchEnd",touchPoints:[]});
    await session.detach();
  }
}

test("上スワイプで返信、失敗しても下書きを保ち、再送後に次のカードへ進む", async ({page})=>{
  const {ask,api} = await setup(page,"swipe-send-" + test.info().repeatEachIndex);
  const id = await ask("週末の案内を確認", "urgent");
  await ask("会場の地図を更新");
  await page.goto("/?swipe-send#todo");
  const deck = page.locator("#cards .deck:not(.outgoing)");
  const start = deck.locator(".question");
  const field = deck.getByRole("textbox");
  const send = deck.getByRole("button",{name:"送信",exact:true});
  await expect(deck.locator("h1")).toHaveText("週末の案内を確認");
  const posts:object[] = [];
  await page.route("**/api/tasks/*/replies", async route=>{
    posts.push(route.request().postDataJSON());
    if (posts.length===1) return route.abort();
    await route.continue();
  });
  const up = [22,48,82,115];
  await page.evaluate(() => document.fonts.ready.then(() => window.scrollTo(0,document.documentElement.scrollHeight)));
  await swipe(page,start,up);
  await expect(send).toBeDisabled();
  await field.fill("明日公開します。");
  await expect(send).toBeEnabled();
  await capture(page,"todo-ready");
  await swipe(page,start,[18,42,60]);
  await swipe(page,start,[20,85,110,40]);
  await swipe(page,start,up,undefined,true);
  await swipe(page,field,up);
  await field.dispatchEvent("compositionstart");
  await swipe(page,start,up);
  await field.dispatchEvent("compositionend");
  // Native scrolling from the textarea and the IME must have stopped before
  // the next stroke. Start at the bottom, as required for a send gesture.
  await field.blur();
  await page.evaluate(() => window.scrollTo(0,document.documentElement.scrollHeight));
  await expect(deck).not.toHaveAttribute("data-send-swipe");
  await expect(send).toBeEnabled();
  expect(posts).toEqual([]);
  await swipe(page, start, up, async () => {
    await expect(deck).toHaveAttribute("data-send-swipe","armed");
    await field.fill("更新後は送らない");
  });
  await field.fill("明日公開します。");
  await expect(deck).not.toHaveAttribute("data-send-swipe");
  expect(posts).toEqual([]);
  await swipe(page,start,up,async ()=>{
    await expect(deck).toHaveAttribute("data-send-swipe","armed");
    expect(posts).toEqual([]);
    const shift = await deck.evaluate(el => el.getBoundingClientRect().top -
      el.querySelector(".parcel")!.getBoundingClientRect().top);
    expect(shift).toBeGreaterThan(80);
    await capture(page,"todo-swipe");
  });
  await expect(deck.getByRole("alert")).toContainText("送信できませんでした");
  await expect(field).toHaveValue("明日公開します。");
  expect(posts).toHaveLength(1);
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  await swipe(page,start,up);
  const outgoing = page.locator("#cards .outgoing .parcel");
  await expect(outgoing).toHaveCSS("animation-name","send-up-mobile",{timeout:2000});
  const path = await outgoing.evaluate(el=>{
    const flight=el.getAnimations().find(a=>a instanceof CSSAnimation && a.animationName==="send-up-mobile")!;
    flight.pause();
    const y = [0,.5,1].map(t=>{
      flight.currentTime=Number(flight.effect!.getComputedTiming().duration)*t;
      return el.getBoundingClientRect().top;
    });
    flight.play();
    return y;
  });
  expect(path[0]).toBeLessThan(60);
  expect(path[1]).toBeLessThan(path[0]-100);
  expect(path[2]).toBeLessThan(-800);
  await expect(deck.locator("h1")).toHaveText("会場の地図を更新");
  await expect(field).toHaveValue("");
  expect(posts).toHaveLength(2);
  expect(posts[0]).toEqual(posts[1]);
  expect((await api("/"+id)).events.at(-1)).toMatchObject({kind:"reply",body:"明日公開します。"});
});

test("長い質問はスクロールを優先し、許可の選択を変えずに送る", async ({page})=>{
  await page.emulateMedia({reducedMotion:"reduce"});
  const {api}=await setup(page,"swipe-decision-" + test.info().repeatEachIndex);
  const {id}=await api("",{title:"印刷の手配"},201);
  await api("/"+id+"/claim",{});
  await api("/"+id+"/questions",{version:1,questionType:"permission",message:"確認してください。\n".repeat(40)});
  await page.goto("/?swipe-review#todo");
  const deck = page.locator("#cards .deck");
  await deck.getByRole("radio",{name:"拒否"}).check();
  await deck.getByRole("button",{name:/全文を表示/}).click();
  const message = deck.locator("[data-todo-question]");
  await expect(message).toBeVisible();
  const before = await page.evaluate(()=>scrollY);
  await swipe(page,message,[25,60,100,140]);
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(before);
  expect((await api("/"+id)).events.at(-1).kind).toBe("question");
  await deck.locator(".todo-question-toggle").click();
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  await swipe(page,deck.locator(".question"),[24,60,90,110],async()=>{
    await expect(deck).toHaveAttribute("data-send-swipe","armed");
    await expect(deck.locator(".parcel")).toHaveCSS("translate","0px");
  });
  await expect(deck).toHaveCount(0);
  expect((await api("/"+id)).events.at(-1)).toMatchObject({kind:"reply",permissionDecision:"deny"});
});

test("ハヤテのタスク案は概要のスクロールを優先し、上に引いて離したときだけ1件作成", async ({page})=>{
  await setup(page,"swipe-proposal-" + test.info().repeatEachIndex);
  await stubHayate(page);
  await page.goto("/?swipe=proposal#todo");
  const chat=await openHayate(page);
  await proposeQuick(chat,"来週の案内を準備したい");
  const modal=chat.locator(".hayate-task-confirm");
  await modal.evaluate(el=>Promise.allSettled(el.getAnimations().map(a=>a.finished)));
  const body=modal.locator(".hayate-proposal-body");
  const create=modal.getByRole("button",{name:"タスクを作成",exact:true});
  let posts=0;
  const gate=Promise.withResolvers<void>();
  await page.route("**/api/tasks/requests",async route=>{
    ++posts;
    await gate.promise;
    await route.continue();
  });
  const up=[22,52,84,117];
  try {
    await body.evaluate(el=>{el.style.maxHeight="85px";});
    await swipe(page,body,up);
    await expect.poll(()=>body.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
    await body.evaluate(el=>{el.style.removeProperty("max-height");});
    await swipe(page,body,[28,57]);
    await swipe(page,body,[22,92,35]);
    await swipe(page,body,up,undefined,true);
    await swipe(page,create,up);
    await expect(create).toBeEnabled();
    expect(posts).toBe(0);
    await swipe(page,body,up,async()=>{
      await expect(modal).toHaveAttribute("data-send-swipe","armed",{timeout:2000});
      await capture(page,"proposal-swipe-390");
      expect(posts).toBe(0);
    });
    await expect(create).toBeDisabled();
    await expect(modal.locator(".hayate-delivery")).toBeVisible();
    await swipe(page,body,up);
    await expect.poll(()=>posts).toBe(1);
  } finally { gate.resolve(); }
  await expect(chat.getByRole("link",{name:/作成したタスクを見る/})).toBeVisible();
  expect(posts).toBe(1);
});
