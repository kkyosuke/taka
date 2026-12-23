import { expect, test, type Page } from "@playwright/test";
import { chooseOption } from "./board-choice";
import { readable, setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

test.use({ hasTouch: true, extraHTTPHeaders: { "x-forwarded-for": "198.51.100.162" } });

async function submit(page: Page, key: string, review = false) {
  const { api, agent } = await setup(page, "revision-image-" + key);
  const { id } = await api("", { title: "読書会のお知らせ" }, 201);
  await api("/" + id + "/claim", {});
  async function tool(name: string, args = {}) {
    const response = await page.request.post("/mcp", {
      headers: { Authorization: "Bearer " + agent.token, Accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { task_id: id, ...args } } },
    });
    expect(response.ok()).toBe(true);
    const { result } = await response.json();
    expect(result.isError).not.toBe(true);
    return result.structuredContent;
  }
  const upload = async (version: number, day: string) => {
    const data = await page.evaluate(date => {
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = 540;
      const c = canvas.getContext("2d")!;
      c.fillStyle = "#f9f4e7";
      c.fillRect(0, 0, 960, 540);
      c.fillStyle = "#195750";
      c.font = "bold 25px sans-serif";
      c.fillText("BOOK CLUB    /    VOL. 12", 64, 85);
      c.font = "bold 70px sans-serif";
      c.fillText("日曜の読書会", 60, 204);
      c.font = "38px sans-serif";
      c.fillText("4 / " + date + "　10:30 – 12:00", 64, 303);
      c.beginPath();
      c.roundRect(64, 387, 286, 82, 41);
      c.fill();
      c.fillStyle = "white";
      c.font = "bold 32px sans-serif";
      c.fillText("参加を申し込む", 94, 440);
      for (const [i, color] of ["#ed946d", "#d7ae53", "#478977"].entries()) {
        c.fillStyle = color;
        c.fillRect(642 + i * 80, 107 + i * 38, 68, 330 - i * 38);
        c.fillStyle = "#fff8da";
        c.fillRect(653 + i * 80, 128 + i * 38, 46, 8);
      }
      return canvas.toDataURL().split(",")[1];
    }, day);
    return tool("submit_artifact", { version, name: "読書会.png", data_base64: data });
  };
  const file = await upload(1, "19");
  await tool("submit_artifact", { version: 1, name: "開催概要.html", html: "<p>開催概要</p>" });
  await api("/" + id + "/questions", {
    version: 1, message: "日付と申し込みボタンをご確認ください。",
    ...(review ? { questionType: "review" } : {}),
  });
  return { id, file, tool, api, upload };
}

