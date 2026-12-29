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
    if (surface) {
      await Promise.allSettled(surface.getAnimations().filter(a => a instanceof CSSTransition)
        .map(a => a.finished));
    }
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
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

async function scrollToBottom(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  await expect.poll(() => page.evaluate(() => {
    const root = document.scrollingElement!;
    return root.scrollTop + root.clientHeight >= root.scrollHeight - 1;
  })).toBe(true);
}

test("上スワイプで返信、失敗しても下書きを保ち、再送後に次のカードへ進む", async ({page})=>{
  const {ask,api} = await setup(page,"swipe-send-" + test.info().repeatEachIndex);
  const id = await ask("週末の案内を確認", "urgent");
  await ask("会場の地図を更新");
  await page.goto("/app?swipe-send#todo");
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
    await expect(deck.locator('.reply button[type="submit"]')).toHaveAccessibleName("↑ 離して送信");
    expect(posts).toEqual([]);
    const shift = await deck.evaluate(el => el.getBoundingClientRect().top -
      el.querySelector(".parcel")!.getBoundingClientRect().top);
    expect(shift).toBeGreaterThan(80);
    await capture(page,"todo-swipe");
  });
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("送信できませんでした");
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
  await api("/"+id+"/claim",{ assignedOnly: false });
  await api("/"+id+"/questions",{version:1,questionType:"permission",message:"確認してください。\n".repeat(40)});
  await page.goto("/app?swipe-review#todo");
  const deck = page.locator("#cards .deck");
  await deck.getByRole("radio",{name:"拒否"}).check();
  await deck.getByRole("button",{name:/全文を表示/}).click();
  const message = deck.locator("[data-todo-question]");
  await expect(message).toBeVisible();
  const before = await page.evaluate(()=>scrollY);
  await swipe(page,message,[25,60,100,140]);
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(before);
  expect((await api("/"+id)).events.at(-1).kind).toBe("question");
  const toggle = deck.locator(".todo-question-toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await scrollToBottom(page);
  await swipe(page,deck.locator(".question"),[24,60,90,110],async()=>{
    await expect(deck).toHaveAttribute("data-send-swipe","armed");
    await expect(deck.locator('.reply button[type="submit"]')).toHaveAccessibleName("↑ 離して拒否");
    await expect(deck.locator(".parcel")).toHaveCSS("translate","0px");
  });
  await expect(deck).toHaveCount(0);
  expect((await api("/"+id)).events.at(-1)).toMatchObject({kind:"reply",permissionDecision:"deny"});
});

test("ハヤテのタスク案は概要のスクロールを優先し、上に引いて離したときだけ1件作成", async ({page})=>{
  await setup(page,"swipe-proposal-" + test.info().repeatEachIndex);
  await stubHayate(page);
  await page.goto("/app?swipe=proposal#todo");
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
    // The middle of the body now falls on a date control. Only a gesture
    // starting on the brief should submit, never a drag across a form field.
    const brief = body.locator(".hayate-task-snapshot dd").last();
    await swipe(page,brief,[28,57]);
    await swipe(page,brief,[22,92,35]);
    await swipe(page,brief,up,undefined,true);
    await swipe(page,body.locator("[name=startDate]"),up,async()=>{
      await expect(modal).not.toHaveAttribute("data-send-swipe","armed");
    });
    await swipe(page,create,up);
    await expect(create).toBeEnabled();
    expect(posts).toBe(0);
    await swipe(page,brief,up,async()=>{
      await expect(modal).toHaveAttribute("data-send-swipe","armed",{timeout:2000});
      await capture(page,"proposal-swipe-390");
      expect(posts).toBe(0);
    });
    await expect(create).toBeDisabled();
    await expect(modal.locator(".hayate-delivery")).toBeVisible();
    await swipe(page,brief,up);
    await expect.poll(()=>posts).toBe(1);
  } finally { gate.resolve(); }
  await expect(chat.getByRole("link",{name:/作成したタスクを見る/})).toBeVisible();
  expect(posts).toBe(1);
});

