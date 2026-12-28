import { openHayateShortcut, openProposal } from "./hayate-quick";
import { stubHayate, confirmAsk, call } from "./hayate-provider";
import { test, expect } from "@playwright/test";
import { readable, setDarkMode } from "./contrast";
import { setup, capture, fetchUnconditional } from "./workflow";

test("ハヤテの初回・続きの質問は送信操作ごとに1回だけ送り、確認を重ねない", async ({ page }) => {
  const { ask } = await setup(page, "ask-hayate");
  const id = await ask("週末のイベント告知を確認");
  const sent = await stubHayate(page);
  await page.goto("/app");
  await expect(page.locator("#cards h1")).toBeVisible();
  await openHayateShortcut(page);
  const dialog = page.getByRole("dialog", {name:"ハヤテに聞く"});
  const field = dialog.getByRole("textbox");
  const submit = dialog.getByRole("button",{name:"質問する",exact:true});
  await expect(dialog.locator("section")).toBeHidden();
  await expect(submit).toBeVisible();
  await expect(submit).toBeDisabled();
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("placeholder", "メッセージ");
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
  await field.fill("何ができるの？");
  await expect(submit).toBeEnabled();
  await expect(dialog.locator(".hayate-attach-list")).toBeHidden();
  await expect(dialog.locator("form")).not.toContainText("Gemini", { useInnerText: true });
  const dataInfo = dialog.getByLabel("送信データについて", { exact:true });
  const dataPanel = dialog.locator(".ask-data-info-panel");
  await expect(dataPanel).toBeHidden();
  await dataInfo.focus();
  await page.keyboard.press("Enter");
  await expect(dataPanel).toBeVisible();
  await expect(dataPanel).toContainText("相棒 AI での回答生成のために送信します");
  await expect(dataPanel).not.toContainText(/Gemini|Cloudflare/i);
  await expect(dataPanel).toContainText("今回の添付画像（書き込みを含む）");
  expect(sent).toEqual([]);
  await field.focus();
  await expect(dataPanel).toBeHidden();
  await field.blur();
  expect(sent).toEqual([]);
  await submit.click();
  await expect(dialog.getByRole("button", { name: "同意して質問を送る" })).toHaveCount(0);
  await expect(dialog.locator(".hayate-answer")).toContainText("タスクを作成したり");
  expect(sent).toMatchObject([{question:"何ができるの？",consent:true}]);
  await field.fill("止まっている仕事は？");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toContainText("AIの停滞　0件");
  expect(sent.map(({question}) => question)).toEqual(["何ができるの？", "止まっている仕事は？"]);
  await field.fill("朝のレポート");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer").first()).toContainText("おはようございます");
  await field.fill("判断待ち");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toContainText("判断待ち　1件");
  await capture(page,"ask-reply");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(dialog.locator(".hayate-chat-history a").filter({ hasText:"週末のイベント告知を確認" })).toHaveCount(1);
  await dialog.locator(".hayate-answer a").click();
  await expect(dialog.locator(".hayate-workspace")).toContainText("週末のイベント告知を確認");
  await dialog.getByRole("button", {name:"タスク詳細を開く"}).click();
  await expect(page).toHaveURL(new RegExp(id + "$"));
  expect(sent).toHaveLength(4);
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
  await stubHayate(page);
  const {ask}=await setup(page,"voice-ask-hayate");
  await ask("今週の振り返り");
  await page.goto("/app");
  await expect(page.locator("#cards h1")).toBeVisible();
  await openHayateShortcut(page);
  const dialog=page.locator(".hayate-ask");
  page.once("dialog",d=>d.accept());
  await dialog.getByRole("button",{name:"音声入力"}).click();
  await expect(dialog.getByRole("textbox")).toHaveValue("今日の期限");
  await expect(dialog.locator("section")).toBeHidden();
  await dialog.getByRole("textbox").fill("今日の判断待ちは？");
  await dialog.getByRole("button",{name:"質問する"}).click();
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toContainText("今週の振り返り");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("タスク案は作成と見送りの二択で、チャットの返信で修正を重ねられる", async ({page}, info) => {
  await setup(page, "hayate-draft-card");
  const title = "通知設定に通知音の選択を追加";
  const description = "通知設定画面で、利用者が通知音を選べるようにする。";
  const shorter = "通知音の選択";
  const revised = "通知設定画面で、通知音を試聴してから選べるようにする。";
  const sent = await stubHayate(page, question => {
    if (question === "タイトルを短くして") return call("propose_task", { title: shorter, description });
    if (question === "試聴もできるように") return call("propose_task", { title: shorter, description: revised });
    return call("propose_task", { title, description });
  });
  await page.setViewportSize({width:1280,height:860});
  await page.goto("/app?draft-card#tasks");
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  const input = dialog.locator("form textarea");
  await input.fill("通知設定で音を選べるようにして");
  await input.press("Control+Enter");
  const card = dialog.locator(".hayate-task-confirm");
  const preview = dialog.getByRole("button", { name: /タスク案を確認/ });
  await expect(preview).toContainText(title);
  await expect(card).toBeHidden();
  await expect(card.locator("dd")).toHaveText([title, description]);
  await expect(input).toHaveAttribute("placeholder", "修正点を返信");
  for (const width of [1280,390,320]) {
    await page.setViewportSize({width,height:width === 320 ? 600 : 844});
    await readable(preview);
    await expect(preview).toHaveAttribute("aria-haspopup","dialog");
    await dialog.screenshot({path:info.outputPath("chat-" + width + ".png"),animations:"disabled"});
    const position = await preview.boundingBox();
    await openProposal(dialog);
    await expect(card.getByRole("button",{name:"チャットに戻る"})).toBeFocused();
    await expect(card.locator(".hayate-task-choices button")).toHaveCount(2);
    await dialog.screenshot({path:info.outputPath("modal-" + width + ".png"),animations:"disabled"});
    const titleBox = await card.locator("dd").first().boundingBox();
    const question = await card.getByRole("heading").boundingBox();
    expect(titleBox!.y).toBeLessThan(question!.y);
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    for (const name of ["タスクを作成","今回は作らない"]) {
      const button = card.getByRole("button",{name,exact:true});
      await readable(button);
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await card.screenshot({path:info.outputPath("proposal-" + width + ".png"),animations:"disabled"});
    if (width === 320) await page.keyboard.press("Escape");
    else await card.getByRole("button",{name:"チャットに戻る"}).click();
    await expect(preview).toBeFocused();
    expect(await preview.boundingBox()).toEqual(position);
  }
  await page.setViewportSize({width:390,height:844});
  await input.fill("タイトルを短くして");
  await expect(preview).toBeDisabled();
  await input.clear();
  await expect(preview).toBeEnabled();
  expect(sent).toHaveLength(1);
  await input.fill("タイトルを短くして");
  await input.press("Control+Enter");
  await expect(card.locator("dd")).toHaveText([shorter, description]);
  expect(sent[1].history?.at(-1)?.answer).toContain(title);
  await input.fill("試聴もできるように");
  await input.press("Control+Enter");
  await expect(card.locator("dd")).toHaveText([shorter, revised]);
  await dialog.screenshot({path:info.outputPath("revised-390.png"),animations:"disabled"});
  expect(sent[2].history?.at(-1)?.answer).toContain(shorter);
  expect(sent[2].history?.at(-1)?.answer).toContain(description);
  await expect(dialog.locator(".hayate-chat-history :is(button, dialog, .hayate-task-snapshot)")).toHaveCount(0);
  await expect(dialog.locator(".hayate-chat-history")).not.toContainText(description);
  const proposalBox = await preview.boundingBox();
  const titleBox = await preview.locator("strong").boundingBox();
  await openProposal(dialog);
  await dialog.screenshot({path:info.outputPath("revised-modal-390.png"),animations:"disabled"});
  await card.getByRole("button",{name:"今回は作らない"}).click();
  await expect(input).not.toHaveAttribute("placeholder", "修正点を返信");
  const skipped = dialog.getByRole("status").locator('[data-outcome="skipped"]');
  await expect(skipped.locator("small")).toHaveText("作成を見送りました");
  await expect(skipped.locator("strong")).toHaveText(shorter);
  await expect(skipped.locator("svg:last-child")).toBeVisible();
  await expect(dialog.locator(".hayate-answer :is(button,a)")).toHaveCount(0);
  expect(await skipped.boundingBox()).toEqual(proposalBox);
  expect(await skipped.locator("strong").boundingBox()).toEqual(titleBox);
  await skipped.screenshot({path:info.outputPath("skipped-390.png")});

  await input.fill("通知設定で音を選べるようにして");
  await input.press("Control+Enter");
  await expect(preview.locator("strong")).toHaveText(title);
  const before = await preview.boundingBox();
  const beforeTitle = await preview.locator("strong").boundingBox();
  await preview.screenshot({path:info.outputPath("review-390.png")});
  await openProposal(dialog);
  await card.getByRole("button",{name:"タスクを作成",exact:true}).click();
  const created = dialog.getByRole("status").getByRole("link",{name:/作成したタスクを見る/});
  await expect(created).toHaveAttribute("data-outcome","created");
  await expect(created.locator("strong")).toHaveText(title);
  await expect(created.locator("svg:last-child")).toBeVisible();
  expect(await created.boundingBox()).toEqual(before);
  expect(await created.locator("strong").boundingBox()).toEqual(beforeTitle);
  await created.screenshot({path:info.outputPath("created-390.png")});
});

test("長い案でもチャットは一行のタイトルに収め、確認画面で全文を読める", async ({page}) => {
  await page.setViewportSize({width:320,height:568});
  await setup(page,"hayate-long-proposal");
  const title = "通知設定の改善".repeat(22);
  const description = "通知音を選択できるようにする。".repeat(150);
  await stubHayate(page, () => call("propose_task", {title, description}));
  await page.goto("/app?long-card#tasks");
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  await dialog.getByRole("textbox").fill("通知設定の改善");
  await dialog.getByRole("textbox").press("Control+Enter");
  const preview = dialog.getByRole("button",{name:/タスク案を確認/});
  await expect(preview).toBeVisible();
  expect(await preview.evaluate(el => el.clientWidth >= el.scrollWidth && el.getBoundingClientRect().height === 64)).toBe(true);
  await openProposal(dialog);
  const body = dialog.locator(".hayate-proposal-body");
  await expect(body.locator("dd")).toHaveText([title,description]);
  expect(await body.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
  await body.evaluate(el => { el.scrollTop=el.scrollHeight; });
  for (const name of ["チャットに戻る","タスクを作成","今回は作らない"]) {
    await expect(dialog.getByRole("button",{name,exact:true})).toBeInViewport({ratio:1});
  }
  await page.mouse.click(5,5);
  await expect(dialog.locator(".hayate-task-confirm")).toBeHidden();
  await expect(preview).toBeVisible();
});

test("文章の推敲を頼んだ後、本人が依頼した時点で同じ会話から作成案を出す", async ({page}) => {
  await setup(page,"hayate-context");
  const edit = "タスクにはしないで、「編集画面の振り分けを他に合わせる」を分かりやすく直して";
  const revised = "依頼の編集画面で、振り分け欄の余白と文字の大きさを他の項目に揃える。";
  const title = "編集画面の振り分け欄を整える";
  const queries: unknown[] = [];
  const sent = await stubHayate(page, question => question === edit ? {text:revised} :
    call("propose_task",{title,description:revised}), query => queries.push(query));
  await setDarkMode(page);
  await page.goto("/app?context#todo");
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  const field = dialog.getByRole("textbox");
  const send = async (text:string) => {
    await field.fill(text);
    await field.press("Control+Enter");
    await confirmAsk(dialog);
  };
  await send(edit);
  await expect(dialog.locator(".hayate-answer")).toHaveText(revised);
  await expect(dialog.getByRole("button",{name:/タスク案を確認/})).toHaveCount(0);
  await send("その内容でタスク作成してください");
  await expect(dialog.locator(".hayate-task-snapshot dd")).toHaveText([title,revised]);
  expect(sent[1].history).toEqual([{question:edit,answer:revised}]);
  expect(queries).toHaveLength(2);
  for (const query of queries) {
    expect(query).not.toHaveProperty("toolConfig");
    expect(query).toHaveProperty("tools.0.functionDeclarations", [
      "search_tasks", "aggregate_tasks", "get_task", "ask_user", "show_task", "show_calendar", "propose_task",
    ].map(name => expect.objectContaining({name})));
  }
  await capture(page,"context-chat-390");
  await openProposal(dialog);
  await expect(dialog.locator(".hayate-proposal-body dd")).toHaveText([title,revised]);
});

test("10往復前からの話を参照し、検索、選択、修正、作成後の会話を続けて閉じる", async ({page}) => {
  const { ask } = await setup(page, "hayate-tools");
  await ask("公開資料");
  const sent = await stubHayate(page, q => {
    switch (q) {
      case "公開資料を探して": return call("search_tasks",{keyword:"公開"});
      case "それを改善したい": return call("ask_user",{question:"どこを改善しますか？",options:["表紙","見出し","全体"]});
      case "表紙": return call("propose_task",{title:"公開資料の表紙を改善",description:"公開資料の表紙の見出しを読みやすくする。"});
      case "見出しをもっと大きく": return call("propose_task",{
        title:"公開資料の表紙の見出しを拡大", description:"表紙の見出しを大きくして読みやすくする。",
      });
      case "登録できた？": return {text:"登録済みです。"};
      default: return {text:"引き続き相談できます。"};
    }
  });
  const writes: {quickText:string}[]=[];
  page.on("request", r=>{
    if (r.method()==="POST" && r.url().endsWith("/requests")) writes.push(r.postDataJSON());
  });
  await setDarkMode(page);
  await page.goto("/app?tools#todo");
  await expect(page.locator("#cards h1")).toBeVisible();
  const dialog = page.locator(".hayate-ask");
  const field = dialog.locator("form textarea");
  const submit = async (text:string) => {
    await field.fill(text);
    await field.press("Control+Enter");
    await confirmAsk(dialog);
  };
  await openHayateShortcut(page);
  await submit("公開資料を探して");
  await expect(dialog.locator(".hayate-answer a")).toContainText("公開資料");
  await expect(dialog.locator(".hayate-answer .hayate-text")).toContainText("1件見つかりました");
  await capture(page,"search");
  await submit("それを改善したい");
  expect(JSON.parse(sent[1].focus!)).toMatchObject({numbers:[1]});
  expect(sent[1].history?.[0].answer).toContain("1件見つかりました");
  for (const name of ["表紙","見出し","全体"]) await readable(dialog.getByRole("button",{name}));
  await capture(page,"choice");
  await page.setViewportSize({width:320,height:720});
  await dialog.getByRole("button",{name:"表紙"}).click();
  await confirmAsk(dialog);
  expect(sent.at(-1)?.question).toBe("表紙");
  expect(sent.at(-1)?.history?.at(-1)?.answer).toContain("どこを改善");
  expect(sent.at(-1)?.screen).toBe("Todo");
  await expect(dialog.locator(".hayate-task-snapshot dd")).toHaveText(["公開資料の表紙を改善","公開資料の表紙の見出しを読みやすくする。"]);
  await expect(dialog.locator(".hayate-chat-history button")).toHaveCount(0);
  await openProposal(dialog);
  await expect(dialog.getByRole("button",{name:"今回は作らない"})).toBeInViewport();
  await capture(page,"proposal");
  await page.keyboard.press("Escape");
  await submit("見出しをもっと大きく");
  await expect(dialog.locator(".hayate-task-snapshot dd")).toHaveText([
    "公開資料の表紙の見出しを拡大", "表紙の見出しを大きくして読みやすくする。",
  ]);
  await openProposal(dialog);
  await capture(page,"edit");
  expect(writes).toHaveLength(0);
  await dialog.getByRole("button",{name:"タスクを作成",exact:true}).click();
  await expect(dialog.getByRole("status").locator('[data-outcome="created"]')).toContainText("タスクを作成しました #2");
  expect(writes).toMatchObject([{title:"公開資料の表紙の見出しを拡大",quickText:"表紙の見出しを大きくして読みやすくする。"}]);
  await capture(page,"saved");
  await submit("登録できた？");
  expect(sent.at(-1)?.history?.at(-1)?.answer).toContain("#2");
  for (let i=0;i<5;i++) await submit("追加の相談" + i);
  await submit("最初に探した資料は？");
  expect(sent[10].history).toHaveLength(10);
  expect(sent[10].history![0].answer).toContain("公開資料");
  await dialog.getByRole("button",{name:"閉じる"}).click();
  await expect(dialog).toHaveCount(0);
  await openHayateShortcut(page);
  await expect(field).toHaveValue("");
  await expect(dialog.locator("section")).toBeHidden();
  await submit("さっきの話は？");
  expect(sent.at(-1)?.history).toBeUndefined();
  expect(sent.at(-1)?.focus).toBeUndefined();
  expect(sent.at(-1)?.conversationId).not.toBe(sent[0].conversationId);
});

test("要約を再利用し、自由入力と明示的な見送りを次の発話まで保持する",async({page})=>{
  await page.setViewportSize({width:1280,height:850});
  await setup(page,"hayate-memory");
  const sent=await stubHayate(page,q=>{
    if(q==="通知を改善したい") return call("propose_task",{title:"通知の改善",description:q});
    if(q==="はい") return call("ask_user",{question:"どの画面についてですか？"});
    return {text:"確認しました。"};
  });
  await page.goto("/app?memory#tasks");
  await openHayateShortcut(page);
  const dialog=page.locator(".hayate-ask");
  const submit=async(text:string)=>{
    await dialog.locator("form textarea").fill(text);
    await dialog.locator("form textarea").press("Control+Enter");
    await confirmAsk(dialog);
  };
  await submit("通知を改善したい");
  await openProposal(dialog);
  await capture(page,"desktop");
  await dialog.getByRole("button",{name:"今回は作らない"}).click();
  await submit("はい");
  await expect(dialog.locator(".hayate-answer")).toContainText("どの画面");
  expect(sent.at(-1)?.history?.[0].answer).toContain("見送り");
  for (let i=0;i<4;i++) await submit("通知の補足"+i+"あ".repeat(8150));
  await submit("続けて");
  expect(sent.at(-1)?.summary).toContain("通知についての相談");
  await expect(dialog.locator(".hayate-chat-history")).toContainText("通知の補足0");
  await expect(dialog.getByRole("link",{name:"作成したタスクを見る"})).toHaveCount(0);
});

test("Gemini未設定時は入力を残し、挨拶・検索・作成依頼を端末で判定しない", async ({page}) => {
  await setup(page, "hayate-unavailable");
  await page.goto("/app");
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  const field = dialog.getByRole("textbox");
  for (const input of ["こんにちは！","存在しない資料を探して","通知を改善して"]) {
    await field.fill(input);
    await field.press("Control+Enter");
    await expect(dialog.locator(".hayate-answer")).toContainText("今は相棒 AI に接続できません");
    await expect(dialog.locator(".hayate-answer")).not.toContainText(/Gemini/i);
    await expect(dialog.locator("[data-gemini],.hayate-task-confirm")).toHaveCount(0);
    await expect(field).toHaveValue(input);
  }
});

test("初回取得中に開いた質問画面で入力を保ち、取得後に送信した質問と作成案を使える", async ({ page }) => {
  const { ask } = await setup(page, "ask-before-board");
  const external = await stubHayate(page);
  await ask("返信が必要な作業");
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/board", async route => {
    await hold;
    const response = await fetchUnconditional(route);
    await route.fulfill({ response, json: { ...await response.json(), hayateUsesGemini: true } });
  });
  await page.goto("/app?early#tasks");
  const dialog = page.locator(".hayate-ask");
  const input = dialog.getByRole("textbox");
  const answer = dialog.locator(".hayate-answer");
  try {
    await openHayateShortcut(page);
    await input.fill("判断待ち");
    await input.press("Control+Enter");
    await expect(answer).toContainText("読み込み後");
    expect(external).toHaveLength(0);
    await expect(input).toHaveValue("判断待ち");
    await capture(page, "ask-loading");
  } finally { release(); }
  await expect(page.locator("#badge")).toHaveText("1");
  await confirmAsk(dialog);
  await expect(input).toHaveValue("");
  await expect(answer).toContainText("返信が必要な作業", { timeout: 3000 });
  await capture(page, "ask-ready");
  await input.fill("いま何から始める？");
  await input.blur();
  expect(external).toHaveLength(1);
  await input.fill("週末の資料を作成して");
  await input.press("Control+Enter");
  await confirmAsk(dialog);
  await openProposal(dialog);
  await expect(dialog.getByRole("button", { name: "タスクを作成" })).toBeVisible();
  expect(external).toHaveLength(2);
});

test("一時停止解除後の再開待ちをTodoと相棒で同じように数える", async ({ page }) => {
  const { api, origin } = await setup(page, "ask-restart");
  await stubHayate(page);
  const { id } = await api("", { title: "再開を待つ依頼" }, 201);
  const claimed = await api("/" + id + "/claim", { assignedOnly: false });
  let version = claimed.version;
  for (const kind of ["pause", "restart"]) {
    const result = await page.request.post("/api/tasks/" + id + "/work", {
      headers: { origin }, data: { kind, version },
    });
    expect(result.ok()).toBe(true);
    version = (await result.json()).version;
  }
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto("/app?ask-restart#todo");
  await expect(page.locator("#work-queue summary")).toHaveText(/再開待ち\s*1件/);
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  await dialog.getByRole("textbox").fill("AIの再開待ち");
  await dialog.getByRole("button", { name: "質問する" }).click();
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toContainText("再開待ち　1件", { timeout: 3000 });
  await expect(dialog.getByRole("link")).toContainText("再開を待つ依頼");
  await capture(page, "ask-restart");
});

test("初回取得を待つ間に質問を変更しても古い検索結果や取得前の履歴を引き継がない", async ({ page }) => {
  const { ask } = await setup(page, "ask-interrupted");
  await ask("確認待ちの資料");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/tasks/board", async route => {
    const response = await fetchUnconditional(route);
    await gate;
    await route.fulfill({ response, json: { ...await response.json(), hayateUsesGemini: true } });
  });
  const sent: unknown[] = [];
  await page.route("**/api/tasks/ask", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { answer: "テスト回答" } });
  });
  const dialog = page.locator(".hayate-ask");
  const field = dialog.getByRole("textbox");
  const answer = dialog.locator(".hayate-answer");
  try {
    await page.goto("/app?editing#tasks");
    await openHayateShortcut(page);
    await field.fill("資料を探して");
    await field.press("Control+Enter");
    await expect(answer).toContainText("読み込み後");
    await field.fill("ありがとう");
    expect(sent).toEqual([]);
  } finally { release(); }
  await expect(page.locator("#badge")).toHaveText("1");
  await expect(field).toHaveValue("ありがとう");
  expect(sent).toEqual([]);
  await field.fill("何から始める？");
  await field.press("Control+Enter");
  await expect(answer).toHaveText("テスト回答");
  expect(sent).toMatchObject([{ question: "何から始める？", consent: true }]);
  expect(sent[0]).not.toHaveProperty("history");
});