for (const mobile of [true, false]) test((mobile ? "スマホ Todo" : "PC 詳細") + " から提出画像に丸印を付け、担当 AI と履歴で同じ版を確認", async ({ page }) => {
  const mode = mobile ? "mobile" : "desktop";
  if (!mobile) await page.setViewportSize({ width: 1280, height: 860 });
  const { id, file, tool, api, upload } = await submit(page, mode, !mobile);
  if (!mobile) await setDarkMode(page);
  await page.goto("/app?revision=" + mode + (mobile ? "#todo" : "#tasks/" + id));
  const root = page.locator(mobile ? "#cards" : "#w02");
  const form = root.locator("form.reply");
  const field = form.locator("textarea");
  await field.fill("調整をお願いします。");
  await root.locator(".artifact-open").click();
  const start = page.locator(".revision-start");
  await expect(start).toBeHidden();
  await chooseOption(page.getByRole("combobox", { name: "成果物を選ぶ" }), file.id);
  await expect(start).toBeVisible();
  const preview = page.locator(".work-dialog .attachment-preview img");
  await expect(preview).toHaveAttribute("alt", file.name);
  await preview.evaluate(el => (el as HTMLImageElement).decode());
  await capture(page, "revision-picker-" + mode);
  await page.getByText("変更前と比較").click();
  await expect(start).toBeHidden();
  await page.getByText("比較を閉じる").click();
  await start.click();
  const editor = page.locator(".image-editor");
  const canvas = editor.locator("canvas");
  const save = editor.locator("[data-apply]");
  await expect(save).toBeDisabled();
  await expect(editor.locator("textarea")).toHaveCount(0);
  await canvas.tap();
  await editor.locator("[data-undo]").click();
  await expect(save).toBeDisabled();
  await editor.locator("[data-redo]").click();
  await expect(save).toBeEnabled();
  await editor.locator("[data-cancel]").click();
  await expect(field).toHaveValue("調整をお願いします。");
  await start.click();
  await expect(canvas).toBeVisible();
  const rect = (await canvas.boundingBox())!;
  const x = rect.x + rect.width * 125 / 960, y = rect.y + rect.height * 290 / 540;
  if (mobile) await page.touchscreen.tap(x, y);
  else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + rect.width * 79 / 960, y, { steps: 8 });
    await page.mouse.up();
  }
  await canvas.tap({ position: { x: rect.width * .22, y: rect.height * .79 } });
  await expect(editor.locator("output")).toHaveText("丸印 2件");
  await editor.getByRole("button", { name:"ペン" }).click();
  await page.mouse.move(rect.x + rect.width * .09, rect.y + rect.height * .42);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * .51, rect.y + rect.height * .42, { steps:12 });
  await page.mouse.up();
  await expect(editor.locator("output")).toHaveText("丸印 2件 · ペン 1本");
  const memo = editor.locator(".image-memo input");
  await expect(memo).toBeHidden();
  await capture(page, "revision-numbers-" + mode);
  await editor.getByRole("button", { name:"②にメモ" }).click();
  await expect(memo).toBeFocused();
  await memo.fill("ボタンを少し大きく");
  await editor.getByRole("button", { name:"①のメモ" }).click();
  await memo.fill("日付を太字に");
  await capture(page, "revision-note-" + mode);
  await editor.getByRole("button", { name:"完了", exact:true }).click();
  const message = "調整をお願いします。\n① 日付を太字に\n② ボタンを少し大きく";

  await readable(save);
  await capture(page, "revision-image-" + mode);
  await save.click();
  await expect(editor).toHaveCount(0);
  await expect(form.locator('input[value="request_changes"]')).toBeChecked();
  await expect(field).toHaveValue(message);
  const draft = form.locator(".revision-draft");
  await expect(draft).toContainText("丸印 2件");
  await form.locator('input[value="approve"]').check();
  await expect(draft).toBeHidden();
  await expect(field).toHaveValue("調整をお願いします。");
  await form.locator('input[value="request_changes"]').check();
  await expect(field).toHaveValue(message);
  if (!mobile) {
    await form.locator('input[value="approve"]').check();
    await field.fill("あ".repeat(4999));
    await form.locator('input[value="request_changes"]').check();
    await expect(field).toHaveValue("あ".repeat(4999) + "\n① 日付を太字に\n② ボタンを少し大きく");
    expect(await field.evaluate(el => (el as HTMLTextAreaElement).checkValidity())).toBe(false);
    await field.fill(message);
    expect(await field.evaluate(el => (el as HTMLTextAreaElement).checkValidity())).toBe(true);
  }
  await draft.getByTitle("書き込みを編集").click();
  await editor.getByRole("button", { name:"①のメモを編集" }).click();
  await expect(memo).toHaveValue("日付を太字に");
  await memo.fill("破棄するメモ");
  await memo.press("Enter");
  await editor.locator("[data-undo]").click();
  await expect(editor.locator("output")).toHaveText("丸印 2件");
  await editor.locator("[data-cancel]").click();
  await expect(draft).toContainText("丸印 2件 · ペン 1本");
  expect((await tool("get_task")).version).toBe(2);
  const send = form.locator('button[type="submit"]');
  await send.scrollIntoViewIfNeeded();
  await capture(page, "revision-draft-" + mode);
  if (mobile) {
    await page.route("**/api/tasks/*/replies", route => route.abort(), { times: 1 });
    await send.click();
    await expect(root.locator(".reply-error")).toContainText("再送");
    await expect(draft).toBeVisible();
    await expect(field).toHaveValue(message);
  }
  await send.click();
  await expect(form).toHaveCount(0);
  const reply = (await tool("get_task")).events.at(-1);
  expect(reply).toMatchObject({ reviewDecision: "request_changes", body: message,
    revisionImage: { attachmentId: file.id, marks: { width: 960, height: 540 } } });
  const { circles, strokes } = reply.revisionImage.marks;
  expect(strokes).toHaveLength(1);
  expect(strokes[0].length).toBeGreaterThan(1);
  expect(Math.abs(strokes[0][0][0] - 86)).toBeLessThan(5);
  expect(Math.abs(strokes[0].at(-1)[0] - 490)).toBeLessThan(5);
  expect(circles).toHaveLength(2);
  expect(circles[0]).not.toHaveProperty("memo");
  expect(Math.abs(circles[0].x - 125)).toBeLessThan(5);
  expect(Math.abs(circles[0].y - 290)).toBeLessThan(5);
  expect(Math.abs(circles[0].radius - (mobile ? 43 : 79))).toBeLessThan(4);
  expect(await tool("get_attachment", { attachment_id: reply.revisionImage.attachmentId }))
    .toMatchObject({ attachment_id: file.id, media: "image/png" });
  await api("/" + id + "/resume", { version: 3, message: "日付とボタンを調整しました。" });
  await upload(4, "26");
  await page.goto("/app?history=" + mode + "#tasks/" + id);
  const history = page.locator(".revision-history");
  await history.locator("summary").click();
  await expect(history).toContainText("日付とボタンを調整しました。");
  const original = page.waitForRequest(r => r.url().endsWith("/attachments/" + file.id));
  await history.locator(".revision-view").click();
  await original;
  await expect(history).toContainText(message);
  await expect(editor.locator("textarea")).toHaveCount(0);
  await expect(editor.locator("output")).toHaveText("丸印 2件 · ペン 1本");
  await expect(canvas).toHaveText(/1番.*2番/);
  await expect(save).toHaveCount(0);
  await capture(page, "revision-history-" + mode);
});

