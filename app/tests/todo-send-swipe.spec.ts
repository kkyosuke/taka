import { expect, test, type Locator, type Page } from "@playwright/test";
import { capture, setup } from "./workflow";

test.use({hasTouch:true, isMobile:true, viewport:{width:390,height:844},
  extraHTTPHeaders:{"x-forwarded-for":"198.51.100.164"}});

async function swipe(page:Page, target:Locator, offsets:number[], hold?:()=>Promise<void>, cancel=false) {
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
    await capture(page,"todo-swipe");
  });
  await expect(deck.getByRole("alert")).toContainText("送信できませんでした");
  await expect(field).toHaveValue("明日公開します。");
  expect(posts).toHaveLength(1);
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  await swipe(page,start,up);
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
