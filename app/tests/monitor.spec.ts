import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test, type Page } from "@playwright/test";
import { authenticate } from "./task-client";
import { capture } from "./workflow";

async function operator(page:Page, ip:number) {
  await page.setExtraHTTPHeaders({"x-forwarded-for":"192.0.2."+ip});
  await authenticate(page,"operator@example.test");
  const title=page.getByRole("heading",{level:1});
  await expect(title).toHaveText(/アカウント設定|ご利用前の確認|改定内容のご確認/);
  if ((await title.textContent()) !== "アカウント設定") {
    // A previous legal revision can require consent to only one document.
    for (const box of await page.getByRole("checkbox").all()) await box.check();
    await page.getByRole("button",{name:"同意して続ける"}).click();
    await expect(title).toHaveText("アカウント設定");
  }
}

test("質問失敗時の番号で障害を調査し、会話本文をログに残さない",async ({page})=>{
  await operator(page,191);
  await page.route("**/api/tasks/board",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),hayateUsesGemini:true}});
  });
  await page.goto("/");
  await expect(page.locator("#ask-hayate")).toBeVisible();
  await page.waitForFunction(() => (window as Window & {takaBoard?:{boardId:()=>string}}).takaBoard?.boardId());
  await page.locator("#ask-hayate").click();
  const dialog=page.locator(".hayate-ask");
  await dialog.getByRole("textbox").fill("今から何を始めよう？");
  await dialog.getByRole("textbox").press("Enter");
  const answer=page.waitForResponse(r=>r.url().endsWith("/api/tasks/ask"));
  await dialog.locator("[data-gemini]").click();
  const response=await answer;
  expect(response.status()).toBe(503);
  const id=response.headers()["x-taka-trace"];
  expect(id).toMatch(/^[a-f0-9-]{36}$/);
  await expect(dialog.locator(".hayate-answer")).toContainText(id);
  await expect(dialog.getByRole("textbox")).toHaveValue("今から何を始めよう？");
  await expect(dialog.locator(".hayate-thinking")).toHaveCount(0);
  await capture(page,"receipt");
  await page.setViewportSize({width:1280,height:850});
  await page.goto("/admin/logs");
  await page.getByRole("searchbox").fill(id);
  const row=page.getByRole("row").filter({hasText:"tasks.503"});
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await row.getByRole("button").click();
  await page.getByRole("button",{name:"障害の詳細を開く"}).click();
  await expect(page.getByRole("dialog")).toContainText("AI_NOT_CONFIGURED");
  await expect(page.getByRole("dialog")).not.toContainText("今から何を");
  await capture(page,"diagnosis");
});

test("管理画面で定期処理と返信後の再開待ちを確認できる",async ({page})=>{
  await operator(page,192);
  await page.goto("/admin");
  const panel=page.locator(".operations");
  await expect(panel).toContainText("通知配信");
  await expect(panel).toContainText("返信後1時間以上");
  await expect(page.locator(".service-alerts .checked")).toContainText("監視の最終確認");
  for(const width of [390,1280]) {
    await page.setViewportSize({width,height:900});
    await panel.evaluate(el=>el.scrollIntoView({block:"center"}));
    await expect(panel).toBeInViewport();
    await capture(page,"health-"+width);
  }
});

