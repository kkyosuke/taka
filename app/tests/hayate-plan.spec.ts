import { expect, test } from "@playwright/test";
import { readable, seedDisplay } from "./contrast";
import { call, stubHayate } from "./hayate-provider";
import { openHayate, openProposal, proposeQuick } from "./hayate-quick";
import { capture, setup } from "./workflow";

test.use({ reducedMotion: "reduce", hasTouch: true, locale: "ja-JP", timezoneId: "America/Los_Angeles" });
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "wait" }); });

test("未選択の番号照会で日程を確認し、その依頼だけを手動で編集できる", async ({ page }) => {
  const { api, origin } = await setup(page, "hayate-number-lookup");
  await api("", { title: "会場に連絡" }, 201);
  const task = await (await page.request.post("/api/tasks/requests", {
    headers: { origin }, data: { title: "受付に連絡", dueOn: "2030-01-02", requestId: crypto.randomUUID() },
  })).json();
  await stubHayate(page, () => call("get_task", { number: 2 }));
  await page.goto("/app");
  const chat = await openHayate(page, false);
  const field = chat.locator(".ask-message textarea");
  await field.fill("#2 の日付は？");
  await field.press("Control+Enter");
  const answer = chat.locator(".hayate-answer");
  await expect(answer.locator(".hayate-result")).toContainText("開始 未設定 ・ 期限 2030/01/02");
  await expect(chat.locator(".hayate-context-dock")).toBeHidden();
  await capture(page, "number-lookup-390");
  await answer.getByRole("button", { name:"日付・依頼を編集" }).click();
  const editor = page.locator("#request-editor[open]");
  await expect(editor.locator("[name=title]")).toHaveValue(task.title);
  await editor.locator("[name=dueOn]").fill("2030-01-03");
  await editor.getByRole("button", { name:"変更を確定" }).click();
  await expect(answer.locator(".hayate-result-dates")).toContainText("2030/01/03");
  expect((await api("/" + task.id)).dueOn).toBe("2030-01-03");
});

test("タスク案では入力途中の日付を未設定として送らず、修正後だけ作成する", async ({ page }) => {
  const { api } = await setup(page, "hayate-incomplete-date");
  await stubHayate(page, () => call("propose_task", { title:"会場に連絡", description:"開場時刻を伝える。" }));
  await page.goto("/app");
  const chat = await openHayate(page, false);
  await proposeQuick(chat, "会場に連絡するタスクを作って");
  const card = chat.getByRole("dialog", { name:"タスク案の確認" });
  const create = card.getByRole("button", { name:"タスクを作成", exact:true });
  const due = card.locator("[name=dueOn]");
  await due.focus();
  await page.keyboard.press("1");
  await page.keyboard.press("2");
  expect(await due.evaluate((el: HTMLInputElement) => el.validity.badInput)).toBe(true);
  await expect(create).toBeDisabled();
  await expect(card.getByRole("status")).toContainText("期限");
  await capture(page, "partial-date-390");
  await due.fill("2030-01-02");
  await expect(create).toBeEnabled();
  expect((await api("")).tasks).toHaveLength(0);
  await create.click();
  await expect(chat.locator("[data-outcome=created]")).toBeVisible();
  expect((await api("")).tasks).toMatchObject([{ dueOn: "2030-01-02" }]);
});

