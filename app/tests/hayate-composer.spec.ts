import { openHayate, openHayateShortcut, openProposal } from "./hayate-quick";
import { stubHayate, confirmAsk } from "./hayate-provider";
import { expect, test, type Locator } from "@playwright/test";
import { PNG } from "pngjs";
import { capture, setup } from "./workflow";

async function checkCorners(form: Locator, first: boolean) {
  const frame = await form.evaluate(root => {
    const box = (el: Element) => {
      const style = getComputedStyle(el);
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height, radius: parseFloat(style.borderRadius) };
    };
    return {
      outer: box(root), inset: parseFloat(getComputedStyle(root).paddingLeft),
      input: box(root.querySelector(".ask-message")!),
      controls: [...root.querySelectorAll(".hayate-attach-button, [role=combobox], .voice-button, [type=submit]")]
        .filter(el => el.getClientRects().length).map(box),
    };
  });
  const { outer, inset, input, controls } = frame;
  expect(controls).toHaveLength(first ? 4 : 3);
  expect(outer.radius).toBe(input.radius + inset);
  expect(input.radius).toBeGreaterThan(0);
  expect(controls[0].x - outer.x).toBeCloseTo(inset, 0);
  for (const button of controls) {
    if (button === controls.at(-1)) {
      expect(button.radius).toBe(50);
      expect(button.width).toBe(button.height);
    } else expect(button.radius).toBe(input.radius);
    expect(button.height).toBe(controls[0].height);
    expect(Math.min(button.height, button.width)).toBeGreaterThanOrEqual(44);
    expect(button.y).toBeCloseTo(controls[0].y, 0);
  }
  const send = controls.at(-1)!;
  expect(outer.x + outer.width - send.x - send.width).toBeCloseTo(inset, 0);
  return frame;
}

test.beforeEach(async ({page}) => { await stubHayate(page); });

test.use({ isMobile: true, hasTouch: true, reducedMotion: "reduce" });

