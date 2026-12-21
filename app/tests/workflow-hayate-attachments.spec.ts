import { openHayate, openHayateShortcut, openProposal } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";
import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";

test("ハヤテの画像選択・貼付は端末内に保持し、タスクを明示作成した場合のみ添付する", async ({ page }) => {
  await setup(page, "hayate-attachment");
  await page.setViewportSize({ width:390,height:844 });
  const queries: unknown[] = [];
  const asks = await stubHayate(page, undefined, query => queries.push(query));
  let creates = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/tasks/requests") creates++;
  });
  const uploads: string[] = [];
  const bodies: Buffer[] = [];
  let taskPath = "";
  await page.route("**/api/tasks/*/attachments", async route => {
    if (route.request().method() !== "POST") return route.continue();
    taskPath = new URL(route.request().url()).pathname;
    bodies.push(route.request().postDataBuffer()!);
    uploads.push(route.request().headers()["x-attachment-retry-id"]);
    // Lose the first response after the real authenticated attachment save.
    if (uploads.length === 1) {
      const saved = await route.fetch();
      expect(saved.status()).toBe(201);
      return route.abort();
    }
    return route.continue();
  });
  // An empty Todo has the mascot rather than #cards and its reply heading.
  // Wait for this test's board response and real chat entry in either state.
  const boardReady = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/tasks/board" && response.ok());
  await page.goto("/?hayate-attachments#todo");
  await boardReady;
  await openHayateShortcut(page);
  const dialog = page.locator(".hayate-ask");
  const field = dialog.locator(".ask-message textarea");
  const button = dialog.getByRole("button", { name:"ファイルを添付",exact:true });
  await expect(field).not.toBeFocused();
  const note = dialog.getByText(/画像はタスクを作成するときだけ保存/);
  await expect(note).toBeHidden();
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1080; canvas.height = 2400;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#1752ba"; ctx.fillRect(0,0,1080,2400);
    ctx.fillStyle = "#fff"; ctx.fillRect(6,6,68,12); ctx.fillRect(6,23,40,4); ctx.fillRect(6,31,54,4);
    return canvas.toDataURL("image/png");
  });
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button.click()]);
  await chooser.setFiles({ name:"架空の通知画面.png", mimeType:"image/png", buffer:Buffer.from(image.split(",")[1],"base64") });
  await expect(field).not.toBeFocused();
  await expect(dialog.locator(".hayate-attach-list").getByText("架空の通知画面.jpg")).toBeVisible();
  await field.evaluate((el, dataUrl) => {
    const transfer = new DataTransfer();
    const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), c => c.charCodeAt(0));
    transfer.items.add(new File([bytes], "clipboard.png", {type:"image/png"}));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData:transfer, bubbles:true, cancelable:true }));
  }, image);
  await expect(dialog.getByText("貼り付け画像-1.jpg")).toBeVisible();
  await capture(page, "attachment-paste");
  await dialog.getByRole("button", { name:"貼り付け画像-1.jpg を添付から外す" }).click();
  await expect(dialog.getByText("貼り付け画像-1.jpg")).toHaveCount(0);
  await expect(field).not.toBeFocused();
  expect(await field.evaluate(el => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain","通常の貼り付け");
    return el.dispatchEvent(new ClipboardEvent("paste", { clipboardData:transfer,bubbles:true,cancelable:true }));
  })).toBe(true);
  expect(uploads).toHaveLength(0);
  expect(creates).toBe(0);
  await expect(note).toHaveCount(0);
  await dialog.getByLabel("送信データについて").click();
  await expect(dialog.locator(".ask-data-info-panel")).toContainText("添付ファイルは送信しません");
  await dialog.getByLabel("送信データについて").click();
  await page.setViewportSize({ width:1280,height:900 });
  const preview = dialog.getByRole("button", { name:"架空の通知画面.jpg に書き込む" });
  const before = await preview.locator("img").getAttribute("src");
  await preview.click();
  const canvas = page.locator(".hayate-markup canvas");
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 15, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + 50, { steps:10 });
  await page.mouse.up();
  await page.getByRole("button", { name:"反映",exact:true }).click();
  await expect(canvas).toBeHidden();
  await expect(preview.locator("img")).not.toHaveAttribute("src",before!);
  await expect(preview.locator("img")).toHaveAttribute("src", /^data:image\/jpeg/);
  const marked = await preview.locator("img").getAttribute("src");
  await page.setViewportSize({ width:390,height:844 });
  await capture(page, "hayate-attachment-draft");
  await field.fill("通知画面を修正したい");
  await dialog.locator("form button[type=submit]").click();
  const confirm = dialog.locator("[data-gemini]");
  const create = dialog.getByRole("button", {name:"タスクを作成",exact:true});
  await expect(confirm).toHaveCount(0);
  await openProposal(dialog);
  await expect(create).toBeVisible();
  expect(asks).toHaveLength(1);
  expect(asks[0]).toMatchObject({ question:"通知画面を修正したい" });
  expect(JSON.stringify(asks[0])).not.toMatch(/attachment|架空の通知画面|data:image/);
  expect(uploads).toHaveLength(0);
  expect(creates).toBe(0);
  await expect(dialog.locator(".hayate-task-attachment-note")).toHaveText("画像1枚を担当 AI と引き継ぎ先に共有");
  await capture(page, "attachment-confirm");
  await dialog.getByRole("button", { name: "今回は作らない" }).click();
  await expect(dialog.locator(".hayate-answer")).toContainText("見送り");
  expect(creates).toBe(0);
  expect(uploads).toHaveLength(0);
  await expect(note).toHaveCount(0);
  await expect(preview).toBeEnabled();
  await field.fill("通知画面の修正を依頼");
  await field.press("Enter");
  await openProposal(dialog);
  const proposal = dialog.locator(".hayate-task-confirm");
  await expect(proposal.getByText(/担当 AI と引き継ぎ先に共有/)).toBeHidden();
  const reuse = proposal.getByRole("button", { name:"架空の通知画面.jpg をこの案に追加" });
  await expect(reuse.locator("img")).toHaveAttribute("src",marked!);
  await reuse.click();
  await expect(proposal.locator(".hayate-task-attachment-note")).toHaveText("画像1枚を担当 AI と引き継ぎ先に共有");
  await proposal.getByRole("button",{name:"架空の通知画面.jpg をこの案から外す"}).click();
  await expect(reuse).toBeVisible();
  await reuse.click();
  await capture(page,"selected-image");
  await expect(create).toBeVisible();
  expect(asks).toHaveLength(2);
  expect(queries.length).toBeGreaterThanOrEqual(2);
  for (const payload of [...queries, ...asks]) {
    expect(JSON.stringify(payload)).not.toMatch(/架空の通知画面|貼り付け画像|data:image|inlineData|inline_data|image\/(png|jpeg)|fileData/);
  }
  expect(creates).toBe(0);
  expect(uploads).toHaveLength(0);
  await create.click();
  await expect(dialog.getByText(/タスクは作成済みです。画像を保存できませんでした/)).toBeVisible();
  await expect(dialog.locator(".hayate-attach-list").getByText("架空の通知画面.jpg")).toBeVisible();
  await expect(preview).toBeDisabled();
  await capture(page, "attachment-retry");
  await dialog.getByRole("button",{name:"残りの添付を再確認"}).click();
  await expect(dialog.getByText("タスクを作成しました",{exact:false})).toBeVisible();
  await expect(note).toBeHidden();
  await expect(dialog.getByText("画像をタスクに添付しました。",{exact:true})).toBeVisible();
  await capture(page, "attachment-saved");
  expect(creates).toBe(1);
  expect(uploads).toHaveLength(2);
  for (const body of bodies) expect(body.equals(Buffer.from(marked!.split(",")[1], "base64"))).toBe(true);
  expect(uploads[0]).toBe(uploads[1]);
  const saved = await page.request.get(taskPath);
  expect(saved.ok()).toBe(true);
  const { attachments } = await saved.json();
  expect(attachments).toHaveLength(1);
  expect(attachments).toMatchObject([{name:"架空の通知画面.jpg", media:"image/jpeg", shared:true}]);
});

