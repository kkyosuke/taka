import { registerAgent } from "./task-client";
import { chooseOption } from "./board-choice";
import { test,expect } from "@playwright/test";
import { setup,capture, fetchUnconditional } from "./workflow";
import { readable, setDarkMode } from "./contrast";
test("Webから直列の予定を作成して停止、再開する", async ({page})=>{
  const {agent} = await setup(page,"web-plan");
  const reviewer = await registerAgent(page,"Reviewer");
  await setDarkMode(page);
  await page.goto("/app#schedules");
  await page.getByRole("button",{name:"定期予定を追加"}).click();
  const form = page.locator(".plan-form");
  for (const [key,value] of Object.entries({title:"朝の分析",goal:"週末の売上を確認",work:"日別に集計",done:"結果を共有"}))
    await form.locator("[name="+key+"]").fill(value);
  await chooseOption(form.locator("[name=agentId]"),agent.id);
  await chooseOption(form.locator("[name=overlap]"), "serial");
  const add = form.getByRole("button",{name:"＋ 子タスクを追加"});
  const steps = form.locator("[name=step]");
  for (const text of ["集計","報告","検算","不要"]) {
    await add.click();
    await steps.last().fill(text);
  }
  const inherited = form.getByRole("combobox",{name:"子タスク 1の担当"});
  await chooseOption(inherited,reviewer.id);
  await expect(inherited.locator(".ask-project-name")).toBeHidden();
  await expect(inherited.locator(".ask-project-icon .agent")).toBeVisible();
  await expect(inherited).toHaveAccessibleDescription("Reviewer");
  await expect(inherited).toHaveAttribute("title", "Reviewer");
  await chooseOption(inherited,{label:"親タスクの担当を継承"});
  await expect(inherited).toHaveAccessibleDescription("親タスクの担当を継承");
  await expect(inherited.locator(".ask-project-name")).toBeHidden();
  await expect(inherited.locator(".ask-project-icon svg")).toBeVisible();
  await chooseOption(form.getByRole("combobox",{name:"子タスク 3の担当"}),reviewer.id);
  await form.getByRole("button",{name:"子タスク 4を削除"}).click();
  await form.locator("[type=submit]").scrollIntoViewIfNeeded();
  const handles = form.getByRole("button",{name:/を並べ替え/});
  await expect(handles).toHaveCount(3);
  const values = () => steps.evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value));
  const start = (await handles.last().boundingBox())!;
  const target = (await handles.nth(1).boundingBox())!;
  const point = (r:typeof start) => ({x:r.x+r.width/2,y:r.y+r.height/2});
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point(start)]});
  await client.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[point(target)]});
  await expect(form.locator(".step-dragging")).toHaveCount(1);
  await expect(form.locator(".step-dragging")).toHaveCSS("background-color", "rgb(34, 57, 91)");
  await readable(form.locator(".step-dragging input[name=step]"));
  await capture(page,"schedule-drag");
  await client.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await expect.poll(values).toEqual(["集計","検算","報告"]);
  for (const width of [320,1280,390]) {
    await page.setViewportSize({width,height:844});
    await form.locator("[type=submit]").scrollIntoViewIfNeeded();
    const field = (await steps.nth(1).boundingBox())!;
    const picker = (await form.getByRole("combobox",{name:"子タスク 2の担当"}).boundingBox())!;
    expect((await inherited.boundingBox())!.width).toBeLessThanOrEqual(50);
    expect((await steps.first().boundingBox())!.width).toBe(field.width);
    expect(picker.x).toBeGreaterThanOrEqual(field.x + field.width);
    expect(Math.abs(field.y + field.height/2 - picker.y - picker.height/2)).toBeLessThan(2);
    expect(await form.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page,"step-row-" + width);
  }
  await capture(page,"schedule");
  await handles.nth(1).press("ArrowDown");
  expect(await values()).toEqual(["集計","報告","検算"]);
  await handles.last().press("ArrowUp");
  expect(await values()).toEqual(["集計","検算","報告"]);
  expect(await form.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
  await form.locator("[type=submit]").click();
  const plan = page.locator(".plan");
  await plan.click();
  await expect(plan.locator(".plan-start")).toContainText("前回の完了を待つ");
  await expect(plan.locator(".plan-flow strong")).toHaveText(["集計","検算","報告"]);
  await expect(plan.locator(".step-agent")).toHaveText("担当 · Reviewer");
  const pencil = plan.getByRole("button", { name: "予定を編集" });
  await expect(pencil).toHaveAttribute("title", "予定を編集");
  await expect(pencil).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
  for (const width of [320, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const agent = await plan.locator(".plan-agent").boundingBox();
    const edit = await pencil.boundingBox();
    expect(edit!.x - agent!.x - agent!.width).toBeGreaterThanOrEqual(8);
    expect(edit!.height).toBeGreaterThanOrEqual(44);
    await capture(page, "expanded-schedule-" + width);
  }
  for (const state of ["no","yes"]) {
    await pencil.click();
    await expect(steps).toHaveCount(3);
    await expect(form.locator("[name=stepAgent]").nth(1)).toHaveValue(reviewer.id);
    await expect(form.locator("[name=stepAgent]").first()).toHaveValue("");
    for (const [i,label] of ["集計","検算","報告"].entries())
      await expect(steps.nth(i)).toHaveValue(label);
    await chooseOption(form.locator("[name=enabled]"), state);
    if (state === "no") await expect(form.locator(".plan-next")).toBeHidden();
    else await expect(form.locator(".plan-next")).toContainText(/次回.*月.*日/);
    await form.locator("[type=submit]").click();
    await expect(plan.locator(".plan-summary")).toContainText(state==="no"?"停止中":"次回");
  }
});

