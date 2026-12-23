import { openHayate } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";
import { test, expect } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { setup, capture } from "./workflow";

test("回答前に本文と画像を同時に表示し、失敗後に外せる（320 / 390 / 1280px）", async ({page}) => {
  await setup(page, "quick-photo");
  const sent = await stubHayate(page, () => ({text:"確認しました。"}));
  for (const width of [320, 390, 1280] as const) {
    const sentBefore = sent.length;
    await page.setViewportSize({width,height:844});
    await page.emulateMedia({reducedMotion:width === 320 ? "reduce" : "no-preference"});
    await seedDisplay(page, {
      theme:width === 320 ? "dark" : "light", textSize:width === 320 ? "largest" : "standard",
    });
    await page.goto("/app?quick-photo=" + width + "#todo");
    const chat = await openHayate(page, false);
    const buffer = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#ddf1ff";
      ctx.fillRect(0,0,300,150);
      ctx.fillStyle = "#1361cb";
      ctx.font = "bold 26px sans-serif";
      ctx.fillText("春の展示会",30,60);
      ctx.font = "18px sans-serif";
      ctx.fillText("4月10日　10:00 開場",30,110);
      return canvas.toDataURL().split(",")[1];
    });
    const file = {name:"告知.png",mimeType:"image/png",buffer:Buffer.from(buffer,"base64")};
    const picker = chat.locator("input[type=file]");
    if (width === 390) {
      await picker.setInputFiles({...file,buffer:Buffer.from("invalid")});
      await expect(chat.locator(".hayate-attach-error")).toContainText("画像を読み込めませんでした");
      await expect(chat.locator(".hayate-attach-list")).toBeHidden();
      expect(sent).toHaveLength(sentBefore);
    }
    await picker.setInputFiles(file);
    await chat.locator("textarea").fill("開場は何時ですか？");
    const send = chat.locator("form [type=submit]");
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/tasks/ask", async route => {
      await hold;
      await route.abort();
    }, {times:1});
    const photo = chat.locator(".hayate-chat-images img");
    try {
      await send.click();
      await expect(chat.locator(".hayate-chat-prompt")).toHaveText("開場は何時ですか？");
      await expect(photo).toBeVisible({timeout:3500});
      await expect(chat.locator(".hayate-attach-list")).toBeHidden();
      await expect.poll(() => photo.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      await capture(page, "immediate-" + width);
    } finally { release(); }
    await expect(chat.locator(".hayate-answer")).toContainText("回答を取得できませんでした");
    await expect(photo).toHaveCount(0);
    await expect(chat.locator(".hayate-chat-prompt")).toBeHidden();
    await chat.getByRole("button",{name:"告知.png を添付から外す"}).click();
    await expect(chat.locator("textarea")).toHaveValue("開場は何時ですか？");
    await chat.locator("textarea").fill("質問を変更します");
    await send.click();
    await expect(chat.locator(".hayate-answer")).toContainText("確認しました");
    await expect(chat.locator(".hayate-chat-history")).toBeEmpty();
    expect(sent[sentBefore]).not.toHaveProperty("images");
    await expect(photo).toHaveCount(0);

    if (width === 390) {
      await picker.setInputFiles(file);
      await chat.locator("textarea").fill("続き");
      const pending = page.waitForRequest("**/api/tasks/ask");
      let finish!: () => void;
      const wait = new Promise<void>(resolve => { finish = resolve; });
      await page.route("**/api/tasks/ask", async route => {
        await wait;
        await route.fulfill({json:{text:"遅れた回答"}});
      }, {times:1});
      try {
        await send.click();
        await pending;
        await expect(photo).toBeVisible();
        await chat.getByRole("button",{name:"閉じる",exact:true}).click();
        await page.getByRole("button",{name:"破棄して閉じる"}).click();
        await expect(chat).toBeHidden();
        await openHayate(page, false);
      } finally { finish(); }
      await expect(photo).toHaveCount(0);
      await expect(chat.locator(".hayate-answer")).toBeEmpty();
    }
  }
});