test.describe("Todo の画像に手描き", () => {
  test.use({ hasTouch:true, isMobile:true });
  for (const width of [320,390]) test(width + "px で取り消し・キャンセル・反映して下書きを維持", async ({ page }) => {
    await page.setViewportSize({ width,height:width === 320 ? 568 : 844 });
    await setup(page, "markup-" + width + "-" + test.info().repeatEachIndex);
    await page.goto("/#todo");
    const chat = await openHayate(page);
    const field = chat.locator("textarea").first();
    await field.fill("この部分を直したい");
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 600; canvas.height = 800;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#eff5ff"; ctx.fillRect(0,0,600,800);
      ctx.fillStyle = "#194697"; ctx.fillRect(0,0,600,136);
      ctx.fillStyle = "white"; ctx.font = "bold 40px sans-serif"; ctx.fillText("お知らせ",42,84);
      for (const [i,title] of ["下書き","確認待ち","完了"].entries()) {
        const y = 190 + i * 190;
        ctx.fillStyle = "white"; ctx.fillRect(30,y,540,144);
        ctx.fillStyle = "#193966"; ctx.font = "bold 32px sans-serif"; ctx.fillText(title,64,y+62);
        ctx.fillStyle = "#c6d9ef"; ctx.fillRect(64,y+92,260,14);
      }
      return canvas.toDataURL();
    });
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"),chat.getByRole("button",{name:"ファイルを添付",exact:true}).tap()]);
    await chooser.setFiles({ name:"見本.png", mimeType:"image/png", buffer:Buffer.from(png.split(",")[1],"base64") });
    const edit = chat.getByRole("button",{name:"見本.png に書き込む"});
    await expect(edit).toBeEnabled();
    await expect(field).not.toBeFocused();
    const original = await edit.locator("img").getAttribute("src");
    const editor = page.getByRole("dialog",{ name:"画像に書き込む" });
    const canvas = editor.locator("canvas");
    const apply = editor.getByRole("button",{name:"反映",exact:true});
    const session = await page.context().newCDPSession(page);
    async function circle() {
      const box = (await canvas.boundingBox())!;
      for (let i=0; i<=32; i++) {
        const angle = i * Math.PI / 16;
        const x = box.x + box.width * (.33 + .28 * Math.cos(angle));
        const y = box.y + box.height * (.56 + .11 * Math.sin(angle));
        await session.send("Input.dispatchTouchEvent",{type:i ? "touchMove" : "touchStart",touchPoints:[{x,y}]});
      }
      await session.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await expect(apply).toBeEnabled();
    }
    await edit.tap();
    await expect(apply).toBeDisabled();
    await editor.getByRole("button",{name:"丸",exact:true}).tap();
    await canvas.tap();
    await expect(apply).toBeEnabled();
    await editor.getByRole("button",{name:"取り消す"}).tap();
    await expect(apply).toBeDisabled();
    await editor.getByRole("button",{name:"やり直す"}).tap();
    await expect(apply).toBeEnabled();
    await capture(page,"circle-"+width);
    await editor.getByRole("button",{name:"取り消す"}).tap();
    await editor.getByRole("button",{name:"ペン",exact:true}).tap();
    await circle();
    await expect(editor.getByRole("button",{name:"やり直す"})).toBeDisabled();
    await editor.getByRole("button",{name:"取り消す"}).tap();
    await expect(apply).toBeDisabled();
    await circle();
    await editor.getByRole("button",{name:"キャンセル"}).tap();
    await expect(editor).toBeHidden();
    await expect(edit.locator("img")).toHaveAttribute("src",original!);
    await edit.tap();
    await circle();
    await capture(page,"draw-" + width);
    await apply.tap();
    await expect(editor).toBeHidden();
    await expect(edit.locator("img")).not.toHaveAttribute("src",original!);
    await expect(field).toHaveValue("この部分を直したい");
    await expect(field).not.toBeFocused();
    await capture(page,"applied-" + width);
    await edit.tap();
    const red = await canvas.evaluate(el => {
      const pixels = (el as HTMLCanvasElement).getContext("2d")!.getImageData(360,440,12,16).data;
      return pixels.some((v,i) => i%4===0 && v>200 && pixels[i+1]<100);
    });
    expect(red).toBe(true);
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    await expect(chat).toBeVisible();
    const marked = await edit.locator("img").getAttribute("src");
    const guard = page.getByRole("dialog", { name:"下書きを破棄しますか？" });
    await chat.getByRole("button",{name:"閉じる",exact:true}).tap();
    await expect(guard).toBeVisible();
    await capture(page, "draft-guard-" + width);
    await guard.getByRole("button",{name:"編集に戻る"}).tap();
    await expect(field).toHaveValue("この部分を直したい");
    await expect(edit.locator("img")).toHaveAttribute("src",marked!);
    await field.fill("");
    await page.keyboard.press("Escape");
    await expect(guard).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(guard).toBeHidden();
    await expect(edit.locator("img")).toHaveAttribute("src",marked!);
    await page.keyboard.press("Escape");
    await guard.getByRole("button",{name:"破棄して閉じる"}).tap();
    await expect(chat).toHaveCount(0);
    await openHayate(page,false);
    await expect(chat.locator(".hayate-attach-list li")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(chat).toHaveCount(0);
    await session.detach();
  });
});
