import { openHayate, openHayateShortcut } from "./hayate-quick";
import { readable } from "./contrast";
import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";

test.beforeEach(async ({page}) => { await stubHayate(page); });

test.use({ viewport: { width: 320, height: 800 }, hasTouch: true, isMobile: true });

test("最初の送信で相棒が上へ移動し、履歴だけがスクロールする", async ({ page }, info) => {
  await setup(page, "hayate-scroll-chat");
  await page.goto("/#todo");
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  const pane = dialog.getByRole("region", { name: "会話の履歴" });
  const input = dialog.getByRole("textbox");
  const bird = dialog.locator(".ask-sky img");
  const before = (await bird.boundingBox())!;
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
  await expect.poll(async () => (await bird.boundingBox())!.height).toBeLessThan(50);
  expect((await bird.boundingBox())!.y).toBeLessThan(before.y);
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
  await page.goto("/?thinking#tasks");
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
    await expect(wait.locator("img")).toHaveAttribute("src", "/brand/mascot.svg");
    await expect(wait.locator("img")).toHaveAttribute("alt", "");
    await readable(wait.locator("b"));
    await expect(field).toHaveValue("");
    await expect(dialog.locator("form [type=submit]")).toBeDisabled();
    await expect(votes).toHaveCount(0);
    const moving=()=>wait.evaluate(el=>el.getAnimations({subtree:true}).length);
    await expect.poll(moving).toBeGreaterThanOrEqual(3);
    await expect(wait.locator("img")).toHaveCSS("animation-name","hayate-ponder");
    await expect(wait.locator(".thought-sky")).toHaveAttribute("aria-hidden","true");
    await dialog.evaluate(el=>Promise.allSettled(el.getAnimations({subtree:true}).filter(a=>a.id.startsWith("hayate-chat-")).map(a=>a.finished)));
    const box=await wait.boundingBox();
    for (const ms of [0,1020]) {
      await wait.evaluate((el,time)=>el.getAnimations({subtree:true}).forEach(a=>{a.pause();a.currentTime=time;}),ms);
      expect(await wait.boundingBox()).toEqual(box);
      await capture(page,"thinking-"+ms,"allow");
    }
    await page.emulateMedia({reducedMotion:"reduce"});
    await expect.poll(moving).toBe(0);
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
  await page.goto("/?thinking-nagi#todo");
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
    const icon = wait.locator("img");
    await expect(icon).toHaveAttribute("src","/brand/nagi.svg");
    await expect(icon).toHaveAttribute("alt","");
    await expect.poll(() => icon.evaluate(img => img instanceof HTMLImageElement ? img.naturalWidth : 0)).toBeGreaterThan(0);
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
