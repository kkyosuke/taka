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