for (const [width, launch] of [[320, "menu"], [390, "orb"]] as const) {
  test(`質問入力の位置を保ち、変換・録音後も編集できる ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 580 });
    await page.addInitScript(() => {
      type Voice = { onresult?: (event: object) => void; onend?: () => void };
      let recognizer: Voice | undefined;
      Object.assign(window, {
        SpeechRecognition: class {
          start() { recognizer = this as Voice; }
          stop() { recognizer?.onend?.(); }
          abort() { recognizer?.onend?.(); }
        },
        synthesizeQuestion() {
          recognizer?.onresult?.({ resultIndex: 0, results: [[{ transcript: "の判断待ちは？" }]] });
          recognizer?.onend?.();
        },
      });
    });
    const { ask } = await setup(page, "hayate-alignment-" + width);
    await ask("資料の仕上がり確認");
    await page.goto("/app?composer-test#todo");
    await expect(page.getByText("資料の仕上がり確認").first()).toBeVisible();

    if (launch === "orb") {
      const orb = page.locator("nav .home-icon");
      const box = (await orb.boundingBox())!;
      const session = await page.context().newCDPSession(page);
      await session.send("Input.dispatchTouchEvent", {
        type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
      });
      await expect(page.locator(".hayate-ask[open]")).toBeVisible();
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    } else {
      await openHayateShortcut(page);
    }

    const dialog = page.getByRole("dialog", { name: "ハヤテに聞く", exact: true });
    const form = dialog.locator("form");
    const field = dialog.getByRole("textbox", { name: "ハヤテへのメッセージ" });
    const send = form.getByRole("button", { name: launch === "orb" ? "送信" : "質問する" });
    const voice = form.locator(".voice-button");
    const layout = () => Promise.all([form, field, voice, send].map(async (control) => {
      const box = (await control.boundingBox())!;
      return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
    }));

    await expect(field).not.toBeFocused();
    await expect(form.getByRole("combobox")).toHaveAttribute("aria-expanded", "false");
    await field.tap();
    await expect(field).toBeFocused();
    await field.fill("今日");
    if (process.env.TAKA_COMPOSER_EVIDENCE && width === 390) {
      await page.evaluate(() => document.fonts.ready);
      const area = (await form.boundingBox())!;
      await page.screenshot({
        path: process.env.TAKA_COMPOSER_EVIDENCE,
        clip: { x: 0, y: Math.floor(area.y - 36), width, height: Math.ceil(area.height + 42) },
        animations: "disabled",
      });
    }
    await expect(field.locator("..").locator("svg")).toHaveCount(0);
    await field.fill("");
    await expect(send).toBeVisible();
    await expect(send).toBeDisabled();
    await expect(voice).toHaveCSS("display", "flex");
    const baseline = await layout();
    const corners = await checkCorners(form, true);
    await capture(page, "composer-empty-" + width);
    const [row, input, mic, action] = baseline;
    expect(input.height).toBeGreaterThanOrEqual(58);
    await expect(field).toHaveAttribute("enterkeyhint","enter");
    expect(input.y + input.height).toBeLessThanOrEqual(mic.y);
    await expect(form.getByRole("combobox", { name: /^プロジェクト/ })).toHaveText("未設定");
    expect(await form.getByRole("combobox").locator(".ask-project-name").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(mic.y).toBe(action.y);
    expect(mic.height).toBe(action.height);
    expect(mic.width).toBeGreaterThanOrEqual(44);
    expect(action.width).toBeGreaterThanOrEqual(44);
    expect(mic.height).toBeGreaterThanOrEqual(44);
    expect(action.x + action.width).toBeLessThan(row.x + row.width);
    expect(action.x + action.width).toBeLessThanOrEqual(width);

    await field.focus();
    await field.dispatchEvent("compositionstart", { data: "" });
    await field.fill("きょう");
    await expect(send).toBeDisabled();
    await field.press("Enter");
    await expect(dialog.locator("section")).toBeHidden();
    await expect(field).toBeFocused();
    await field.dispatchEvent("compositionend", { data: "今日" });
    await field.fill("今日");
    await expect(send).toBeEnabled();
    expect(await layout()).toEqual(baseline);

    expect(await checkCorners(form, true)).toEqual(corners);
    await capture(page, "composer-enabled-" + width);
    await field.press("Tab");
    await expect(form.getByRole("combobox", { name: /^プロジェクト/ })).toBeFocused();
    await field.press("End");
    await field.press("Enter");
    await expect(field).toHaveValue("今日\n");
    expect((await layout())[1].height).toBeGreaterThan(input.height + 15);
    await expect(dialog.locator("section")).toBeHidden();
    await field.press("Shift+Enter");
    await expect(field).toHaveValue("今日\n\n");
    await expect(dialog.locator("section")).toBeHidden();
    const picker = form.getByRole("combobox", { name: /^プロジェクト/ });
    await picker.focus();
    await picker.press("ArrowDown");
    await expect(picker).toHaveAttribute("aria-expanded", "true");
    await expect(picker).toHaveAttribute("aria-activedescendant", /^hayate-project-options-/);
    await expect(picker).toHaveCSS("outline-style", "solid");
    await expect(form).toHaveCSS("outline-style", "none");
    await expect(form.getByRole("listbox")).toBeInViewport({ ratio: 1 });
    await picker.press("Escape");
    await expect(picker).toBeFocused();
    await expect(picker).toHaveAttribute("aria-expanded", "false");
    await picker.press("Tab");
    await expect(voice).toBeFocused();
    await field.fill("今日");
    await voice.focus();
    page.once("dialog", (prompt) => prompt.accept());
    await voice.press("Space");
    await expect(form.getByRole("button", { name: "停止" })).toBeVisible();
    expect(await layout()).toEqual(baseline);
    await page.evaluate(() => (window as Window & { synthesizeQuestion?: () => void }).synthesizeQuestion?.());
    await expect(form.getByRole("button", { name: "音声入力" })).toBeVisible();
    await expect(field).toHaveValue("今日の判断待ちは？");
    expect(await layout()).toEqual(baseline);
    await field.fill("今日の判断待ち");
    await field.press("Control+Enter");
    await confirmAsk(dialog);
    await expect(dialog.locator(".hayate-answer")).toContainText("資料の仕上がり確認");
    await checkCorners(form, false);
    await capture(page, "composer-reply-" + width);
    // The keyboard shortens the visible viewport without making the field one line.
    await page.setViewportSize({ width, height: 410 });
    await field.focus();
    await expect(form.locator(".ask-message")).toHaveCSS("outline-style", "none");
    await expect(form).toHaveCSS("outline-style", "solid");
    await expect(field).toHaveAttribute("placeholder", "メッセージ");
    const checkTwoLines = async () => {
      const dims = await field.evaluate(el => {
        const css = getComputedStyle(el);
        return { visible: el.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom),
          line: parseFloat(css.lineHeight), overflow: el.scrollHeight - el.clientHeight, bottom: el.getBoundingClientRect().bottom };
      });
      expect(dims.visible).toBeGreaterThanOrEqual(2 * dims.line - 1);
      expect(dims.overflow).toBeLessThanOrEqual(1);
      expect(dims.bottom).toBeLessThan(410);
    };
    await checkTwoLines();
    await capture(page, "composer-focused-" + width);
    await field.fill("来週の\n予定は？");
    await checkTwoLines();
    await capture(page, "composer-two-lines-" + width);
    const twoLines = await layout();
    await field.press("End");
    await field.press("Enter");
    await expect(field).toHaveValue("来週の\n予定は？\n");
    const threeLines = await layout();
    expect(threeLines[1].height).toBeGreaterThan(twoLines[1].height);
    expect(threeLines[1].y).toBeLessThan(twoLines[1].y);
    expect(threeLines[3].y).toBe(twoLines[3].y);
    await field.fill("折り返しの長文".repeat(80));
    expect(await field.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await expect(send).toBeInViewport({ratio:1});
    await field.fill("来週の\n予定は？");
    expect(await layout()).toEqual(twoLines);
    await dialog.getByRole("button", { name: "閉じる" }).tap();
    await page.getByRole("button", { name: "編集に戻る" }).tap();
    await expect(field).toHaveValue("来週の\n予定は？");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "破棄して閉じる" }).tap();
    await expect(dialog).toHaveCount(0);
  });
}

test("B案の未設定と指定を送信し、確認後だけ選んだプロジェクトに登録する", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { origin } = await setup(page, "hayate-project-picker");
  const api = page.request;
  const result = await api.post("/api/tasks/projects", {
    headers: { origin },
    data: { name: "画面改善", color: "#205bda", defaults: { icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAATElEQVR4nJXLSQ0AIAwEwLrAEQbQXEcI4AHhKD22yXyHOtcUKo3TIXVWwM8J4HkCcmQIjxL8owfnmME6XlBPEP4TB3GgcB807JMI8wwFdZ2QBedH9gAAAABJRU5ErkJggg==" } },
  });
  expect(result.ok()).toBe(true);
  const project = await result.json();
  const payloads: (string | undefined)[] = [];
  page.on("request", request => {
    if (request.url().endsWith("/api/tasks/ask") && request.method() === "POST")
      payloads.push(request.postDataJSON().projectId);
  });
  await page.goto("/app?project-composer#tasks");
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  const field = dialog.getByRole("textbox");
  const picker = dialog.getByRole("combobox", { name: /^プロジェクト/ });
  await expect(picker).toHaveText("未設定");
  await expect(picker).toHaveAttribute("aria-expanded", "false");
  await capture(page, "hayate-project-b-unset");
  await field.fill("こんにちは");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  expect(payloads).toEqual([undefined]);
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await openHayateShortcut(page);
  const initial = await checkCorners(dialog.locator("form"), true);
  await picker.tap();
  await expect(picker).toHaveAttribute("aria-expanded", "true");
  const options = dialog.getByRole("listbox", { name: "プロジェクト" });
  await expect(options.getByRole("option", { name: "未設定" })).toHaveAttribute("aria-selected", "true");
  await expect(options.getByRole("option", { name: "画面改善" }).locator(".ask-project-icon img")).toBeVisible();
  await capture(page, "hayate-project-picker-open");
  await options.getByRole("option", { name: "画面改善" }).tap();
  await expect(field).not.toBeFocused();
  await expect(options).toBeHidden();
  await expect(picker).toHaveText("画面改善");
  await expect(picker.locator("img")).toBeVisible();
  expect(await checkCorners(dialog.locator("form"), true)).toEqual(initial);
  const projectIcon = await picker.locator("img").getAttribute("src");
  await capture(page, "hayate-project-b-selected");
  await field.fill("通知設定を直すタスクを作成して");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  expect(payloads).toEqual([undefined, project.id]);
  await expect(picker).toBeHidden();
  await expect(dialog.locator(".ask-project-context")).toHaveText("画面改善");
  await expect(dialog.locator(".ask-project-context img")).toHaveAttribute("src",projectIcon!);
  await expect(dialog.locator(".ask-data-info-panel")).toContainText("この相談を閉じて新しく始めてください");
  await capture(page, "project-context");
  await openProposal(dialog);
  await expect(dialog.locator(".hayate-task-confirm")).toContainText("プロジェクト： 画面改善");
  const mark = dialog.locator(".hayate-proposal-project img");
  await expect(mark).toHaveAttribute("src",projectIcon!);
  await expect(mark).toHaveAttribute("alt","");
  await expect(mark).toBeVisible();
  await capture(page, "hayate-project-confirm");
  const matching = async () => (await (await api.get("/api/tasks/board")).json()).tasks
    .filter((t: { title: string }) => t.title === "通知設定を直すタスクを作成して");
  expect(await matching()).toHaveLength(0);
  await dialog.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(dialog.getByRole("status").filter({ hasText: "タスクを作成しました" })).toBeVisible();
  expect(await matching()).toMatchObject([{ projectId: project.id, quickProjectLocked: true }]);
  await capture(page,"hayate-project-chat");
  await field.fill("ありがとう");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  expect(payloads).toEqual([undefined, project.id, project.id]);
  await field.fill("来週の案内を準備したい");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  const proposal = dialog.getByRole("button",{name:/タスク案を確認/});
  await expect(proposal).toBeVisible();
  page.once("dialog", prompt=>prompt.dismiss());
  await dialog.locator(".ask-new-chat").tap();
  await expect(proposal).toBeVisible();
  page.once("dialog", prompt=>prompt.accept());
  await dialog.locator(".ask-new-chat").tap();
  await expect(picker).toHaveText("未設定");
  await expect(proposal).toHaveCount(0);
  await expect(field).not.toBeFocused();
  await field.fill("こんにちは");
  await field.press("Control+Enter");
  await confirmAsk(dialog);
  expect(payloads).toEqual([undefined,project.id,project.id,project.id,undefined]);
  expect(await matching()).toMatchObject([{projectId:project.id,quickProjectLocked:true}]);
});

test.describe("PCの質問欄", () => {
  test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 860 } });
  test("ヘッダーから開いた入力欄も初回と会話中の角を揃える", async ({ page }) => {
    await setup(page, "hayate-composer-pc", { open: true });
    await page.locator("#ask-hayate").click();
    const form = page.locator(".hayate-ask form");
    const initial = await checkCorners(form, true);
    await form.getByRole("textbox").fill("こんにちは");
    expect(await checkCorners(form, true)).toEqual(initial);
    await capture(page, "composer-enabled-1280");
    await form.locator("[type=submit]").click();
    await expect(page.locator(".hayate-answer")).toContainText("こんにちは！");
    await checkCorners(form, false);
    await capture(page, "composer-reply-1280");
  });
});

test("最初の質問でもキーボード直上に着地し、閉じると元の位置に戻る", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await setup(page,"chat-keyboard-fit");
  await stubHayate(page);
  await page.goto("/app?keyboard#todo");
  const dialog = await openHayate(page);
  const field = dialog.getByRole("textbox");
  const form = dialog.locator("form");
  const gap = () => form.evaluate(el => Math.round(visualViewport!.height - el.getBoundingClientRect().bottom));
  await field.tap();
  const initial = await gap();
  await page.setViewportSize({width:390,height:490});
  await expect(dialog).toHaveAttribute("data-keyboard","");
  await expect.poll(gap).toBeLessThanOrEqual(12);
  expect(await gap()).toBeGreaterThanOrEqual(0);
  await capture(page,"chat-keyboard-390");
  await field.fill("下書き");
  await page.setViewportSize({width:390,height:844});
  await expect(dialog).not.toHaveAttribute("data-keyboard");
  await expect.poll(gap).toBe(initial);
  await expect(field).toHaveValue("下書き");
});

test("同じボード内の戻る操作でも未送信の本文を保ち、破棄後は空の状態で開く",async ({page})=>{
  await setup(page,"hayate-back");
  await page.goto("/app?draft=back#todo");
  await page.getByRole("link",{name:"タスク一覧",exact:true}).click();
  await expect(page).toHaveURL(/#tasks$/);
  const chat = await openHayate(page,false);
  const field = chat.getByRole("textbox");
  await field.fill("未送信の依頼");
  await page.goBack();
  await page.getByRole("button",{name:"編集に戻る"}).click();
  await expect(field).toHaveValue("未送信の依頼");
  await chat.getByRole("button",{name:"閉じる",exact:true}).click();
  await page.getByRole("button",{name:"破棄して閉じる"}).click();
  await expect(chat).toHaveCount(0);
  await openHayate(page,false);
  await expect(field).toHaveValue("");
  await chat.getByRole("button",{name:"閉じる",exact:true}).click();
  await expect(chat).toHaveCount(0);
});

for (const width of [320, 390]) test("キーボードの途中で反転しても入力欄が跳ねず、閉じた後に余分な動きが残らない "+width, async ({ page }) => {
  const height = width === 320 ? 640 : 844;
  await page.setViewportSize({width, height});
  await page.emulateMedia({ reducedMotion: width === 320 ? "reduce" : "no-preference" });
  await setup(page, "keyboard-motion-"+width);
  await page.goto("/app?motion#todo");
  const dialog = await openHayate(page);
  const field = dialog.getByRole("textbox");
  await expect(field).not.toBeFocused();
  await field.tap();
  await field.fill("週末の予定を相談したい");
  // Model a keyboard that resizes only the visual viewport, including iOS-style panning.
  const sweep = () => dialog.evaluate(async el => {
    const view = visualViewport!;
    const form = el.querySelector("form")!;
    const send = form.querySelector("[type=submit]")!;
    const rows = [];
    for (const drop of [0,40,80,120,160,120,160,200,240,280,320,320,280,240,200,160,120,80,40,0]) {
      const top = drop / 8;
      Object.defineProperties(view, {
        height: { configurable:true, value:innerHeight-drop },
        offsetTop: { configurable:true, value:top },
      });
      view.dispatchEvent(new Event("resize"));
      view.dispatchEvent(new Event("scroll"));
      await new Promise(requestAnimationFrame);
      const bottom = form.getBoundingClientRect().bottom-top;
      rows.push({drop, bottom, gap:view.height-bottom, sendGap:view.height+top-send.getBoundingClientRect().bottom});
    }
    Reflect.deleteProperty(view,"height");
    Reflect.deleteProperty(view,"offsetTop");
    view.dispatchEvent(new Event("resize"));
    return rows;
  });
  const rows = await sweep();
  for (const [i, row] of rows.entries()) {
    expect(row.sendGap).toBeGreaterThanOrEqual(0);
    if (!i) continue;
    const delta = rows[i-1].drop-row.drop;
    const travel = row.bottom-rows[i-1].bottom;
    expect(travel).toBeGreaterThanOrEqual(Math.min(0,delta)-1);
    expect(travel).toBeLessThanOrEqual(Math.max(0,delta)+1);
  }
  expect(rows[10].gap).toBeLessThanOrEqual(12);
  expect(rows.at(-1)!.bottom).toBeCloseTo(rows[0].bottom, 1);
  await expect(field).toHaveValue("週末の予定を相談したい");
  // Exercise real layout viewport resizes too, crossing the 600px and 540px breakpoints.
  const image = new PNG({width:32,height:32});
  for (let i=0; i<image.data.length; i+=4) image.data.set([40,118,203,255],i);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"),
    dialog.getByRole("button",{name:"ファイルを添付",exact:true}).tap()]);
  await chooser.setFiles({name:"案内.png",mimeType:"image/png",buffer:PNG.sync.write(image)});
  await expect(dialog.locator(".hayate-mark-button")).toBeEnabled();
  await expect(field).not.toBeFocused();
  await field.tap();
  for (const drop of [0,160,300,0]) {
    await page.setViewportSize({width,height:height-drop});
    await expect.poll(()=>dialog.evaluate(el=>Math.round(el.getBoundingClientRect().height))).toBe(height-drop);
    await expect(dialog.locator(".hayate-mark-button")).toBeInViewport({ratio:1});
    await expect(field).toBeInViewport({ratio:1});
    await expect(dialog.locator("[type=submit]")).toBeInViewport({ratio:1});
    await capture(page,"keyboard-"+width+"-"+drop);
  }
  await expect(field).toHaveValue("週末の予定を相談したい");
  await dialog.getByRole("button",{name:"閉じる"}).tap();
  await page.getByRole("button",{name:"破棄して閉じる"}).tap();
  await expect(dialog).toHaveCount(0);
  await openHayate(page);
  await expect(field).not.toBeFocused();
  await expect(dialog).not.toHaveAttribute("data-keyboard");
});

test("3枚目に自動移動し、重複を確認しても本文と同名の別画像を保つ",async({page})=>{
  await page.setViewportSize({width:320,height:740});
  await setup(page,"hayate-tray");
  await page.goto("/app?tray#todo");
  const dialog = await openHayate(page);
  const field = dialog.getByRole("textbox");
  await field.fill("会場図を見直す");
  await field.evaluate(e=>(e as HTMLTextAreaElement).setSelectionRange(3,3));
  const list = dialog.locator(".hayate-attach-list");
  const input = dialog.locator("input[type=file]");
  function sample(value:number, name="会場図.png") {
    const png=new PNG({width:64,height:64});
    for(let i=0;i<png.data.length;i+=4) png.data.set([value,119,180,255],i);
    return {name,mimeType:"image/png",buffer:PNG.sync.write(png)};
  }
  await input.setInputFiles([sample(36),sample(225)]);
  await expect(list.locator("li")).toHaveCount(2);
  await input.setInputFiles(sample(36,"コピー.png"));
  const duplicate=page.getByRole("dialog",{name:"同じ画像があります"});
  await expect(duplicate.getByRole("img")).toBeVisible();
  await capture(page,"duplicate-320");
  await duplicate.getByRole("button",{name:"追加しない"}).click();
  await expect(list.locator("li")).toHaveCount(2);
  await input.setInputFiles(sample(36,"コピー.png"));
  await duplicate.getByRole("button",{name:"追加する"}).click();
  await expect(list.locator("li").last()).toBeInViewport({ratio:1});
  await expect(dialog.locator(".hayate-attach-count")).toHaveText("3/3");
  await capture(page,"third-image-320");
  await list.getByRole("button",{name:"コピー.png を添付から外す"}).click();
  await expect(dialog.locator(".hayate-attach-count")).toHaveText("2/2");
  await expect(field).toHaveValue("会場図を見直す");
  expect(await field.evaluate(el=>(el as HTMLTextAreaElement).selectionStart)).toBe(3);
});

test("入力欄左下の「＋」と「＠」は44pxのタップ領域を保ちつつ余分な隙間なく並ぶ（320 / 390 / 1280px）", async ({ page }) => {
  await setup(page, "hayate-plus-at-gap");
  for (const [width, height, theme] of [
    [390, 844, "dark"],
    [390, 844, "light"],
    [320, 640, "dark"],
    [1280, 820, "light"],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.addInitScript(
      (t) => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: t, sky: "off" })),
      theme,
    );
    await page.goto(`/app?gap-${width}-${theme}#todo`);
    const dialog = await openHayate(page, width < 800);
    const form = dialog.locator("form");
    const attach = form.locator(".hayate-attach-button");
    const context = form.locator(".hayate-context-button");
    await expect(attach).toBeVisible();
    await expect(context).toBeVisible();

    const metrics = await form.evaluate((root) => {
      const a = root.querySelector(".hayate-attach-button")!.getBoundingClientRect();
      const c = root.querySelector(".hayate-context-button")!.getBoundingClientRect();
      const aSvg = root.querySelector(".hayate-attach-button svg")!.getBoundingClientRect();
      const cSvg = root.querySelector(".hayate-context-button svg")!.getBoundingClientRect();
      const p = root.querySelector("[role=combobox]")!.getBoundingClientRect();
      const centerDist = (cSvg.x + cSvg.width / 2) - (aSvg.x + aSvg.width / 2);
      const svgGap = cSvg.x - (aSvg.x + aSvg.width);
      return {
        attachW: a.width,
        attachH: a.height,
        contextW: c.width,
        contextH: c.height,
        buttonGap: c.x - (a.x + a.width),
        projectGap: p.x - (c.x + c.width),
        centerDist,
        svgGap,
        yDiff: Math.abs(a.y - c.y),
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });

    expect(metrics.attachW).toBeGreaterThanOrEqual(44);
    expect(metrics.attachH).toBeGreaterThanOrEqual(44);
    expect(metrics.contextW).toBeGreaterThanOrEqual(44);
    expect(metrics.contextH).toBeGreaterThanOrEqual(44);
    expect(metrics.buttonGap).toBeGreaterThanOrEqual(-0.5);
    expect(metrics.buttonGap).toBeLessThanOrEqual(1);
    expect(metrics.centerDist).toBeLessThanOrEqual(45);
    expect(metrics.svgGap).toBeLessThanOrEqual(22);
    expect(metrics.projectGap).toBeGreaterThanOrEqual(width <= 360 ? 1.5 : 5);
    expect(metrics.yDiff).toBeLessThanOrEqual(0.5);
    expect(metrics.overflow).toBe(false);

    if (process.env.TAKA_EVIDENCE_DIR && (width === 390 || width === 1280)) {
      await page.screenshot({
        path: `${process.env.TAKA_EVIDENCE_DIR}/hayate-composer-${width}-${theme}.png`,
      });
    }

    // Open @ context picker and verify active button state + keyboard/tap interaction work cleanly.
    await context.click();
    await expect(context).toHaveAttribute("aria-expanded", "true");
    await expect(dialog.locator(".hayate-context-picker")).toBeVisible();
    if (process.env.TAKA_EVIDENCE_DIR && width === 390 && theme === "dark") {
      await page.screenshot({
        path: `${process.env.TAKA_EVIDENCE_DIR}/hayate-composer-390-dark-picker.png`,
      });
    }
    await context.click();
    await expect(context).toHaveAttribute("aria-expanded", "false");
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(dialog).toHaveCount(0);
  }
});