test("PCのドラッグは中断で元に戻り、ドロップで確定する", async ({page})=>{
  await page.setViewportSize({width:1280,height:800});
  await setup(page,"plan-drag");
  await page.goto("/app#schedules");
  await page.locator("#new-plan").click();
  const form = page.locator(".plan-form");
  const add = form.locator("[data-add-step]");
  const steps = form.locator("[name=step]");
  const handles = form.locator(".step-handle");
  for (const text of ["準備","集計","確認"]) {
    await add.click();
    await steps.last().fill(text);
    if (text==="準備") await expect(handles.first()).toBeDisabled();
  }
  await form.locator("[type=submit]").scrollIntoViewIfNeeded();
  await handles.first().hover();
  await page.mouse.down();
  const dest=(await handles.last().boundingBox())!;
  await page.mouse.move(dest.x+10,dest.y+20,{steps:6});
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(steps.first()).toHaveValue("準備");
  await expect(form.locator(".step-dragging")).toHaveCount(0);
  await handles.first().dragTo(handles.last());
  await expect(steps.last()).toHaveValue("準備");
  await expect(steps.first()).toHaveValue("集計");
  await capture(page,"schedule-pc");

  // Drag across a list taller than the dialog without scrolling the page.
  for (let i=4;i<=20;i++) {
    await add.click();
    await steps.last().fill("工程"+i);
  }
  await expect(add).toBeDisabled();
  await handles.last().hover();
  const dialog = page.locator("dialog[open]");
  const bounds = (await dialog.boundingBox())!;
  const last = (await handles.last().boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(last.x+15,bounds.y+20);
  await expect.poll(async () => {
    const first = (await steps.first().boundingBox())!;
    return first.y;
  }).toBeGreaterThan(bounds.y-15);
  await page.mouse.up();
  await expect(steps.first()).toHaveValue("工程20");
  await expect(steps.last()).toHaveValue("工程19");
});


test("定期タスクはPCでもすべて全幅で揃う", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { agent, origin } = await setup(page, "plan-width");
  for (const title of ["朝の点検", "午後の振り返りと次に進めることの整理"]) {
    const response = await page.request.post("/api/tasks/schedules", {
      headers: { origin },
      data: {
        title, agentId: agent.id, time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 7, minute: 0 },
        brief: { goal: "状況を確認", work: "記録を読む", done: "結果を報告" },
      },
    });
    expect(response.ok()).toBe(true);
  }
  await page.goto("/app?schedule-equal-width#schedules");
  const plans = page.locator("#plans");
  const cards = plans.locator(".plan");
  const aligned = () => plans.evaluate((list) => {
    const { left, right } = list.getBoundingClientRect();
    return [...list.querySelectorAll(".plan")].every((card) => {
      const box = card.getBoundingClientRect();
      return Math.abs(box.left - left) < 1 && Math.abs(box.right - right) < 1;
    });
  });
  await expect(cards).toHaveCount(2);
  await expect.poll(aligned).toBe(true);
  await capture(page, "schedule-equal-width-pc");
  await cards.first().click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toHaveRole("article");
  await expect.poll(aligned).toBe(true);
  await page.getByRole("button", { name: "定期タスク一覧に戻る" }).click();
  await expect(cards).toHaveCount(2);
  await expect.poll(aligned).toBe(true);
  await page.locator("#active").getByRole("button", { name: /停止中/ }).click();
  await expect(plans.getByText("該当する予定はありません。")).toBeVisible();
  await page.locator("#active").getByRole("button", { name: /有効/ }).click();
  await expect(cards).toHaveCount(2);
  await expect.poll(aligned).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(aligned).toBe(true);
  await capture(page, "schedule-equal-width-mobile");
});