test("前の会話の遅い作成案を破棄し、開き直した画面は状態・優先度別に集計できる", async ({page})=>{
  const {ask}=await setup(page,"hayate-reopen");
  await ask("カタログを確認","high");
  await stubHayate(page,q=>call("aggregate_tasks",{by:q==="状態別"?"status":"priority"}));
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route("**/api/tasks/ask",async route=>{
    await gate;
    await route.fulfill({json:{tool:"propose_task",title:"前の会話",description:"前の会話の依頼"}});
  },{times:1});
  await page.goto("/app?reopen#tasks");
  const dialog=page.locator(".hayate-ask");
  const open=()=>openHayateShortcut(page);
  const field=dialog.locator("form textarea");
  const start=async (q:string)=>{
    await field.fill(q);
    await field.press("Control+Enter");
  };
  await open();
  const first=page.waitForRequest(r=>r.url().endsWith("/api/tasks/ask"));
  const firstReply=page.waitForResponse(r=>r.url().endsWith("/api/tasks/ask") &&
    r.request().postDataJSON().question==="カタログを更新したい");
  try {
    await start("カタログを更新したい");
    await first;
    await dialog.getByRole("button",{name:"閉じる"}).click();
    await expect(dialog).toHaveCount(0);
    await open();
    await start("状態別");
    await confirmAsk(dialog);
    await expect(dialog.locator(".hayate-answer")).toContainText("確認待ち　1件");
  } finally { release(); }
  await (await firstReply).finished();
  await expect(dialog).not.toContainText("前の会話の依頼");
  await start("優先度別");
  await confirmAsk(dialog);
  await expect(dialog.locator(".hayate-answer")).toContainText("高　1件");
  await expect(dialog.locator(".hayate-task-confirm")).toHaveCount(0);
  await capture(page,"aggregate");
});