test("ハヤテのタスク作成モーダルはTextノード開始・微小移動・非キャンセル境界移動・Todo変換中残留でも上スワイプで作成できる", async ({page})=>{
  const {ask} = await setup(page,"swipe-proposal-real-" + test.info().repeatEachIndex);
  await ask("背景のTodo確認");
  await stubHayate(page);
  await page.goto("/app?swipe=proposal-real#todo");

  // Simulate an unfinished IME composition left on the background Todo card before opening Hayate.
  const todoField = page.locator("#cards .deck").getByRole("textbox");
  await todoField.dispatchEvent("compositionstart");

  const chat = await openHayate(page);
  await proposeQuick(chat, "来週の案内を準備したい");
  const modal = chat.locator(".hayate-task-confirm");
  await modal.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
  const body = modal.locator(".hayate-proposal-body");

  // 1) Small initial upward move (< 8px) must preventDefault immediately so mobile browsers
  // do not seize native scroll and flip subsequent touchmove events to cancelable=false.
  // Downward move (scrolling back up) must NOT call preventDefault.
  const earlyCheck = await page.evaluate(() => {
    const dialog = document.querySelector(".hayate-task-confirm") as HTMLElement;
    const dd = dialog.querySelector(".hayate-task-snapshot dd")!;
    const textNode = dd.firstChild!;
    const rect = dd.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const mkTouch = (clientY: number) =>
      new Touch({ identifier: 7, target: textNode, clientX: x, clientY });

    // Upward 3px from Text node -> must start swipe & preventDefault
    textNode.dispatchEvent(new TouchEvent("touchstart", {
      bubbles: true, cancelable: true, touches: [mkTouch(y)], targetTouches: [mkTouch(y)], changedTouches: [mkTouch(y)],
    }));
    const upSmall = new TouchEvent("touchmove", {
      bubbles: true, cancelable: true, touches: [mkTouch(y - 3)], targetTouches: [mkTouch(y - 3)], changedTouches: [mkTouch(y - 3)],
    });
    textNode.dispatchEvent(upSmall);
    const upSmallPrevented = upSmall.defaultPrevented;
    textNode.dispatchEvent(new TouchEvent("touchcancel", { bubbles: true, cancelable: false, touches: [], changedTouches: [mkTouch(y - 3)] }));

    // Downward 3px from Text node -> must NOT preventDefault (allow scrolling up)
    textNode.dispatchEvent(new TouchEvent("touchstart", {
      bubbles: true, cancelable: true, touches: [mkTouch(y)], targetTouches: [mkTouch(y)], changedTouches: [mkTouch(y)],
    }));
    const downSmall = new TouchEvent("touchmove", {
      bubbles: true, cancelable: true, touches: [mkTouch(y + 3)], targetTouches: [mkTouch(y + 3)], changedTouches: [mkTouch(y + 3)],
    });
    textNode.dispatchEvent(downSmall);
    const downSmallPrevented = downSmall.defaultPrevented;
    textNode.dispatchEvent(new TouchEvent("touchcancel", { bubbles: true, cancelable: false, touches: [], changedTouches: [mkTouch(y + 3)] }));

    return { upSmallPrevented, downSmallPrevented };
  });
  expect(earlyCheck.upSmallPrevented).toBe(true);
  expect(earlyCheck.downSmallPrevented).toBe(false);

  // 2) Full swipe starting on a Text node with incremental moves including non-cancelable bottom-edge moves
  let posts = 0;
  await page.route("**/api/tasks/requests", async route => {
    ++posts;
    await route.continue();
  });

  const armedState = await page.evaluate(() => {
    const dialog = document.querySelector(".hayate-task-confirm") as HTMLElement;
    const dd = dialog.querySelector(".hayate-task-snapshot dd")!;
    const textNode = dd.firstChild!;
    const rect = dd.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const mkTouch = (clientY: number) =>
      new Touch({ identifier: 9, target: textNode, clientX: x, clientY });

    textNode.dispatchEvent(new TouchEvent("touchstart", {
      bubbles: true, cancelable: true, touches: [mkTouch(y)], targetTouches: [mkTouch(y)], changedTouches: [mkTouch(y)],
    }));
    for (const [dy, cancelable] of [[3, true], [6, true], [20, false], [55, false], [92, false], [110, false]] as const) {
      textNode.dispatchEvent(new TouchEvent("touchmove", {
        bubbles: true, cancelable, touches: [mkTouch(y - dy)], targetTouches: [mkTouch(y - dy)], changedTouches: [mkTouch(y - dy)],
      }));
    }
    return {
      sendSwipe: dialog.dataset.sendSwipe ?? null,
      lift: dialog.style.getPropertyValue("--reply-lift"),
    };
  });
  expect(armedState.sendSwipe).toBe("armed");
  expect(parseFloat(armedState.lift)).toBeLessThan(-20);
  await capture(page, "proposal-swipe-fixed-390");

  // Release to submit
  await page.evaluate(() => {
    const dialog = document.querySelector(".hayate-task-confirm") as HTMLElement;
    const dd = dialog.querySelector(".hayate-task-snapshot dd")!;
    const textNode = dd.firstChild!;
    const rect = dd.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const endTouch = new Touch({ identifier: 9, target: textNode, clientX: x, clientY: y - 110 });
    textNode.dispatchEvent(new TouchEvent("touchend", {
      bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [endTouch],
    }));
  });

  await expect(chat.getByRole("link", { name: /作成したタスクを見る/ })).toBeVisible();
  expect(posts).toBe(1);
  // Keep body reference used
  await expect(body).toHaveCount(0);
});