test("繰り返しで毎月・月末を選び、保存後に再編集できる", async ({ page }) => {
  await setup(page, "plan-monthly");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app?monthly-schedule#schedules");
  await page.getByRole("button", { name: "定期予定を追加" }).click();
  const form = page.locator(".plan-form");
  for (const [key, value] of Object.entries({ title: "月次点検", goal: "運用状態を確認", work: "記録を読む", done: "結果を共有" }))
    await form.locator("[name=" + key + "]").fill(value);
  await expect(form.getByLabel("日にち")).toBeHidden();
  await chooseOption(form.getByLabel("繰り返し"), "monthly");
  await chooseOption(form.getByLabel("日にち"), "last");
  await form.getByLabel("時刻").fill("07:00");
  await expect(form.getByText(/指定日がない月はスキップ/)).toBeHidden();
  await expect(form.locator(".plan-next")).toContainText("07:00");
  await capture(page, "monthly-schedule-editor");
  await form.locator("[type=submit]").click();
  const card = page.locator("#plans .plan").filter({ hasText: "月次点検" });
  await expect(card).toContainText("毎月末 07:00");
  await card.click();
  await card.getByRole("button", { name: "予定を編集" }).click();
  await expect(form.getByLabel("繰り返し")).toHaveAttribute("data-value", "monthly");
  await expect(form.getByLabel("日にち")).toHaveAttribute("data-value", "last");
  await chooseOption(form.getByLabel("日にち"), "31");
  await expect(form.getByText(/指定日がない月はスキップ/)).toBeVisible();
  await form.locator("[type=submit]").click();
  await expect(card).toContainText("毎月31日 07:00");
});

test("繰り返しで平日と複数曜日を選び、プリセット・0件検証・再編集・破棄確認ができる", async ({ page }) => {
  await setup(page, "plan-weekdays");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app?weekdays-schedule#schedules");
  await page.getByRole("button", { name: "定期予定を追加" }).click();
  const form = page.locator(".plan-form");
  for (const [key, value] of Object.entries({ title: "朝の進捗確認", goal: "稼働日の進捗を把握", work: "前日分の更新を確認", done: "要約を共有" }))
    await form.locator("[name=" + key + "]").fill(value);

  await expect(form.locator(".plan-weekdays")).toBeHidden();
  await chooseOption(form.getByLabel("繰り返し"), "weekdays");
  await expect(form.locator(".plan-weekdays")).toBeVisible();
  await expect(form.getByLabel("曜日", { exact: true })).toBeHidden();
  await expect(form.getByLabel("日にち")).toBeHidden();

  const preset = form.getByRole("button", { name: "平日（月〜金）" });
  await expect(preset).toHaveAttribute("aria-pressed", "true");
  for (const day of ["月曜", "火曜", "水曜", "木曜", "金曜"])
    await expect(form.getByRole("checkbox", { name: day })).toBeChecked();
  for (const day of ["土曜", "日曜"])
    await expect(form.getByRole("checkbox", { name: day })).not.toBeChecked();

  // All chips and preset button meet 44px touch target minimum with no horizontal overflow.
  for (const box of await form.locator(".plan-weekday-chip").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { width: r.width, height: r.height };
    }),
  )) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(await form.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await form.getByLabel("時刻").fill("09:00");
  await expect(form.locator(".plan-next")).toContainText("09:00");
  await capture(page, "weekdays-editor-workdays-390");
  await form.locator("[type=submit]").click();

  const card = page.locator("#plans .plan").filter({ hasText: "朝の進捗確認" });
  await expect(card).toContainText("平日 09:00 · 日本時間");
  await capture(page, "weekdays-list-workdays-390");

  // Re-open edit -> switch from Mon-Fri to Mon/Wed/Fri via checkbox clicks and keyboard Space.
  await card.click();
  await card.getByRole("button", { name: "予定を編集" }).click();
  await expect(form.getByLabel("繰り返し")).toHaveAttribute("data-value", "weekdays");
  await expect(preset).toHaveAttribute("aria-pressed", "true");
  await form.getByRole("checkbox", { name: "火曜" }).click();
  await form.getByRole("checkbox", { name: "木曜" }).focus();
  await page.keyboard.press("Space");
  await expect(preset).toHaveAttribute("aria-pressed", "false");
  await expect(form.locator(".plan-next")).toContainText("09:00");
  await capture(page, "weekdays-editor-mwf-390");
  await form.locator("[type=submit]").click();
  await expect(card).toContainText("毎週 月・水・金 09:00 · 日本時間");

  // Uncheck all days -> validation blocks save; preset restores Mon-Fri and clears error.
  await card.getByRole("button", { name: "予定を編集" }).click();
  for (const day of ["月曜", "水曜", "金曜"])
    await form.getByRole("checkbox", { name: day }).click();
  await expect(form.locator(".plan-next")).toContainText("曜日を1つ以上選んでください");
  await form.locator("[type=submit]").click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("曜日を1つ以上選んでください。");
  await expect(page.locator(".work-dialog[open]")).toBeVisible();

  await preset.click();
  await expect(preset).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".taka-toast[role=alert]")).toBeHidden();
  await expect(form.locator(".plan-next")).toContainText("09:00");

  // Closing with unsaved weekday changes prompts discard confirmation.
  await page.locator(".work-dialog header button").click();
  const discard = page.locator(".draft-discard[open]");
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "破棄して閉じる" }).click();
  await expect(page.locator(".work-dialog[open]")).toHaveCount(0);
  await expect(card).toContainText("毎週 月・水・金 09:00 · 日本時間");

  // Dark mode + 320px + PC 1280px readability and layout verification.
  await setDarkMode(page);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.reload();
  await card.getByRole("button", { name: "予定を編集" }).click();
  await expect(form.locator(".plan-next")).toContainText("09:00");
  await readable(form.locator(".plan-weekday-chip").first());
  await readable(preset);
  expect(await form.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page, "weekdays-editor-night-320");
  await page.locator(".work-dialog header button").click();

  await page.setViewportSize({ width: 1280, height: 844 });
  await expect(card).toContainText("毎週 月・水・金 09:00 · 日本時間");
  await card.getByRole("button", { name: "予定を編集" }).click();
  await expect(form.locator(".plan-next")).toContainText("09:00");
  expect(await form.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page, "weekdays-editor-pc-1280");
});