test("回答中の連打は送信を重ねず、失敗した質問は再試行できる", async ({ page }) => {
  await setup(page, "hayate-single-direct-send");
  const sent = await stubHayate(page);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const attempts: string[] = [];
  await page.route("**/api/tasks/ask", async route => {
    attempts.push(route.request().postDataJSON().question);
    await hold;
    await route.fulfill({status:503,json:{error:"一時エラー"}});
  }, { times: 1 });
  await page.goto("/app?direct-retry#tasks");
  await openHayateShortcut(page);
  const dialog = page.getByRole("dialog", { name: "ハヤテに聞く" });
  const field = dialog.getByRole("textbox");
  const submit = dialog.getByRole("button", { name: "質問する" });
  try {
    await field.fill("こんにちは");
    await submit.click();
    await expect.poll(() => attempts).toEqual(["こんにちは"]);
    await expect(submit).toBeDisabled();
    await dialog.locator("form").evaluate(form => {
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    });
    expect(sent).toHaveLength(0);
  } finally { release(); }
  await expect(dialog.locator(".hayate-answer")).toContainText("回答を取得できません");
  await expect(field).toHaveValue("こんにちは");
  await submit.click();
  await expect(dialog.locator(".hayate-answer")).toContainText("こんにちは！");
  expect(sent.map(row => row.question)).toEqual(["こんにちは"]);
  await expect(dialog.locator(".hayate-chat-history")).toBeEmpty();
  await expect(dialog.locator(".hayate-current .ask-sky")).toHaveCount(1);
  expect(await dialog.evaluate(el => el.getAnimations({subtree:true})
    .filter(a => a.id === "hayate-reply-flight"))).toHaveLength(0);
});

