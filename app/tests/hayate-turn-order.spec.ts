import { expect, test, type Page } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { openHayate, openProposal } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";
import { setup, capture } from "./workflow";

async function delayedChat(page: Page, id:string, fail=false, withImage=false) {
  await setup(page,"sequence-"+id);
  const sent = await stubHayate(page);
  const hold = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const requests:string[]=[];
  page.on("request", r=>{
    if (r.url().endsWith("/ask") && r.method()==="POST") requests.push(r.postDataJSON().question);
  });
  await page.route("**/api/tasks/ask", async route=>{
    started.resolve();
    await hold.promise;
    if (fail) return route.fulfill({status:503,json:{error:"一時的なエラー"}});
    return route.fallback();
  },{times:1});
  const ready = page.waitForResponse(r=>new URL(r.url()).pathname==="/api/tasks/board" && r.ok());
  await page.goto("/app#todo");
  await ready;
  const chat = await openHayate(page,false);
  const field = chat.locator(".ask-message textarea");
  const send = chat.locator('button[type="submit"]');
  if (withImage) {
    const buffer = await page.screenshot();
    await chat.locator("input[type=file]").setInputFiles({name:"見本.png",mimeType:"image/png",buffer});
    await expect(chat.locator(".hayate-mark-button")).toBeEnabled();
  }
  await field.fill("こんにちは");
  await send.click();
  await started.promise;
  return {chat,field,send,requests,sent,release:hold.resolve,answer:chat.locator(".hayate-answer")};
}