test.describe("定期予定の詳細", () => {
  test.use({ hasTouch: true });
  test("カード全体から予定に移動し、戻ると絞り込みとフォーカスを保つ", async ({ page }) => {
    const { agent, origin } = await setup(page, "plan-detail");
    for (const title of ["朝の点検", "夕方の集計"]) {
      const response = await page.request.post("/api/tasks/schedules", {
        headers: { origin },
        data: {
          title, agentId: agent.id, time_zone: "Asia/Tokyo",
          rule: { frequency: "daily", hour: title === "朝の点検" ? 8 : 17, minute: 0 },
          brief: { goal: title + "を行う", work: "当日の記録を確認", done: "確認結果を共有" },
        },
      });
      expect(response.ok()).toBe(true);
    }
    await page.goto("/app");
    await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "定期タスク" }).click();
    const filter = page.locator("#active").getByRole("button", { name: /有効/ });
    await filter.click();
    const card = page.getByRole("link", { name: /夕方の集計/ });
    const id = (await card.getAttribute("id"))!.slice("plan-".length);
    const heading = page.getByRole("heading", { name: "定期タスクの詳細" });
    const back = page.getByRole("button", { name: "定期タスク一覧に戻る" });
    for (const width of [390, 320, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(card).toHaveAttribute("href", "#schedules/plan/" + id);
      await capture(page, "plan-list-" + width);
      if (width === 390) await card.tap({ position: { x: 12, y: 15 } });
      else if (width === 320) await card.press("Enter");
      else await card.locator(".hint").click();
      await expect(page).toHaveURL(new RegExp("#schedules/plan/" + id + "$"));
      await expect(heading).toBeFocused();
      await expect(page.locator("#plans .plan")).toHaveCount(1);
      await expect(page.locator(".schedule-brief")).toContainText("夕方の集計を行う");
      await expect(page.locator("#overview")).toBeHidden();
      await expect(page.locator("#active")).toBeHidden();
      await expect(page.getByRole("button", { name: "予定を編集" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await capture(page, "plan-detail-" + width);
      if (width === 320) await page.goBack();
      else await back.click();
      await expect(card).toBeFocused();
      await expect(filter).toHaveAttribute("aria-pressed", "true");
    }
    await card.click();
    await page.reload();
    await expect(page.locator(".schedule-brief")).toContainText("夕方の集計を行う");
    await page.goto("/app?missing#schedules/plan/unknown");
    await expect(page.getByText("この定期タスクは見つかりません。")).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(/#schedules$/);
    await expect(card).toBeVisible();
  });
});

test("予定詳細は親の開始条件と工程を分け、本文をキーボードで開閉できる", async ({ page }) => {
  const { agent, api, origin } = await setup(page, "plan-flow-read");
  const before = await api("", { title: "資料の準備" }, 201);
  const steps = ["前日の記録を集める", "集計して差分を確認する", "レポートを共有する"];
  const long = "記録を確認" + "a".repeat(155);
  // 登録時に当日分が生成されるため、日付をまたいでも履歴が空になるよう日本時間の明後日を使う。
  const jstDay = new Date(Date.now() + 9 * 3_600_000).getUTCDay();
  const isoWeekday = (jstDay + 2) % 7 || 7;
  for (const [title, names, deps] of [
    ["朝のレポート", steps, []],
    ["個別の点検", [long], [before.id]],
    ["手順なし", [], []],
  ] as const) {
    const response = await page.request.post("/api/tasks/schedules", {
      headers: { origin },
      data: {
        title, agentId: agent.id, time_zone: "Asia/Tokyo",
        rule: { frequency: "weekly", iso_weekday: isoWeekday, hour: 7, minute: 0 },
        brief: { goal: "前日の状況を把握する", work: "対象の記録を確認する", done: "結果を共有する" },
        workflow: { overlap: "parallel", depends_on: deps, steps: names },
      },
    });
    expect(response.ok()).toBe(true);
  }
  await page.goto("/app");
  await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "定期タスク" }).click();
  const card = page.locator("#plans article");
  const flow = card.getByRole("region", { name: "実行フロー" });
  const summary = card.locator(".plan-brief > summary");
  const back = page.getByRole("button", { name: "定期タスク一覧に戻る" });
  await page.getByRole("link", { name: /朝のレポート/ }).press("Enter");
  await expect(flow.locator("strong")).toHaveText(steps);
  await expect(flow.locator("li span")).toHaveText(["01", "02", "03"]);
  await expect(flow).toContainText("順番に実行");
  await expect(flow).not.toContainText(/完了|並行|先行/);
  await expect(card.locator(".schedule-brief")).toBeHidden();
  await expect(card.getByRole("heading", { name: "実行履歴" })).toBeVisible();
  await expect(card.locator(".runs")).toContainText("表示できる実行回はありません");
  for (const width of [390, 1280, 320]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 320) {
      await setDarkMode(page);
      await page.reload();
    }
    await readable(flow.locator("li span").first());
    await readable(flow.getByText("順番に実行"));
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, "recurring-flow-" + width);
  }
  await summary.press("Enter");
  await expect(card.locator(".schedule-brief dt")).toHaveText(["目的", "作業", "完了条件"]);
  await expect(card.locator(".schedule-brief")).toBeVisible();
  await capture(page, "recurring-flow-expanded-320");
  await summary.press("Space");
  await expect(card.locator(".schedule-brief")).toBeHidden();
  await back.click();
  await page.getByRole("link", { name: /個別の点検/ }).click();
  await expect(card.locator(".plan-start")).toContainText("先行タスク1件の完了を待つ");
  await expect(flow.locator("strong")).toHaveText([long]);
  await expect(flow).not.toContainText(/順番に実行|先行/);
  expect(await flow.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await back.click();
  await page.getByRole("link", { name: /手順なし/ }).click();
  await expect(summary).toBeVisible();
  await expect(flow).toHaveCount(0);
  await expect(card.locator(".schedule-brief")).toBeVisible();
  await card.locator(".plan-agent").click();
  await expect(page).toHaveURL(new RegExp("#mcp/" + agent.id + "$"));
});