test("ユーザー別のAIレート制限(429)時は待機案内を表示し入力を保持して再試行できる", async ({ page }) => {
  await setup(page, "hayate-rate-limit");
  const sent = await stubHayate(page);
  const message = "AI の利用回数が一時的な上限に達しました。1分ほど待ってからもう一度お試しください。";
  await page.route("**/api/tasks/ask", async (route) => {
    await route.fulfill({
      status: 429,
      headers: { "Retry-After": "60" },
      json: { error: message, code: "AI_USER_RATE_LIMITED" },
    });
  }, { times: 1 });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app?rate-limit#tasks");
  await openHayateShortcut(page);
  const dialog = page.getByRole("dialog", { name: "ハヤテに聞く" });
  const field = dialog.getByRole("textbox");
  const submit = dialog.getByRole("button", { name: "質問する" });

  await field.fill("こんにちは");
  await submit.click();
  await expect(dialog.locator(".hayate-answer")).toContainText(message);
  await expect(dialog.getByRole("link", { name: "プランを確認する" })).toHaveCount(0);
  await expect(field).toHaveValue("こんにちは");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page, "hayate-rate-limit-390");

  await page.setViewportSize({ width: 1280, height: 844 });
  await expect(dialog.locator(".hayate-answer")).toContainText(message);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page, "hayate-rate-limit-1280");

  // Retry succeeds once the per-user window clears.
  await submit.click();
  await expect(dialog.locator(".hayate-answer")).toContainText("こんにちは！");
  expect(sent.map((row) => row.question)).toEqual(["こんにちは"]);
});

