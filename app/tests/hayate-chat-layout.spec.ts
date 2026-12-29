import { openHayate, openHayateShortcut } from "./hayate-quick";
import { readable } from "./contrast";
import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";

test.beforeEach(async ({page}) => { await stubHayate(page); });
// Wait for the final board refresh before Playwright disposes the response.
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "wait" }); });

test.use({ viewport: { width: 320, height: 800 }, hasTouch: true, isMobile: true });

test("最初の送信で相棒が返答の左に移動し、履歴だけがスクロールする", async ({ page }, info) => {
  await setup(page, "hayate-scroll-chat");
  await page.goto("/app#todo");
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  const pane = dialog.getByRole("region", { name: "会話の履歴" });
  const input = dialog.getByRole("textbox");
  const bird = dialog.locator(".ask-sky img");
  const infoButton = dialog.getByLabel("送信データについて", {exact:true});
  const before = (await infoButton.boundingBox())!;
  await input.fill("こんにちは");
  await expect(dialog).not.toHaveAttribute("data-conversation");
  await expect(pane).toBeHidden();
  await input.dispatchEvent("compositionstart");
  await input.press("Control+Enter");
  await expect(dialog).not.toHaveAttribute("data-conversation");
  await input.dispatchEvent("compositionend");
  await input.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog).toHaveAttribute("data-conversation", "");
  await expect(pane).toBeVisible();
  await expect(dialog.locator(".hayate-answer")).toContainText("こんにちは");
  await expect(pane.locator(".ask-sky")).toBeVisible();
  expect((await bird.boundingBox())!.height).toBeLessThan(50);
  const first = (await pane.locator(".hayate-answer").boundingBox())!;
  const landed = (await bird.boundingBox())!;
  expect(landed.x+landed.width).toBeLessThan(first.x);
  expect(Math.abs(landed.y-first.y)).toBeLessThan(5);
  expect((await infoButton.boundingBox())!.x).toBe(before.x);
  expect(before.x).toBeLessThan(30);
  await infoButton.click();
  await expect(dialog.locator(".ask-data-info-panel")).toBeInViewport({ratio:1});
  await infoButton.click();
  for (const text of Array.from({ length: 9 }, (_, i) => i % 2 ? "ありがとう" : "何ができるの？")) {
    await input.fill(text);
    await expect(pane.getByText("こんにちは", { exact:true })).toBeVisible();
    await input.press("Control+Enter");
    await confirmAsk(dialog);
  }
  await expect(pane.locator(".hayate-chat-history .hayate-chat-turn")).toHaveCount(9);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/ask", async route => { await hold; await route.fallback(); }, {times:1});
  await input.fill("来週の案内を準備するタスクを作成して");
  await input.press("Control+Enter");
  const position = () => pane.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const form = el.parentElement!.querySelector("form")!.getBoundingClientRect();
    const y = (selector:string) => el.querySelector(selector)!.getBoundingClientRect().y;
    return { prompt:y(":scope > .hayate-chat-prompt"), answer:y(".hayate-answer"),
      scroll:el.scrollTop, composer:form.top, bottom:form.bottom };
  });
  await expect(pane.locator(".hayate-thinking")).toBeVisible();
  const initial = await position();
  const shifts = await page.evaluateHandle(() => {
    const values:number[] = [];
    const observer = new PerformanceObserver(entries => {
      for (const entry of entries.getEntries()) values.push((entry as PerformanceEntry & {value:number}).value);
    });
    observer.observe({type:"layout-shift"});
    return { values, observer };
  });
  release();
  await confirmAsk(dialog);
  const preview = dialog.getByRole("button", {name:/タスク案を確認/});
  await expect(preview).toBeVisible();
  expect(await position()).toEqual(initial);
  await expect(dialog.locator(".hayate-task-snapshot")).toBeHidden();
  await preview.click();
  await expect(dialog.locator(".hayate-task-confirm")).toBeVisible();
  expect(await position()).toEqual(initial);
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();
  expect(await position()).toEqual(initial);
  expect(await shifts.evaluate(({values,observer}) => { observer.disconnect(); return values; })).toEqual([]);
  await shifts.dispose();
  await input.fill("来週の資料を準備するタスクを作成して");
  const expanded = await position();
  expect(expanded.composer).toBeLessThan(initial.composer);
  expect(expanded).toEqual({...initial, composer:expanded.composer});
  await input.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-task-snapshot")).toHaveCount(1);
  await expect(dialog.locator(".hayate-task-snapshot dd").first()).toHaveText("来週の資料を準備するタスクを作成して");
  await expect(pane.locator(".hayate-chat-history")).toContainText("来週の案内を準備するタスクを作成して");
  await input.fill("ありがとう");
  await input.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toHaveCount(1);

  expect(await pane.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await pane.evaluate(el => { el.scrollTop = 0; });
  await expect(pane.getByText("こんにちは", { exact:true })).toBeInViewport();
  await expect(bird).not.toBeInViewport();
  await expect(pane.locator(".hayate-chat-history .ask-sky")).toHaveCount(0);
  expect((await infoButton.boundingBox())!.x).toBe(before.x);
  expect((await input.boundingBox())!.y).toBeGreaterThan((await pane.boundingBox())!.y);
  if (process.env.TAKA_SCREENSHOTS) {
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.screenshot({ path: info.outputPath("hayate-chat-320.png") });
  }
  await page.setViewportSize({ width: 320, height: 410 });
  await expect.poll(async () => {
    const composer = (await input.boundingBox())!;
    return composer.y + composer.height;
  }).toBeLessThan(410);
  await dialog.getByRole("button", { name:"閉じる" }).click();
  await expect(dialog).toHaveCount(0);
  await page.emulateMedia({ reducedMotion:"reduce" });
  await openHayateShortcut(page);
  await expect(pane).toBeHidden();
  await input.fill("ありがとう");
  await input.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(pane).toBeVisible();
  await expect(pane.locator(".hayate-chat-history")).toBeEmpty();
  expect(await bird.evaluate(el => el.getAnimations().some(a => a.id === "hayate-chat-shift"))).toBe(false);
});