for (const mode of ["承認", "通常返信", "共有解除"]) test(mode + " のとき丸印を担当 AI に送らない", async ({ page }) => {
  const { id, file, tool } = await submit(page, ["承認", "通常返信", "共有解除"].indexOf(mode).toString());
  await page.setViewportSize({ width: 320, height: 800 });
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({ theme: "light" })));
  await page.goto("/app?check#todo");
  const form = page.locator("#cards form.reply");
  const picker = page.locator("#cards .artifact-open");
  const select = async () => {
    await picker.click();
    await chooseOption(page.getByRole("combobox", { name: "成果物を選ぶ" }), file.id);
  };
  await select();
  await page.locator(".revision-start").click();
  const editor = page.locator(".image-editor");
  const canvas = editor.locator("canvas");
  await canvas.focus();
  await canvas.press("ArrowDown");
  await canvas.press("-");
  for (let i = 0; i < 21; i++) await canvas.press("Enter");
  await expect(editor.locator("output")).toHaveText("丸印 20件");
  await expect(editor.getByRole("button", { name:"⑳にメモ" })).toBeInViewport();
  await editor.locator("[data-apply]").click();
  await form.locator("textarea").fill("確認しました");
  const send = form.locator('button[type="submit"]');
  if (mode === "共有解除") {
    const response = await page.request.patch("/api/tasks/" + id + "/attachments/" + file.id, {
      headers: { origin: new URL(page.url()).origin }, data: { shared: false },
    });
    expect(response.ok()).toBe(true);
    await send.click();
    await expect(page.locator(".reply-error")).toContainText("書き込みを外し");
    expect((await tool("get_task")).version).toBe(2);
    await select();
    await expect(page.locator(".revision-start")).toBeDisabled();
    await page.getByRole("dialog", { name: "成果物" }).getByLabel("閉じる", { exact: true }).click();
    await form.getByLabel("修正の書き込みを外す").click();
  } else {
    await form.getByRole("radio", { name: mode }).check();
  }
  await expect(form.locator(".revision-draft")).toBeHidden();
  await send.click();
  await expect(form).toHaveCount(0);
  const result = await tool("get_task");
  expect(result.version).toBe(3);
  const reply = result.events.at(-1);
  expect(reply.reviewDecision).toBe(mode === "承認" ? "approve" : mode === "通常返信" ? null : "request_changes");
  expect(reply.body).toBe("確認しました");
  expect(reply).not.toHaveProperty("revisionImage");
});

test("拡大した画像を移動してペンだけで指示し、元画像の座標で送る", async ({ page }) => {
  const { file, tool } = await submit(page, "zoom");
  await page.goto("/app?zoom#todo");
  const form = page.locator("#cards form.reply");
  await page.locator("#cards .artifact-open").click();
  await chooseOption(page.getByRole("combobox", { name:"成果物を選ぶ" }), file.id);
  await page.locator(".revision-start").click();
  const editor = page.locator(".image-editor");
  const canvas = editor.locator("canvas");
  await expect(canvas).toBeVisible();
  const base = (await canvas.boundingBox())!;
  const cx = base.x + base.width / 2, cy = base.y + base.height / 2;
  await editor.getByLabel("2倍に拡大").tap();
  await editor.getByRole("button", { name:"移動" }).tap();
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 160, cy, { steps:10 });
  await page.mouse.up();
  await expect(editor.locator("[data-apply]")).toBeDisabled();
  const rect = (await canvas.boundingBox())!;
  expect(rect.width).toBeCloseTo(base.width * 2, 0);
  expect(rect.x).toBeCloseTo(cx - base.width + 160, 0);
  await editor.getByRole("button", { name:"ペン" }).tap();
  const y = rect.y + rect.height * 325 / 540;
  const x = rect.x + rect.width * 65 / 960;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 120, y, { steps:12 });
  await page.mouse.up();
  await capture(page, "revision-zoom");
  await editor.getByLabel("全体を表示").tap();
  await expect(editor.locator("output")).toHaveText("ペン 1本");
  const compare = editor.locator("[data-compare]");
  await compare.hover();
  await page.mouse.down();
  await expect(editor.locator("output")).toHaveText("元画像");
  await page.mouse.move(cx, cy);
  await page.mouse.up();
  await expect(editor.locator("output")).toHaveText("ペン 1本");
  await editor.locator("[data-apply]").tap();
  await expect(form.locator(".revision-draft")).toContainText("ペン 1本");
  await expect(form.locator("textarea")).toHaveValue("");
  await form.locator('button[type="submit"]').click();
  await expect(form).toHaveCount(0);
  const { marks } = (await tool("get_task")).events.at(-1).revisionImage;
  expect(marks.circles).toEqual([]);
  expect(marks.strokes).toHaveLength(1);
  expect(Math.abs(marks.strokes[0][0][0] - 65)).toBeLessThan(3);
  expect(Math.abs(marks.strokes[0][0][1] - 325)).toBeLessThan(3);
});