test("相談の結論を「タスクを作成して」で提案に引き継ぎ、確定前は保存しない", async ({page}) => {
  await setup(page,"chat-follow-up");
  const advice = "配送先の確認漏れにはどう対処する？";
  const conclusion = "発送前に宛先を二人で照合する。";
  const title = "発送前の宛先照合";
  let latest = "";
  const writes:string[] = [];
  page.on("request", req => {
    if (req.method()==="POST" && req.url().endsWith("/api/tasks/requests")) writes.push(req.url());
  });
  const sent = await stubHayate(page, question => {
    if (question === advice) return {text:"背景".repeat(2550)+"\n"+conclusion};
    return latest.endsWith(conclusion) ? call("propose_task",{title,description:conclusion}) :
      call("ask_user",{question:"どの内容ですか？"});
  }, query => {
    const {contents} = query as {contents:{role:string;parts:{text:string}[]}[]};
    const previous = contents.at(-2);
    latest = previous?.role === "model" ? previous.parts[0].text : "";
  });
  await page.goto("/app#todo");
  await openHayateShortcut(page);
  const chat = page.locator(".hayate-ask");
  const field = chat.locator(".ask-message textarea");
  for (const text of [advice,"タスクを作成して"]) {
    await field.fill(text);
    await field.press("Control+Enter");
    await confirmAsk(chat);
  }
  expect(sent[1].history?.[0].answer).toContain(conclusion);
  expect(latest.length).toBeLessThanOrEqual(5000);
  await openProposal(chat);
  await expect(chat.locator(".hayate-proposal-body dd")).toHaveText([title,conclusion]);
  await capture(page,"chat-task-context");
  expect(writes).toEqual([]);
  await chat.getByRole("button",{name:"今回は作らない"}).click();
  expect(writes).toEqual([]);
});