test("見送った画像は別の案で上スワイプしても共有されない", async ({page})=>{
  await page.emulateMedia({reducedMotion:"reduce"});
  await setup(page,"swipe-private");
  const asks = await stubHayate(page);
  await page.goto("/app?private#todo");
  const chat = await openHayate(page);
  const uploads:string[] = [];
  page.on("request", request => {
    if (request.method()==="POST" && request.url().endsWith("/attachments"))
      uploads.push(decodeURIComponent(request.headers()["x-attachment-name"]));
  });
  const image = async (title:string,color:string) => {
    const png = await page.evaluate(({title,color})=>{
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = color;
      ctx.fillRect(0,0,300,150);
      ctx.fillStyle = "white";
      ctx.font = "bold 40px sans-serif";
      ctx.fillText(title,60,90);
      return canvas.toDataURL().split(",")[1];
    },{title,color});
    return {name:title+".png", mimeType:"image/png", buffer:Buffer.from(png,"base64")};
  };
  await chat.locator("input[type=file]").setInputFiles(await image("会場案内","#2358be"));
  await proposeQuick(chat,"会場の案内を作る");
  const card = chat.locator(".hayate-task-confirm");
  await expect(card.locator(".hayate-task-attachment-note")).toContainText("画像1枚");
  await card.getByRole("button",{name:"今回は作らない"}).click();
  await proposeQuick(chat,"来月の予算を整理する");
  await expect(card.getByText(/担当 AI と引き継ぎ先に共有/)).toBeHidden();
  await expect(card.getByRole("button",{name:"会場案内.png をこの案に追加"})).toBeVisible();
  await capture(page,"private-draft");
  expect(JSON.stringify(asks)).not.toMatch(/会場案内.png|data:image/);
  await swipe(page,card.locator(".hayate-task-snapshot"),[22,52,84,115]);
  await expect(chat.getByRole("link",{name:/作成したタスクを見る/})).toBeVisible();
  expect(uploads).toEqual([]);
  await expect(chat.locator(".hayate-attach-list li")).toHaveCount(1);
  await chat.locator("input[type=file]").setInputFiles(await image("配布資料","#08755b"));
  await proposeQuick(chat,"配布資料を点検する");
  await expect(card.locator(".hayate-task-attachment-note")).toContainText("画像1枚");
  await expect(card.getByRole("button",{name:"配布資料.png をこの案から外す"})).toBeVisible();
  await capture(page,"mixed-draft");
  await card.getByRole("button",{name:"タスクを作成",exact:true}).click();
  const saved = chat.getByRole("link",{name:/配布資料を点検する 作成したタスクを見る/});
  await expect(saved).toBeVisible();
  expect(uploads).toEqual(["配布資料.png"]);
  await expect(chat.getByText("画像をタスクに添付しました。")).toBeVisible();
  await saved.click();
  await expect(page.locator("#w-title")).toHaveText("配布資料を点検する");
  await page.getByRole("button", { name: "チャットに戻る" }).click();
  await expect(saved).toBeFocused();
  await expect(chat.locator(".hayate-attach-list")).toHaveText("会場案内.png");
  expect(uploads).toEqual(["配布資料.png"]);
  const closeChat = chat.locator('header button[aria-label="閉じる"]');
  await closeChat.click();
  await page.getByRole("button",{name:"編集に戻る"}).click();
  await expect(chat.locator(".hayate-attach-list")).toHaveText("会場案内.png");
  await closeChat.click();
  await page.getByRole("button",{name:"破棄して閉じる"}).click();
  await expect(chat).toHaveCount(0);
  await expect(page.locator("#w02")).toBeHidden();
});