test("同じ予定の実行履歴更新で本文の開閉とフォーカスを維持する", async ({ page }) => {
  const { api, agent } = await setup(page, "plan-brief-focus");
  const run = await api("", { title: "定期点検" }, 201);
  let hasRun = false;
  await page.route("**/api/tasks/board", async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.schedules = [{
      id: "inspection", title: "定期点検", createdBy: agent.id, enabled: true, timeZone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 7, minute: 0 },
      structuredBrief: { goal: "確認", work: "点検", done: "報告" },
      workflow: { overlap: "parallel", depends_on: [], steps: ["準備", "確認", "共有"] },
    }];
    if (hasRun) {
      const task = data.tasks.find((t: { id: string }) => t.id === run.id);
      Object.assign(task, { scheduleId: "inspection", scheduledAt: data.today + "T07:00:00+09:00" });
    }
    await route.fulfill({ response, json: data });
  });
  await page.setViewportSize({ width: 390, height: 400 });
  await page.goto("/app");
  await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "定期タスク" }).click();
  await page.locator("#plan-inspection").press("Enter");
  const summary = page.locator("#plans .plan-brief > summary");
  const body = page.locator("#plans .schedule-brief");
  const refresh = async () => {
    hasRun = !hasRun;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator("#plans .runs a")).toHaveCount(hasRun ? 1 : 0);
  };
  await summary.press("Enter");
  await expect(body).toBeVisible();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(summary).not.toBeInViewport();
  await expect(summary).toBeFocused();
  await refresh();
  await expect(body).toBeVisible();
  expect(await summary.evaluate(el => document.activeElement === el)).toBe(true);
  await expect(summary).toHaveCSS("outline-style", "solid");
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.keyboard.press("Space");
  await expect(body).toBeHidden();
  await refresh();
  await expect(summary).toBeFocused();
  await expect(body).toBeHidden();
  const back = page.getByRole("button", { name: "定期タスク一覧に戻る" });
  await back.focus();
  await refresh();
  await expect(back).toBeFocused();
});