test("前の返答から星を残して飛び、最新の返答の横に1体だけ着地する", async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({theme:"dark"})));
  await setup(page, "hayate-reply-flight");
  await page.goto("/app?reply-flight#tasks");
  const dialog = await openHayate(page, false);
  const input = dialog.getByRole("textbox");
  const info = dialog.getByLabel("送信データについて", {exact:true});
  const before = await info.boundingBox();
  const sky = dialog.locator(".hayate-current .ask-sky");
  const history = dialog.locator(".hayate-chat-history");
  const reply = dialog.locator(".hayate-answer");
  const send = async (text:string) => {
    await input.fill(text);
    const flights = await dialog.evaluate(el => {
      el.querySelector("form")!.requestSubmit();
      const moves = el.getAnimations({subtree:true}).filter(a => !(a instanceof CSSAnimation));
      for (const motion of moves) motion.pause();
      return moves.filter(a => a.id === "hayate-reply-flight").length;
    });
    await confirmAsk(dialog);
    return flights;
  };
  const frame = (time:number|null) => dialog.evaluate((el, time) => {
    for (const motion of el.getAnimations({subtree:true})) {
      if (motion instanceof CSSAnimation) continue;
      if (time === null) motion.finish();
      else motion.currentTime = time;
    }
  }, time);
  expect(await send("こんにちは")).toBe(0);
  await frame(null);
  await expect(sky).toBeVisible();
  const first = (await reply.boundingBox())!;
  expect(await send("何ができるの？")).toBe(1);
  await frame(0);
  const old = (await history.locator(".hayate-chat-reply").boundingBox())!;
  expect(old).toEqual(first);
  expect((await sky.boundingBox())!.y).toBeCloseTo(old.y, 0);
  await frame(580);
  await expect(sky.locator(".ask-profile")).toHaveCSS("opacity","1");
  await expect(sky.locator("img")).toHaveCSS("opacity","0");
  const mid = (await sky.boundingBox())!;
  const latest = (await reply.boundingBox())!;
  expect(mid.y).toBeGreaterThan(old.y + old.height);
  expect(mid.y).toBeLessThan(latest.y);
  expect(mid.x + mid.width).toBeLessThan((await dialog.locator("section > .hayate-chat-prompt").boundingBox())!.x);
  const stars = dialog.locator(".reply-stars i");
  await expect(stars.first()).not.toHaveCSS("opacity","0");
  await capture(page,"reply-in-flight","allow");
  await frame(null);
  await expect(sky.locator("img")).toHaveCSS("opacity","1");
  await expect(sky.locator(".ask-profile")).toHaveCSS("opacity","0");
  expect((await sky.boundingBox())!.y).toBeCloseTo(latest.y,0);
  expect(latest.x).toBe(first.x);
  expect(await info.boundingBox()).toEqual(before);
  expect(await send("来週の案内を準備したい")).toBe(1);
  await frame(520);
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect.poll(() => sky.evaluate(el => el.getAnimations({subtree:true}).length)).toBe(0);
  expect(await stars.evaluateAll(nodes => nodes.every(n => getComputedStyle(n).opacity === "0"))).toBe(true);
  await expect(dialog.locator(".ask-sky")).toHaveCount(1);
  await expect(history.locator(".ask-sky, .reply-stars")).toHaveCount(0);
  await expect(reply.getByRole("button",{name:/タスク案を確認/})).toBeVisible();
  for (const width of [390,320,1280]) {
    await page.setViewportSize({width,height:844});
    const target = (await reply.boundingBox())!;
    const bird = (await sky.boundingBox())!;
    expect(bird.y).toBeCloseTo(target.y,0);
    expect(bird.x + bird.width).toBeLessThan(target.x);
    expect(await dialog.locator("section").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page,"reply-landed-"+width);
  }
  expect(await send("ありがとう")).toBe(0);
  await expect(history.locator("button, .ask-sky, dialog")).toHaveCount(0);
  await expect(history).toContainText("来週の案内を準備");
  await expect(reply).toContainText("どういたしまして");
});