for (const width of [390,320,1280]) test.describe(String(width),()=>{
  test.use({isMobile:width<800,hasTouch:width<800});
  test("先の回答を履歴に入れてから次の質問を一度だけ送る "+width, async ({page})=>{
    await page.setViewportSize({width,height:844});
    await seedDisplay(page,width===320 ? {theme:"dark",textSize:"largest"} : {theme:"light"});
    if(width===320) await page.emulateMedia({reducedMotion:"reduce"});
    const {chat,field,send,requests,sent,release,answer}=await delayedChat(page,String(width));
    try {
      await field.fill("ありがとう");
      await expect(send).toBeEnabled();
      if(width===1280) await field.press("Control+Enter");
      else await send.tap();
      await send.evaluate((button:HTMLButtonElement)=>button.click());
      await expect(chat.locator(".hayate-thinking")).toBeVisible();
      const cancel = chat.getByRole("button",{name:"送信を取り消す"});
      expect((await cancel.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await chat.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      await expect(send).toBeDisabled();
      await expect(chat.getByText("回答後に送信",{exact:true})).toBeVisible();
      expect(requests).toEqual(["こんにちは"]);
      await capture(page,"waiting-"+width);
    } finally {release();}
    await expect(answer).toContainText("どういたしまして");
    expect(requests).toEqual(["こんにちは","ありがとう"]);
    expect(sent[1].conversationId).toBe(sent[0].conversationId);
    expect(sent[1].history).toEqual([{question:"こんにちは",answer:"こんにちは！ハヤテです。"}]);
    const turns=chat.locator(".hayate-chat-turn");
    await expect(turns).toHaveCount(1);
    await expect(turns).toContainText("こんにちは！ハヤテです。");
    await expect(field).toHaveValue("");
    await capture(page,"answered-"+width);
  });
});

test("入力だけでは先の応答を破棄せず、次の文は下書きのまま残す",async({page})=>{
  const {field,send,answer,requests,release}=await delayedChat(page,"draft");
  try { await field.fill("まだ送らない"); } finally { release(); }
  await expect(answer).toContainText("こんにちは！ハヤテです。");
  await expect(field).toHaveValue("まだ送らない");
  await expect(send).toBeEnabled();
  expect(requests).toEqual(["こんにちは"]);
});

test("先の通信失敗時は両方を保ち、再試行後も後続は自動送信しない",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const {chat,field,send,answer,requests,sent,release}=await delayedChat(page,"retry",true);
  try {
    await field.fill("ありがとう");
    await send.click();
  } finally {release();}
  await expect(answer).toContainText("回答を取得できません");
  await expect(field).toHaveValue("こんにちは");
  await expect(chat.locator(".hayate-next")).toContainText("次の下書き：ありがとう");
  await capture(page,"retry-390");
  await send.evaluate((button:HTMLButtonElement)=>{ button.click(); button.click(); });
  await expect(answer).toContainText("こんにちは！ハヤテです。");
  await expect(field).toHaveValue("ありがとう");
  expect(requests).toEqual(["こんにちは","こんにちは"]);
  await expect(chat.locator(".hayate-chat-history")).toBeEmpty();
  await send.click();
  await expect(answer).toContainText("どういたしまして");
  expect(sent[1].history).toHaveLength(1);
});

test("待機中に取り消し・再編集した文は送信しない",async({page})=>{
  const {chat,field,send,answer,requests,release}=await delayedChat(page,"cancel");
  try {
    await field.fill("ありがとう");
    await send.click();
    await chat.getByRole("button",{name:"送信を取り消す"}).click();
    await expect(field).toHaveValue("ありがとう");
    await send.click();
    await field.fill("書き直し中");
    await expect(chat.locator(".hayate-next")).toBeHidden();
  } finally {release();}
  await expect(answer).toContainText("こんにちは！ハヤテです。");
  await expect(field).toHaveValue("書き直し中");
  expect(requests).toEqual(["こんにちは"]);
});

test("閉じた相談の待機文や応答を次の会話へ渡さない",async({page})=>{
  const {chat,field,send,requests,sent,release}=await delayedChat(page,"close");
  const ended=page.waitForResponse(r=>r.url().endsWith("/ask"));
  try {
    await field.fill("破棄対象");
    await send.click();
    await chat.getByRole("button",{name:"閉じる",exact:true}).click();
    await page.getByRole("button",{name:"破棄して閉じる"}).click();
    await expect(chat).toHaveCount(0);
    await openHayate(page,false);
  } finally {release();}
  await (await ended).finished();
  await expect(field).toHaveValue("");
  await field.fill("ありがとう");
  await send.click();
  await expect(chat.locator(".hayate-answer")).toContainText("どういたしまして");
  expect(requests).toEqual(["こんにちは","ありがとう"]);
  expect(sent[1].conversationId).not.toBe(sent[0].conversationId);
  expect(sent[1].history).toBeUndefined();
  await expect(chat.locator(".hayate-chat-history")).toBeEmpty();
});

test("先の画像は待機文に再添付せず、作成には別途確認が必要",async({page})=>{
  let writes=0;
  page.on("request",r=>{
    if(r.method()==="POST" && r.url().endsWith("/requests")) writes++;
  });
  const {chat,field,send,sent,release}=await delayedChat(page,"image",false,true);
  try {
    await field.fill("来週の案内を準備したい");
    await send.click();
  } finally {release();}
  await openProposal(chat);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toMatchObject({images:[{mimeType:"image/png"}]});
  expect(sent[1]).not.toHaveProperty("images");
  await expect(chat.locator(".hayate-chat-history .hayate-chat-images img")).toHaveCount(1);
  expect(writes).toBe(0);
  await chat.getByRole("button",{name:"今回は作らない"}).click();
  expect(writes).toBe(0);
});

for (const key of ["boardId","currentUserId"] as const) {
  test("返信待ちに "+key+" が変わると古い回答と後続の作成依頼を破棄", async ({page}) => {
    const {chat,field,send,requests,release} = await delayedChat(page,key.toLowerCase());
    try {
      await field.fill("タスクを作成して");
      await send.click();
      await expect(chat.getByText("回答後に送信",{exact:true})).toBeVisible();
      await page.evaluate(key => {
        const board = (window as unknown as {takaBoard:Record<string,()=>string>}).takaBoard;
        board[key] = () => "another-session";
      },key);
    } finally {release();}
    await expect(chat).toHaveCount(0);
    expect(requests).toEqual(["こんにちは"]);
  });
}