test("子タスクの相対日数と開始時刻を編集・検証・再編集し、予定詳細・タイムライン・開始時刻待ちを確認する", async ({ page }) => {
  const { agent, api } = await setup(page, "plan-step-starts");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app#schedules");
  await page.getByRole("button", { name: "定期予定を追加" }).click();
  const form = page.locator(".plan-form");
  for (const [key, value] of Object.entries({
    title: "夜間バッチ連携",
    goal: "翌朝まで段階的に処理する",
    work: "準備・当日集計・翌朝共有を行う",
    done: "最終報告を完了する",
  })) {
    await form.locator("[name=" + key + "]").fill(value);
  }
  await chooseOption(form.locator("[name=agentId]"), agent.id);
  await form.locator("[name=clock]").fill("19:00");
  const add = form.getByRole("button", { name: "＋ 子タスクを追加" });
  const steps = form.locator("[name=step]");
  for (const name of ["下準備", "当日集計", "翌日共有"]) {
    await add.click();
    await steps.last().fill(name);
  }
  // Default: stepClock is hidden & disabled when stepDay is unset.
  await expect(form.getByLabel("子タスク 1の開始時刻")).toBeHidden();
  await expect(form.getByLabel("子タスク 1の開始時刻")).toBeDisabled();

  // Pick "当日" for step 2 and try earlier than parent (18:00 < 19:00) -> rejected inline.
  await chooseOption(form.getByRole("combobox", { name: "子タスク 2の開始日" }), "0");
  const clock2 = form.getByLabel("子タスク 2の開始時刻");
  await expect(clock2).toBeVisible();
  await expect(clock2).toBeEnabled();
  await clock2.fill("18:00");
  await form.locator("[type=submit]").click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("子タスク 2 の開始時刻は親の予定時刻以降を指定してください。");

  // Fix step 2 to 21:00 and set step 3 to 翌日 (+1日) 09:00.
  await clock2.fill("21:00");
  await chooseOption(form.getByRole("combobox", { name: "子タスク 3の開始日" }), "1");
  const clock3 = form.getByLabel("子タスク 3の開始時刻");
  await expect(clock3).toBeVisible();
  await clock3.fill("09:00");

  // Reorder step 3 above step 2 with keyboard -> triggers step-order error, then move back.
  await form.getByRole("button", { name: "子タスク 3を並べ替え" }).press("ArrowUp");
  await expect(steps.nth(1)).toHaveValue("翌日共有");
  await expect(steps.nth(2)).toHaveValue("当日集計");
  await form.locator("[type=submit]").click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("子タスク 3 の開始時刻は子タスク 2 以降を指定してください。");
  await form.getByRole("button", { name: "子タスク 2を並べ替え" }).press("ArrowDown");
  await expect(steps.nth(1)).toHaveValue("当日集計");
  await expect(steps.nth(2)).toHaveValue("翌日共有");
  await expect(page.locator(".taka-toast[role=alert]")).toBeHidden();

  // Responsive layout & overflow check at 320, 390, 1280px.
  for (const width of [320, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await form.locator("[type=submit]").scrollIntoViewIfNeeded();
    expect(await form.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const dayBox = (await form.getByRole("combobox", { name: "子タスク 2の開始日" }).boundingBox())!;
    expect(dayBox.height).toBeGreaterThanOrEqual(44);
    await capture(page, "step-starts-editor-" + width);
  }
  await form.locator("[type=submit]").click();

  // Plan detail displays relative step start timings cleanly.
  const card = page.locator("#plans .plan").filter({ hasText: "夜間バッチ連携" });
  await card.click();
  await expect(card.locator(".plan-flow strong")).toHaveText(["下準備", "当日集計", "翌日共有"]);
  await expect(card.locator(".plan-flow .step-start-meta")).toHaveText([
    "開始 · 当日 21:00〜",
    "開始 · 翌日 09:00〜",
  ]);
  for (const width of [390, 1280, 320]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 320) {
      await setDarkMode(page);
      await page.reload();
    }
    await readable(card.locator(".plan-flow .step-start-meta").first());
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, "step-starts-detail-" + width);
  }

  // Re-edit: verify values restored, clear step 2 start to immediate, clear step 3 time to 00:00 (omitted).
  await card.getByRole("button", { name: "予定を編集" }).click();
  await expect(form.locator("[name=stepDay]").nth(0)).toHaveValue("");
  await expect(form.locator("[name=stepDay]").nth(1)).toHaveValue("0");
  await expect(form.locator("[name=stepClock]").nth(1)).toHaveValue("21:00");
  await expect(form.locator("[name=stepDay]").nth(2)).toHaveValue("1");
  await expect(form.locator("[name=stepClock]").nth(2)).toHaveValue("09:00");
  await chooseOption(form.getByRole("combobox", { name: "子タスク 2の開始日" }), "");
  await expect(form.getByLabel("子タスク 2の開始時刻")).toBeHidden();
  await form.getByLabel("子タスク 3の開始時刻").fill("");
  await form.locator("[type=submit]").click();
  await expect(card.locator(".plan-flow .step-start-meta")).toHaveText(["開始 · 翌日 00:00〜"]);

  // Verify timeline, task list, and task detail views for a waiting workflow step (stepStartAt in future).
  const parentTask = await api("", { title: "夜間配信ワークフロー" }, 201);
  const childWaiting = await api("", { title: "翌朝レポート共有", parentId: parentTask.id }, 201);
  const futureStartIso = new Date(Date.now() + 18 * 3_600_000).toISOString();
  await page.addInitScript(() => {
    const entries: Array<{ startTime: number; value: number; hadRecentInput: boolean }> = [];
    Object.defineProperty(window, "__stepStartCls", { value: entries, configurable: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as unknown as { startTime: number; value: number; hadRecentInput: boolean };
        entries.push({ startTime: shift.startTime, value: shift.value, hadRecentInput: shift.hadRecentInput });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  let releaseBoard!: () => void;
  let holdBoard: Promise<void> | null = new Promise<void>((resolve) => {
    releaseBoard = resolve;
  });
  await page.route("**/api/tasks/board", async (route) => {
    if (holdBoard) {
      const wait = holdBoard;
      holdBoard = null;
      await wait;
    }
    const response = await fetchUnconditional(route);
    const data = await response.json();
    const p = data.tasks.find((t: { id: string }) => t.id === parentTask.id);
    const c = data.tasks.find((t: { id: string }) => t.id === childWaiting.id);
    if (p) {
      const runWorkflow = {
        overlap: "parallel",
        depends_on: [],
        steps: ["翌朝レポート共有", "翌々日振り返り"],
        step_starts: [{ day_offset: 1, hour: 9, minute: 0 }, { day_offset: 2, hour: 10, minute: 0 }],
      };
      Object.assign(p, {
        scheduleId: "sched-step-wait",
        scheduledAt: data.today + "T19:00:00+09:00",
        status: "in_progress",
        runWorkflow,
      });
      data.schedules.push({
        id: "sched-step-wait",
        title: "夜間配信ワークフロー",
        enabled: true,
        timeZone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 19, minute: 0 },
        workflow: runWorkflow,
      });
    }
    if (c) {
      Object.assign(c, { flowStep: 0, stepStartAt: futureStartIso, assignedAgentId: agent.id });
    }
    await route.fulfill({ response, json: data });
  });
  await page.route(`**/api/tasks/${childWaiting.id}`, async (route) => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    Object.assign(data, { flowStep: 0, stepStartAt: futureStartIso, assignedAgentId: agent.id });
    await route.fulfill({ response, json: data });
  });

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/app?step-wait#schedules");
  await expect(page.locator("#plans .taka-sk-schedules")).toBeVisible();
  const shellBefore = await Promise.all([
    page.getByRole("heading", { name: "定期タスク" }).boundingBox(),
    page.locator("#active").boundingBox(),
  ]);
  await page.waitForTimeout(300);
  const clsStart = await page.evaluate(() => performance.now());
  releaseBoard();
  const timeline = page.locator("#day-timeline");
  await expect(timeline).toBeVisible();
  const shellAfter = await Promise.all([
    page.getByRole("heading", { name: "定期タスク" }).boundingBox(),
    page.locator("#active").boundingBox(),
  ]);
  expect(shellAfter).toEqual(shellBefore);
  const scheduleCls = await page.evaluate(async (since) => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const list = (window as unknown as { __stepStartCls?: Array<{ startTime: number; value: number; hadRecentInput: boolean }> }).__stepStartCls ?? [];
    return list.filter((item) => item.startTime >= since && !item.hadRecentInput).reduce((sum, item) => sum + item.value, 0);
  }, clsStart);
  expect(scheduleCls).toBeLessThan(0.001);
  await page.setViewportSize({ width: 390, height: 844 });
  await timeline.locator("summary").click();
  const runStop = timeline.locator(".track-stop").filter({ hasText: "夜間配信ワークフロー" });
  await expect(runStop.locator(".run-stops .stop-start")).toContainText("〜");
  await expect(runStop.locator(".run-stops")).toContainText("翌々日振り返り · 2日後 10:00〜 · 未生成");
  await capture(page, "step-starts-timeline-390");

  // Open waiting step from timeline -> detail shows 開始時刻待ち, 実行予定, and waiting message.
  await runStop.locator(".run-stops a").first().click();
  await expect(page.locator("#w02")).toBeVisible();
  await expect(page.locator("#w02 .wait-label")).toHaveText("開始時刻待ち");
  await expect(page.locator("#w02 .wait-hint")).toHaveText("予定時刻になると着手できます");
  await expect(page.locator("#w02 dl")).toContainText("実行予定");
  await expect(page.locator("#w02 .w-empty")).toHaveText("開始時刻になると担当 AI が引き受けられます。");
  await capture(page, "step-starts-task-detail-390");

  // Also verify task list displays 開始時刻待ち on the waiting subtask card with zero CLS.
  holdBoard = new Promise<void>((resolve) => {
    releaseBoard = resolve;
  });
  await page.goto("/app?step-wait-list#tasks");
  await expect(page.locator("#list .taka-sk-list")).toBeVisible();
  await page.waitForTimeout(300);
  const listClsStart = await page.evaluate(() => performance.now());
  releaseBoard();
  const waitingCard = page.locator("#list .task-list-card").filter({ hasText: "翌朝レポート共有" });
  await page.getByRole("button", { name: /^開始時刻待ち/ }).click();
  await expect(waitingCard).toContainText("開始時刻待ち");
  const tasksCls = await page.evaluate(async (since) => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const list = (window as unknown as { __stepStartCls?: Array<{ startTime: number; value: number; hadRecentInput: boolean }> }).__stepStartCls ?? [];
    return list.filter((item) => item.startTime >= since && !item.hadRecentInput).reduce((sum, item) => sum + item.value, 0);
  }, listClsStart);
  expect(tasksCls).toBeLessThan(0.001);
  await capture(page, "step-starts-task-list-390");
});

