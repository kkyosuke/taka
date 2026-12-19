import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";

test("ハヤテに直接質問し、外部送信に同意した場合だけ質問を送る", async ({ page }) => {
  const { ask } = await setup(page, "ask-hayate");
  const id = await ask("週末のイベント告知を確認");
  const sent: unknown[] = [];
  await page.route("**/api/tasks/board", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), hayateUsesGemini:true } });
  });
  await page.route("**/api/tasks/ask", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { answer: "参考データの回答" } });
  });
  await page.reload();
  await expect(page.locator("#cards h1")).toBeVisible();
  await page.locator("#ask-hayate").click();
  const dialog = page.getByRole("dialog", {name:"ハヤテに聞く"});
  const field = dialog.getByRole("textbox");
  const submit = dialog.getByRole("button",{name:"質問する",exact:true});
  await expect(dialog.locator("section")).toBeHidden();
  await expect(submit).toBeVisible();
  await expect(submit).toBeDisabled();
  await expect(field).toHaveValue("");
  expect(await field.getAttribute("placeholder")).toBeNull();
  await expect(dialog.getByRole("button",{name:"音声入力"})).toBeVisible();
  await dialog.locator("img").evaluate((image:HTMLImageElement)=>image.decode());
  for (const width of [390,320,1280]) {
    await page.setViewportSize({width,height:844});
    await capture(page,"ask-"+width);
    const size = await dialog.locator("img").boundingBox();
    expect(size!.height).toBeGreaterThan(330);
    expect(await dialog.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await page.setViewportSize({width:390,height:844});
  await field.fill("いま何から始める？");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(dialog.locator("details")).toContainText("直近3件");
  expect(sent).toEqual([]);
  await dialog.locator("[data-gemini]").click();
  await expect(dialog.locator(".hayate-answer")).toContainText("参考データの回答");
  expect(sent).toEqual([{question:"いま何から始める？",consent:true}]);
  await field.fill("止まっている仕事は？");
  await field.press("Enter");
  await expect(dialog.locator(".hayate-answer")).toContainText("AIの停滞　0件");
  await field.fill("朝のレポート");
  await field.press("Enter");
  await expect(dialog.locator(".hayate-answer").first()).toContainText("おはようございます");
  await field.fill("判断待ち");
  await field.press("Enter");
  await expect(dialog.locator(".hayate-answer")).toContainText("判断待ち　1件");
  await capture(page,"ask-reply");
  await page.setViewportSize({ width: 1280, height: 800 });
  await dialog.locator("a").click();
  await expect(page).toHaveURL(new RegExp(id + "$"));
  expect(sent).toHaveLength(1);
});