test("初回はゆっくり移動し、回答中だけ相棒が首を傾げて星が光る。視差効果の軽減時は静止", async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({theme:"light"})));
  await setup(page,"hayate-thinking");
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{ release=resolve; });
  await page.route("**/api/tasks/ask",async route=>{
    await hold;
    await route.fallback();
  },{times:1});
  await page.goto("/app?thinking#tasks");
  const dialog=page.locator(".hayate-ask");
  const wait=dialog.locator(".hayate-thinking");
  const votes=dialog.getByRole("group",{name:"回答の評価"});
  const field=dialog.locator("form textarea");
  const enter=async (pause=false)=>{
    await field.fill("何ができるの？");
    return dialog.evaluate((el,pause)=>{
      el.querySelector("form")!.requestSubmit();
      const animations=el.getAnimations({subtree:true}).filter(a=>a.id.startsWith("hayate-chat-"));
      if (pause) for (const animation of animations) animation.pause();
      return animations.map(a=>({id:a.id,duration:a.effect?.getTiming().duration}));
    },pause);
  };
  await openHayateShortcut(page);
  try {
    const initial=await enter();
    expect(initial).toContainEqual({id:"hayate-chat-shift",duration:920});
    expect(initial).toHaveLength(3);
    await expect(wait).toHaveText("ハヤテが考えています");
    const bird=dialog.locator(".ask-sky img");
    await expect(bird).toHaveAttribute("src", "/brand/mascot.svg");
    await expect(bird).toHaveAttribute("alt", "");
    await expect(wait.locator("img")).toHaveCount(0);
    await readable(wait.locator("b"));
    await expect(field).toHaveValue("");
    await expect(dialog.locator("form [type=submit]")).toBeDisabled();
    await expect(votes).toHaveCount(0);
    const moving=()=>wait.evaluate(el=>el.getAnimations({subtree:true}).length);
    await expect.poll(moving).toBeGreaterThanOrEqual(3);
    await expect(bird).toHaveCSS("animation-name","hayate-ponder");
    await expect(dialog.locator(".ask-sky")).toHaveAttribute("aria-hidden","true");
    await dialog.evaluate(el=>Promise.allSettled(el.getAnimations({subtree:true}).filter(a=>a.id.startsWith("hayate-chat-")).map(a=>a.finished)));
    const box=await wait.boundingBox();
    for (const ms of [0,1020]) {
      await dialog.locator(".hayate-current").evaluate((el,time)=>el.getAnimations({subtree:true}).forEach(a=>{a.pause();a.currentTime=time;}),ms);
      expect(await wait.boundingBox()).toEqual(box);
      await capture(page,"thinking-"+ms,"allow");
    }
    await page.emulateMedia({reducedMotion:"reduce"});
    await expect.poll(moving).toBe(0);
    await expect(bird).toHaveCSS("animation-name","none");
    await expect(wait).toBeVisible();
  } finally { release(); }
  await expect(wait).toHaveCount(0);
  await expect(votes).toBeVisible();
  await expect(votes.getByRole("button")).toHaveCount(2);
  await expect(dialog.locator(".hayate-vote-panel")).toBeHidden();
  for(const button of await votes.getByRole("button").all()) {
    const size=await button.boundingBox();
    expect(size!.height).toBeGreaterThanOrEqual(44);
    expect(size!.width).toBeGreaterThanOrEqual(44);
  }
  await page.emulateMedia({reducedMotion:"no-preference"});
  expect(await enter()).toHaveLength(0);
  await confirmAsk(dialog);
  await dialog.getByRole("button",{name:"閉じる"}).click();
  await expect(dialog).toHaveCount(0);
  // Freeze the transition so a slow run cannot pass by waiting for it to finish.
  await openHayateShortcut(page);
  expect(await enter(true)).toHaveLength(3);
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect.poll(()=>dialog.evaluate(el=>el.getAnimations({subtree:true})
    .filter(a=>a.id.startsWith("hayate-chat-")).length)).toBe(0);
  await dialog.getByRole("button",{name:"閉じる"}).click();
  await expect(dialog).toHaveCount(0);
  await openHayateShortcut(page);
  expect(await enter()).toHaveLength(0);
});