test("変更案のない返答で確定を求められても元の依頼を選べる", async ({ page }) => {
  const { api } = await setup(page, "hayate-no-proposal");
  await stubHayate(page, question => question.includes("作って")
    ? call("propose_task", { title:"受付に連絡", description:"開場時刻を伝える。" })
    : question.includes("もう一度")
    ? call("ask_user", { question:"画面で確定してください。", options:["確定", "キャンセル"] })
    : { text: "明日に変更します。画面から確定をお願いします。" });
  await page.goto("/app");
  const chat = await openHayate(page, false);
  await proposeQuick(chat, "受付に連絡するタスクを作って");
  await chat.getByRole("button", { name:"タスクを作成", exact:true }).click();
  await expect(chat.locator("[data-outcome=created]")).toBeVisible();
  const field = chat.locator(".ask-message textarea");
  await field.fill("期限を明日に変更して");
  await field.press("Control+Enter");
  const answer = chat.locator(".hayate-answer");
  await expect(answer).toContainText("変更案はありません");
  await expect(answer).not.toContainText("確定をお願い");
  await answer.getByRole("button", { name:"日付・依頼を編集" }).click();
  const editor = page.locator("#request-editor[open]");
  await expect(editor.locator("[name=dueOn]")).toHaveValue("");
  await editor.getByText("キャンセル").click();
  await field.fill("もう一度お願い");
  await field.press("Control+Enter");
  await expect(answer.locator(".hayate-edit-lookup")).toBeVisible();
  await expect(answer).not.toContainText("画面で確定");
  await expect(answer.getByRole("button", { name:"確定", exact:true })).toHaveCount(0);
  expect((await api("")).tasks).toMatchObject([{ title:"受付に連絡", dueOn:null }]);
});