test("端末の改善統計は任意で質問を含まず、閉じたら選択をリセットする",async ({page})=>{
  await stubHayate(page);
  await operator(page,193);
  const samples:Record<string,unknown>[]=[];
  page.on("request",r=>{if (r.url().endsWith("/api/tasks/signal")) samples.push(r.postDataJSON());});
  await page.goto("/");
  const open=page.locator("#ask-hayate");
  await expect(open).toBeVisible();
  await page.waitForFunction(() => (window as Window & {takaBoard?:{boardId:()=>string}}).takaBoard?.boardId());
  await open.click();
  const dialog=page.locator(".hayate-ask");
  const ask=async(text:string)=>{
    await dialog.getByRole("textbox").fill(text);
    await dialog.getByRole("textbox").press("Enter");
    await confirmAsk(dialog);
  };
  await ask("こんにちは！");
  await expect(dialog.locator(".hayate-answer")).toContainText("こんにちは");
  expect(samples).toHaveLength(0);
  await capture(page,"opt-in");
  const votes=dialog.getByRole("group",{name:"回答の評価"});
  const up=votes.getByRole("button",{name:"いいね"});
  const down=votes.getByRole("button",{name:"よくないね"});
  await expect(votes.getByRole("button")).toHaveCount(2);
  await expect(dialog.locator(".hayate-vote-panel")).toBeHidden();
  await down.click();
  await dialog.getByRole("button",{name:"やめる"}).click();
  expect(samples).toHaveLength(0);
  await up.click();
  const send=dialog.getByRole("button",{name:"評価を送る"});
  await send.click();
  await expect(votes).toContainText("送信済み");
  await expect(up).toBeDisabled();
  expect(samples).toMatchObject([{kind:"feedback",route:"ask",outcome:"positive"}]);
  await ask("こんにちは！");
  await down.click();
  await dialog.getByLabel("本来の目的").selectOption("help");
  await dialog.getByText("改善用の統計（任意）",{exact:true}).click();
  await expect(dialog.locator("[data-enable]")).not.toBeChecked();
  await dialog.locator("[data-enable]").check();
  await capture(page,"feedback");
  expect(samples).toHaveLength(1);
  await send.click();
  await expect(votes).toContainText("送信済み");
  await expect.poll(()=>samples.length).toBe(3);
  expect(samples).toEqual(expect.arrayContaining([
    expect.objectContaining({kind:"intent",route:"ask"}),
    expect.objectContaining({kind:"feedback",route:"ask",outcome:"help"}),
  ]));
  for(let i=0;i<5;i++) {
    const done=page.waitForResponse(r=>r.url().endsWith("/api/tasks/signal"));
    await ask("架空資料を探して");
    expect((await (await done).json()).counted).toBe(true);
  }
  expect(JSON.stringify(samples)).not.toMatch(/架空資料|こんにちは/);
  await dialog.locator("[data-stop]").click();
  await ask("ありがとう");
  await down.click();
  await send.click();
  await expect(votes).toContainText("送信済み");
  expect(samples.at(-1)).toMatchObject({kind:"feedback",outcome:"negative"});
  expect(samples).toHaveLength(9);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await open.click();
  await ask("こんにちは！");
  await expect(up).toBeEnabled();
  await expect(dialog.locator("[data-stop],[data-enable]")).toHaveCount(0);
  expect(samples).toHaveLength(9);
  await page.setViewportSize({width:1280,height:840});
  await page.goto("/admin");
  const panel=page.locator(".quality:not(.measured)");
  await expect(panel).toContainText("検索 ／ 0件");
  await panel.evaluate(el=>el.scrollIntoView({block:"center"}));
  await capture(page,"quality");
});

test("相談と担当振り分けの概算を単価から別々に試算する",async ({page})=>{
  await operator(page,194);
  await page.route("**/api/admin?section=dashboard*",async route=>{
    const response=await route.fetch();
    const json=await response.json();
    json.data.performance=["ask","intake"].map((channel,i)=>({
      channel,version:"gemini-flash-lite-latest / prompt 1",n:12,p50:500,p95:4000,
      usage:{measured:10,input:100000*(i+1),output:10000},
    }));
    await route.fulfill({response,json});
  });
  await page.goto("/admin");
  const panel=page.locator(".measured");
  await expect(panel).toContainText("使用量不明 2件");
  await page.getByLabel(/入力単価/).fill("100");
  await page.getByLabel(/出力単価/).fill("300");
  await expect(panel.locator("output")).toHaveText(["概算 13 円","概算 23 円"]);
  for (const width of [390,1280]) {
    await page.setViewportSize({width,height:950});
    await panel.evaluate(el=>el.scrollIntoView({block:"center"}));
    await capture(page,"cost-"+width);
  }
  await page.getByLabel(/入力単価/).fill("-1");
  await expect(panel.locator("output").first()).toContainText("入力してください");
});

test("通知処理と独立して異常と復旧を表示し、監視取得失敗は不明にする",async ({page})=>{
  await operator(page,195);
  let phase=0;
  await page.route("**/api/admin?section=alerts",async route=>{
    if (phase===2) return route.fulfill({status:503,json:{}});
    const response=await route.fetch();
    const json=await response.json();
    expect(json.data.jobs).toHaveLength(3);
    const now=json.data.at;
    json.data.incidents=[{operation:"tasks.ask",opened:now-300000,
      reason:"AI_UPSTREAM_429",total:20,errors:5,recovered:phase?now:null},
      {operation:"notifications",opened:now-300000,
       reason:"JOB_OVERDUE",total:null,errors:null,recovered:phase?now:null}];
    await route.fulfill({response,json});
  });
  await page.goto("/admin");
  const panel=page.locator(".service-alerts");
  await expect(panel.locator(".issue")).toHaveCount(2);
  await expect(panel).toContainText("5xx 5 件 ／ 20 件");
  await expect(panel).toContainText("通知配信");
  await capture(page,"alerts");
  await page.setViewportSize({width:1280,height:860});
  await capture(page,"warnings");
  phase=1;
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(panel.locator(".resolved")).toHaveCount(2);
  await expect(panel.locator(".issue")).toHaveCount(0);
  await capture(page,"recovery");
  phase=2;
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(panel).toContainText("状態は不明");
});