test("Todo長押しから開いた会話の回答待ちは選択中の相棒を表示し、名前は一度だけ読み上げ対象にする", async ({page}) => {
  await page.addInitScript(() => localStorage.setItem("taka.display.v1", JSON.stringify({
    companion:"nagi", theme:"dark",
  })));
  await page.emulateMedia({reducedMotion:"reduce"});
  await setup(page,"todo-thinking-nagi");
  await page.goto("/app?thinking-nagi#todo");
  const dialog = await openHayate(page, true, "ナギ");
  const field = dialog.getByRole("textbox");
  const answer = dialog.locator(".hayate-answer");
  const wait = answer.locator(".hayate-thinking");
  let release!:()=>void;
  const hold = new Promise<void>(resolve => { release=resolve; });
  await page.route("**/api/tasks/ask", async route => { await hold; await route.fallback(); }, {times:1});
  try {
    await field.fill("こんにちは");
    await dialog.locator("form [type=submit]").tap();
    await expect(wait).toHaveText("ナギが考えています");
    await expect(answer).toHaveAttribute("aria-live","polite");
    const icon = dialog.locator(".hayate-current svg.ask-bird");
    await expect(icon).toHaveAttribute("data-companion-id","nagi");
    await expect(icon).toHaveAttribute("aria-hidden","true");
    await expect(wait.locator("img")).toHaveCount(0);
    await expect(dialog.locator(".ask-sky")).toHaveCount(1);
    await expect(wait.getByRole("img")).toHaveCount(0);
    await expect(wait).toMatchAriaSnapshot('- text: ナギが考えています');
    await readable(wait.locator("b"));
    expect(await wait.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(icon).toBeInViewport({ratio:1});
    expect(await wait.evaluate(el=>el.getAnimations({subtree:true}).length)).toBe(0);
    await capture(page,"thinking-nagi-320");
    await page.setViewportSize({width:1280, height:850});
    await capture(page,"thinking-nagi-pc");
    await expect(icon).toBeInViewport({ratio:1});
    expect(await wait.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally { release(); }
  await expect(answer).toContainText("こんにちは！ナギです");
  await expect(wait).toHaveCount(0);
});