test("毎時予定の子タスク開始時刻検証・AI⇄自分切替時の値保持と破棄確認・未割当の開始時刻待ち表示を検証する", async ({ page }) => {
  const { api, agent } = await setup(page, "step-starts-edge");
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/app#schedules");
  await page.getByRole("button", { name: "定期予定を追加" }).click();
  const form = page.locator(".plan-form");
  await form.locator("[name=title]").fill("毎時締めフロー");
  await form.locator("[name=goal]").fill("毎時収集し翌朝共有");
  await form.locator("[name=work]").fill("収集と翌朝まとめ");
  await form.locator("[name=done]").fill("共有完了");
  await chooseOption(form.locator("[name=agentId]"), agent.id);
  await chooseOption(form.locator("[name=frequency]"), "hourly");
  await form.locator("[name=minute]").fill("30");

  await form.getByRole("button", { name: "＋ 子タスクを追加" }).click();
  await form.locator("[name=step]").first().fill("当日締め");
  await chooseOption(form.getByRole("combobox", { name: "子タスク 1の開始日" }), "0");
  await form.getByLabel("子タスク 1の開始時刻").fill("23:00");
  await form.locator("[type=submit]").click();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("毎時予定の当日最終回以降");

  // Fix to next day 09:00 -> alert clears and toggles cleanly across AI -> 自分 -> AI.
  await chooseOption(form.getByRole("combobox", { name: "子タスク 1の開始日" }), "1");
  await expect(page.locator(".taka-toast[role=alert]")).toBeHidden();
  await form.getByLabel("子タスク 1の開始時刻").fill("09:00");
  await chooseOption(form.locator("[name=agentId]"), "__owner__");
  await expect(form.locator(".plan-steps")).toBeHidden();
  await chooseOption(form.locator("[name=agentId]"), agent.id);
  await expect(form.locator(".plan-steps")).toBeVisible();
  await expect(form.locator("[name=stepDay]").first()).toHaveValue("1");
  await expect(form.getByLabel("子タスク 1の開始時刻")).toHaveValue("09:00");
  await form.locator("[type=submit]").click();

  const card = page.locator("#plans .plan").filter({ hasText: "毎時締めフロー" });
  await card.click();
  await expect(card.locator(".plan-flow .step-start-meta")).toHaveText(["開始 · 翌日 09:00〜"]);

  // Re-open, edit only stepClock, attempt to close -> draft discard prompt appears.
  await card.getByRole("button", { name: "予定を編集" }).click();
  await form.getByLabel("子タスク 1の開始時刻").fill("10:30");
  await page.locator(".work-dialog header button").click();
  await expect(page.locator(".draft-discard")).toBeVisible();
  await page.locator(".draft-discard").getByRole("button", { name: /破棄/ }).click();
  await expect(page.locator(".work-dialog")).toBeHidden();

  // Unassigned waiting step detail shows distinct copy prompting assignment.
  const parentTask = await api("", { title: "未割当遅延親" }, 201);
  const unassignedChild = await api("", { title: "未割当の翌朝工程", parentId: parentTask.id }, 201);
  const futureStartIso = new Date(Date.now() + 12 * 3_600_000).toISOString();
  await page.route("**/api/tasks/board", async (route) => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    const c = data.tasks.find((t: { id: string }) => t.id === unassignedChild.id);
    if (c) Object.assign(c, { flowStep: 0, stepStartAt: futureStartIso, assignedAgentId: null });
    await route.fulfill({ response, json: data });
  });
  await page.route(`**/api/tasks/${unassignedChild.id}`, async (route) => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    Object.assign(data, { flowStep: 0, stepStartAt: futureStartIso, assignedAgentId: null });
    await route.fulfill({ response, json: data });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/app?unassigned-wait#tasks/${unassignedChild.id}`);
  await expect(page.locator("#w02")).toBeVisible();
  await expect(page.locator("#w02 .wait-label")).toHaveText("開始時刻待ち");
  await expect(page.locator("#w02 .w-empty")).toHaveText("開始時刻になると着手できます。担当 AI を指定しておけます。");
  await capture(page, "step-starts-unassigned-detail-390");
});
