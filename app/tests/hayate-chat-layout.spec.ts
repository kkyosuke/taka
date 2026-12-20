import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";

test.beforeEach(async ({page}) => { await stubHayate(page); });

test.use({ viewport: { width: 320, height: 800 }, hasTouch: true, isMobile: true });

test("最初の送信で相棒が上へ移動し、履歴だけがスクロールする", async ({ page }, info) => {
  await setup(page, "hayate-scroll-chat");
  await page.goto("/#todo");
  const launch = page.locator("#ask-hayate");
  await launch.click();
  const dialog = page.locator(".hayate-ask");
  const pane = dialog.getByRole("region", { name: "会話の履歴" });
  const input = dialog.getByRole("textbox");
  const bird = dialog.locator(".ask-sky img");
  const before = (await bird.boundingBox())!;
  await input.fill("こんにちは");
  await expect(dialog).not.toHaveAttribute("data-conversation");
  await expect(pane).toBeHidden();
  await input.dispatchEvent("compositionstart");
  await input.press("Enter");
  await expect(dialog).not.toHaveAttribute("data-conversation");
  await input.dispatchEvent("compositionend");
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(dialog).toHaveAttribute("data-conversation", "");
  await expect(pane).toBeVisible();
  await expect(dialog.locator(".hayate-answer")).toContainText("こんにちは");
  await expect.poll(async () => (await bird.boundingBox())!.height).toBeLessThan(50);
  expect((await bird.boundingBox())!.y).toBeLessThan(before.y);
  for (const text of Array.from({ length: 9 }, (_, i) => i % 2 ? "ありがとう" : "何ができるの？")) {
    await input.fill(text);
    await expect(pane.getByText("こんにちは", { exact:true })).toBeVisible();
    await input.press("Enter");
    await confirmAsk(dialog);
  }
  await expect(pane.locator(".hayate-chat-history .hayate-chat-turn")).toHaveCount(9);
  await input.fill("来週の案内を準備するタスクを作成して");
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-task-snapshot")).toBeVisible();
  await input.fill("来週の資料を準備するタスクを作成して");
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-task-snapshot")).toHaveCount(1);
  await expect(dialog.locator(".hayate-task-snapshot")).toHaveText("来週の資料を準備するタスクを作成して");
  await expect(pane.locator(".hayate-chat-history")).toContainText("来週の案内を準備するタスクを作成して");
  await input.fill("ありがとう");
  await input.press("Enter");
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
  await launch.click();
  await expect(pane).toBeHidden();
  await input.fill("ありがとう");
  await input.press("Enter");
  await confirmAsk(dialog);
  await expect(pane).toBeVisible();
  await expect(pane.locator(".hayate-chat-history")).toBeEmpty();
  expect(await bird.evaluate(el => el.getAnimations().some(a => a.id === "hayate-chat-shift"))).toBe(false);
});

test("初回はゆっくり移動し、星と点が回答中だけ動く。視差効果の軽減時は静止", async ({page})=>{
  await page.setViewportSize({width:390,height:844});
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
  await page.locator("#ask-hayate").click();
  try {
    const initial=await enter();
    expect(initial).toContainEqual({id:"hayate-chat-shift",duration:920});
    expect(initial).toHaveLength(3);
    await dialog.locator("[data-gemini]").click();
    await expect(wait).toHaveText("ハヤテが考えています");
    await expect(field).toHaveValue("");
    await expect(dialog.locator("form [type=submit]")).toBeDisabled();
    await expect(votes).toHaveCount(0);
    const moving=()=>wait.evaluate(el=>el.getAnimations({subtree:true}).length);
    await expect.poll(moving).toBeGreaterThanOrEqual(3);
    await capture(page,"thinking");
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
  await page.locator("#ask-hayate").click();
  expect(await enter(true)).toHaveLength(3);
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect.poll(()=>dialog.evaluate(el=>el.getAnimations({subtree:true})
    .filter(a=>a.id.startsWith("hayate-chat-")).length)).toBe(0);
  await dialog.getByRole("button",{name:"閉じる"}).click();
  await expect(dialog).toHaveCount(0);
  await page.locator("#ask-hayate").click();
  expect(await enter()).toHaveLength(0);
});