test("音声認識の結果を編集してから質問できる",async ({page})=>{
  await page.addInitScript(()=>{
    Object.assign(window,{SpeechRecognition:class {
      start() {
        const r=this as unknown as {onresult:(event:object)=>void;onend:()=>void};
        r.onresult({resultIndex:0,results:[[{transcript:"今日の期限"}]]});
        r.onend();
      }
    }});
  });
  const {ask}=await setup(page,"voice-ask-hayate");
  await ask("今週の振り返り");
  await page.reload();
  await expect(page.locator("#cards h1")).toBeVisible();
  await page.locator("#ask-hayate").click();
  const dialog=page.locator(".hayate-ask");
  page.once("dialog",d=>d.accept());
  await dialog.getByRole("button",{name:"音声入力"}).click();
  await expect(dialog.getByRole("textbox")).toHaveValue("今日の期限");
  await expect(dialog.locator("section")).toBeHidden();
  await dialog.getByRole("textbox").fill("今日の判断待ちは？");
  await dialog.getByRole("button",{name:"質問する"}).click();
  await expect(dialog.locator(".hayate-answer")).toContainText("今週の振り返り");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("会話中だけ文脈を共有し、ツールで検索・集計・作成確認を行う", async ({page}) => {
  const { ask } = await setup(page, "hayate-tools");
  await ask("公開資料");
  const calls: {question:string; history?: {question:string;answer:string}[]}[] = [];
  const results = [
    { tool:"search_tasks", value:"公開" },
    { tool:"show_group", value:"判断待ち" },
    { tool:"suggest_task", value:"公開資料を校正する" },
    { answer:"新しい会話です" },
  ];
  await page.route("**/api/tasks/board", async route => {
    const response = await route.fetch();
    await route.fulfill({response, json:{...await response.json(), hayateUsesGemini:true}});
  });
  await page.route("**/api/tasks/ask", route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({json:results.shift()});
  });
  let writes = 0;
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/requests")) writes++;
  });
  await page.reload();
  await expect(page.locator("#cards h1")).toBeVisible();
  const dialog = page.locator(".hayate-ask");
  const field = dialog.getByRole("textbox");
  const answer = dialog.locator(".hayate-answer");
  const submit = async (text:string) => {
    await field.fill(text);
    await field.press("Enter");
  };
  const confirm = dialog.locator("[data-gemini]");
  await page.locator("#ask-hayate").click();
  await submit("こんにちは！");
  await expect(answer).toContainText("こんにちは！ハヤテです");
  await expect(field).toHaveValue("");
  await expect(confirm).toBeHidden();
  await capture(page,"hayate-hello");
  await submit("ありがとう！");
  await expect(answer).toContainText("どういたしまして");
  await submit("何ができるの？");
  await expect(answer).toContainText("タスクを作成");
  await submit("先ほどの資料はどこ？");
  await capture(page,"hayate-consent");
  expect(calls).toHaveLength(0);
  await confirm.click();
  await expect(answer).toContainText("公開資料");
  expect(calls[0].history?.map(h => h.question)).toEqual(["こんにちは！","ありがとう！","何ができるの？"]);
  await submit("返事が必要なのは？");
  await confirm.click();
  await expect(answer).toContainText("判断待ち");
  expect(calls[1].history).toHaveLength(3);
  expect(calls[1].history?.at(-1)?.answer).toContain("公開資料");
  await submit("それを校正するタスクを作成して");
  await confirm.click();
  await expect(dialog.locator(".hayate-task-snapshot")).toHaveText("公開資料を校正する");
  await capture(page,"hayate-proposal");
  expect(writes).toBe(0);
  await dialog.getByRole("button",{name:"閉じる"}).click();
  await expect(dialog).toHaveCount(0);
  await page.locator("#ask-hayate").click();
  await expect(field).toHaveValue("");
  await expect(dialog.locator("section")).toBeHidden();
  await submit("さっきの話は？");
  await confirm.click();
  await expect(answer).toContainText("新しい会話です");
  expect(calls[3].history).toBeUndefined();
});

test("Gemini未設定でも挨拶と検索が動き、自由質問には使える機能を案内する", async ({page}) => {
  await page.setViewportSize({width:1280,height:800});
  await setup(page, "hayate-unavailable");
  await page.reload();
  await page.locator("#ask-hayate").click();
  const dialog = page.locator(".hayate-ask");
  const field = dialog.getByRole("textbox");
  for (const [input, expected] of [
    ["こんにちは！","こんにちは"],
    ["存在しない資料を探して","検索結果　0件"],
    ["何から始めるとよさそう？","今はGeminiに接続できません"],
  ]) {
    await field.fill(input);
    await field.press("Enter");
    await expect(dialog.locator(".hayate-answer")).toContainText(expected);
    await expect(dialog.locator("[data-gemini]")).toHaveCount(0);
    if (input === "こんにちは！") await capture(page,"hayate-hello-desktop");
  }
});

test("ボードの初回取得中も挨拶を返し、同じ画面で読込後に検索・作成確認できる",async ({page})=>{
  await setup(page,"early-hayate");
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route("**/api/tasks/board",async route=>{
    const response=await route.fetch();
    await gate;
    await route.fulfill({response});
  });
  try {
    await page.reload();
    await page.locator("#ask-hayate").click();
    const dialog=page.locator(".hayate-ask");
    const field=dialog.getByRole("textbox");
    const submit=async (text:string)=>{ await field.fill(text); await field.press("Enter"); };
    await submit("こんにちは！");
    await expect(dialog.locator(".hayate-answer")).toContainText("こんにちは！");
    await capture(page,"early-hello");
    await submit("使い方");
    await expect(dialog.locator(".hayate-answer")).toContainText("タスクを検索");
    await submit("架空資料を探して");
    release();
    await expect(dialog.locator(".hayate-answer")).toContainText("検索結果　0件");
    await submit("資料を作成して");
    await expect(dialog.locator(".hayate-task-confirm")).toBeVisible();
    await expect(dialog.locator("[data-gemini]")).toHaveCount(0);
  } finally { release(); }
});
