import { test,expect } from "@playwright/test";
import { setup,capture } from "./workflow";
import { readable, setDarkMode } from "./contrast";
test("Webから直列の予定を作成して停止、再開する", async ({page})=>{
  await setup(page,"web-plan");
  await setDarkMode(page);
  await page.goto("/#schedules");
  await page.reload();
  await page.getByRole("button",{name:"定期予定を追加"}).click();
  const form = page.locator(".plan-form");
  for (const [key,value] of Object.entries({title:"朝の分析",goal:"週末の売上を確認",work:"日別に集計",done:"結果を共有"}))
    await form.locator("[name="+key+"]").fill(value);
  await form.locator("[name=overlap]").selectOption("serial");
  const add = form.getByRole("button",{name:"＋ 子タスクを追加"});
  const steps = form.locator("[name=step]");
  for (const text of ["集計","報告","検算","不要"]) {
    await add.click();
    await steps.last().fill(text);
  }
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
  await readable(form.locator(".step-dragging input"));
  await capture(page,"schedule-drag");
  await client.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await expect.poll(values).toEqual(["集計","検算","報告"]);
  await capture(page,"schedule");
  await handles.nth(1).press("ArrowDown");
  expect(await values()).toEqual(["集計","報告","検算"]);
  await handles.last().press("ArrowUp");
  expect(await values()).toEqual(["集計","検算","報告"]);
  expect(await form.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
  await form.locator("[type=submit]").click();
  const plan = page.locator(".plan");
  await plan.locator("summary").click();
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
    for (const [i,label] of ["集計","検算","報告"].entries())
      await expect(steps.nth(i)).toHaveValue(label);
    await form.locator("[name=enabled]").selectOption(state);
    await form.locator("[type=submit]").click();
    await expect(plan.locator("summary")).toContainText(state==="no"?"停止中":"次回");
  }
});

test("PCのドラッグは中断で元に戻り、ドロップで確定する", async ({page})=>{
  await page.setViewportSize({width:1280,height:800});
  await setup(page,"plan-drag");
  await page.goto("/#schedules");
  await page.reload();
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
  const { agent } = await setup(page, "plan-width");
  const origin = new URL(page.url()).origin;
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
  await page.goto("/?schedule-equal-width#schedules");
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
  await cards.first().locator("summary").click();
  await expect(cards.first()).toHaveAttribute("open", "");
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
  await page.goto("/?monthly-schedule#schedules");
  await page.getByRole("button", { name: "定期予定を追加" }).click();
  const form = page.locator(".plan-form");
  for (const [key, value] of Object.entries({ title: "月次点検", goal: "運用状態を確認", work: "記録を読む", done: "結果を共有" }))
    await form.locator("[name=" + key + "]").fill(value);
  await expect(form.getByLabel("日にち")).toBeHidden();
  await form.getByLabel("繰り返し").selectOption("monthly");
  await form.getByLabel("日にち").selectOption("last");
  await form.getByLabel("時刻").fill("07:00");
  await expect(form.getByText(/指定日がない月はスキップ/)).toBeVisible();
  await capture(page, "monthly-schedule-editor");
  await form.locator("[type=submit]").click();
  const card = page.locator("#plans .plan").filter({ hasText: "月次点検" });
  await expect(card).toContainText("毎月末 07:00");
  await card.locator("summary").click();
  await card.getByRole("button", { name: "予定を編集" }).click();
  await expect(form.getByLabel("繰り返し")).toHaveValue("monthly");
  await expect(form.getByLabel("日にち")).toHaveValue("last");
  await form.getByLabel("日にち").selectOption("31");
  await form.locator("[type=submit]").click();
  await expect(card).toContainText("毎月31日 07:00");
});