for (const width of [320, 390, 1280]) {
  test(`ハヤテで日付を確認・修正して登録し、編集案は本人の確定後だけ反映する ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 600 : 844 });
    await seedDisplay(page, { theme: width === 390 ? "dark" : "light" });
    const { api, origin } = await setup(page, "hayate-plan-" + width);
    const sent = await stubHayate(page, question => {
      if (question === "日付を解除") return call("propose_action", { action: "edit", startAt: null, dueOn: null });
      if (question === "開始を翌朝に変更して件名と概要を直して") return call("propose_action", {
        action: "edit", title: "見積書を送る", description: "確認済みの見積書を送付する。",
        startAt: "2030-01-02T08:30", priority: "urgent",
      });
      return call("propose_task", {
        title: "見積書を確認する", description: "金額と納期を確認する。",
        startAt: "2029-12-31T15:00Z", dueOn: "2030-01-01", priority: "high",
      });
    });
    await page.goto("/app");
    const chat = await openHayate(page, false);
    const field = chat.locator(".ask-message textarea");
    await proposeQuick(chat, "1月1日に見積書を確認するタスクを作って");
    const card = chat.getByRole("dialog", { name: "タスク案の確認" });
    const date = card.locator("[name=startDate]");
    const time = card.locator("[name=startTime]");
    const due = card.locator("[name=dueOn]");
    const create = card.getByRole("button", { name: "タスクを作成", exact: true });
    await expect(date).toHaveValue("2030-01-01");
    await expect(time).toHaveValue("00:00");
    await expect(due).toHaveValue("2030-01-01");
    await expect(card.locator("select:visible")).toHaveCount(0);
    const priority = card.getByRole("combobox", { name: "優先度" });
    await expect(priority).toContainText("高");
    await readable(date);
    await readable(due);
    await date.clear();
    await expect(card.getByRole("status")).toContainText("開始日も入力");
    await expect(create).toBeDisabled();
    await date.fill("2030-01-02");
    await expect(card.getByRole("status")).toContainText("期限日");
    await expect(create).toBeDisabled();
    await date.fill("2030-01-01");
    await time.fill("09:30");
    await due.fill("2030-01-03");
    if (width === 1280) {
      await priority.press("ArrowDown");
      await priority.press("ArrowDown");
      await priority.press("Enter");
    } else {
      await priority.tap();
      await card.getByRole("option", { name: "通常", exact: true }).tap();
    }
    await expect(create).toBeEnabled();
    await page.keyboard.press("Escape");
    expect((await api("")).tasks).toHaveLength(0);
    await openProposal(chat);
    await expect(time).toHaveValue("09:30");
    await expect(priority).toContainText("通常");
    expect((await priority.boundingBox())!.y).toEqual((await due.boundingBox())!.y);
    expect((await time.boundingBox())!.y).toEqual((await date.boundingBox())!.y);
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth &&
      el.querySelector(".hayate-proposal-body")!.scrollWidth <= el.querySelector(".hayate-proposal-body")!.clientWidth)).toBe(true);
    await expect(create).toBeInViewport({ ratio: 1 });
    await capture(page, "hayate-plan-create-" + width);
    await create.click();
    await expect(chat.locator("[data-outcome=created]")).toBeVisible();
    const [task] = (await api("")).tasks;
    expect(task).toMatchObject({ startAt: "2030-01-01T00:30:00.000Z", dueOn: "2030-01-03", priority: "normal" });
    await field.fill("開始を翌朝に変更して件名と概要を直して");
    await field.press("Control+Enter");
    const preview = chat.getByRole("button", { name: "編集案を確認" });
    await expect(preview).toBeVisible();
    expect(sent.at(-1)?.history?.[0].answer).toContain("2030-01-01 09:30");
    await expect(chat.locator(".hayate-edit-summary")).toContainText("2030/01/02 08:30");
    await capture(page, "hayate-plan-chat-" + width);
    await preview.click();
    const editor = page.locator("#request-editor[open]");
    await expect(editor.getByLabel("タイトル")).toHaveValue("見積書を送る");
    await expect(editor.locator("[name=description]")).toHaveValue("確認済みの見積書を送付する。");
    await expect(editor.locator("[name=startDate]")).toHaveValue("2030-01-02");
    await expect(editor.locator("[name=startTime]")).toHaveValue("08:30");
    await expect(editor.locator("[name=dueOn]")).toHaveValue("2030-01-03");
    await expect(editor.getByRole("combobox", { name: "優先度" })).toContainText("緊急");
    const confirm = editor.getByRole("button", { name: "変更を確定" });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await capture(page, "hayate-plan-edit-" + width);
    await editor.getByText("キャンセル").click();
    expect((await api("/" + task.id)).title).toBe("見積書を確認する");
    await preview.click();
    await editor.locator("[name=startTime]").fill("10:00");
    const path = "/api/tasks/requests/" + task.id;
    await page.route("**" + path, route => route.fulfill({ status: 503, json: { error: "一時エラー" } }), { times: 1 });
    await confirm.click();
    await expect(editor.getByRole("alert")).toBeVisible();
    await expect(editor.locator("[name=startTime]")).toHaveValue("10:00");
    await confirm.click();
    await expect(chat.locator(".hayate-answer")).toContainText("変更を保存しました");
    await expect(preview).toHaveCount(0);
    expect(await api("/" + task.id)).toMatchObject({
      title: "見積書を送る", startAt: "2030-01-02T01:00:00.000Z", dueOn: "2030-01-03", priority: "urgent",
    });
    await field.fill("日付を解除");
    await field.press("Control+Enter");
    await preview.click();
    await expect(editor.locator("[name=startDate]")).toHaveValue("");
    await expect(editor.locator("[name=startTime]")).toHaveValue("");
    await expect(editor.locator("[name=dueOn]")).toHaveValue("");
    if (width === 320) {
      await editor.getByText("キャンセル").click();
      const latest = await (await page.request.get("/api/tasks/" + task.id)).json();
      const updated = await page.request.patch(path, { headers: { origin },
        data: { requestVersion: Date.parse(latest.requestUpdatedAt), title: "別の端末で編集済み" } });
      expect(updated.ok()).toBe(true);
      await preview.click();
      await expect(page.locator(".hayate-action-dialog[open]")).toContainText("タスクが更新されました");
      await expect(confirm).toHaveCount(0);
    } else {
      const cleared = page.waitForRequest(req => req.method() === "PATCH" && req.url().endsWith(path));
      await confirm.click();
      expect((await cleared).postDataJSON()).toEqual({ requestVersion: expect.any(Number), startAt: null, dueOn: null });
      await expect(editor).toHaveCount(0);
      expect(await api("/" + task.id)).toMatchObject({ startAt: null, dueOn: null, priority: "urgent", title: "見積書を送る" });
    }
    expect((await api("")).tasks).toHaveLength(1);
  });
}