test("判断を選んで上に引くと確定内容が分かり、戻すと選択を維持する", async ({page})=>{
  const {api}=await setup(page,"swipe-labels");
  await page.emulateMedia({reducedMotion:"reduce"});
  const deck = page.locator("#cards .deck:not(.outgoing)");
  const button = deck.locator('.reply button[type="submit"]');
  for (const [type,labels] of [["review",["修正依頼","承認"]],["permission",["拒否","許可"]]] as const) {
    const {id}=await api("",{title:"イベント告知の確認"},201);
    await api("/"+id+"/claim",{ assignedOnly: false });
    await api("/"+id+"/questions",{version:1,questionType:type,message:"この内容で案内を出してもよいですか？"});
    await page.goto("/app?swipe="+type+"#todo");
    for (const label of labels) {
      const radio = deck.getByRole("radio",{name:label,exact:true});
      await radio.check();
      await expect(button).toHaveAccessibleName(label+"する");
      await scrollToBottom(page);
      await swipe(page,deck.locator(".question"),[22,55,88,110],async()=>{
        await expect(button).toHaveAccessibleName("↑ 離して"+label);
        await expect(button).toHaveText("↑ 離して"+label);
        if (label==="承認") await capture(page,"swipe-approve");
      },true);
      await expect(radio).toBeChecked();
      await expect(button).toHaveAccessibleName(label+"する");
    }
    expect((await api("/"+id)).events.at(-1).kind).toBe("question");
    await swipe(page,deck.locator(".question"),[22,55,88,110]);
    await expect(deck).toHaveCount(0);
    expect((await api("/"+id)).events.at(-1)).toMatchObject(type==="review" ? {reviewDecision:"approve"} : {permissionDecision:"allow"});
  }
});

test("上スワイプの送信準備中や判断選択後に定期同期が起きてもカードと選択を失わずに送れる", async ({page})=>{
  await page.emulateMedia({reducedMotion:"reduce"});
  const {api, ask}=await setup(page,"swipe-sync-" + test.info().repeatEachIndex);
  const {id}=await api("",{title:"配布の確認"},201);
  await api("/"+id+"/claim",{ assignedOnly: false });
  await api("/"+id+"/questions",{version:1,questionType:"permission",message:"このまま配布してよいですか？"});
  const textId = await ask("自由返信の質問");
  await page.goto("/app?swipe-sync#todo");
  const deck = page.locator("#cards .deck");
  const sync = () => page.evaluate(() => (window as typeof window & { takaBoard: { sync(): Promise<unknown> } }).takaBoard.sync());

  // 1) 判断ラジオ選択後にフォーカスが外れても定期同期で選択を失わず、送信準備（armed）中も維持して送れる
  const radio = deck.getByRole("radio",{name:"拒否"});
  await radio.check();
  await radio.blur();
  await api("",{title:"別の新着タスク1"},201);
  await sync();
  await expect(radio).toBeChecked();
  await scrollToBottom(page);
  await swipe(page,deck.locator(".question"),[24,60,90,110],async()=>{
    await expect(deck).toHaveAttribute("data-send-swipe","armed");
    await api("",{title:"別の新着タスク2"},201);
    await sync();
    await expect(deck).toHaveAttribute("data-send-swipe","armed", { timeout: 2000 });
    await capture(page, "todo-send-swipe-sync-armed-390");
  });
  await expect(deck.locator("h1")).toHaveText("自由返信の質問");
  expect((await api("/"+id)).events.at(-1)).toMatchObject({kind:"reply",permissionDecision:"deny"});

  // 2) 通常返信で上スワイプ中に定期同期が起きても送信準備（armed）を失わず送信できる
  const field = deck.getByRole("textbox");
  await field.fill("了解しました。");
  await field.blur();
  await scrollToBottom(page);
  await swipe(page,deck.locator(".question"),[24,60,90,110],async()=>{
    await expect(deck).toHaveAttribute("data-send-swipe","armed");
    await api("",{title:"別の新着タスク3"},201);
    await sync();
    await expect(deck).toHaveAttribute("data-send-swipe","armed", { timeout: 2000 });
  });
  await expect(deck).toHaveCount(0);
  expect((await api("/"+textId)).events.at(-1)).toMatchObject({kind:"reply",body:"了解しました。"});
});
