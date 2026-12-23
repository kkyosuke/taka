import { chooseOption } from "./board-choice";
import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";
import { openHayate } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";

test.use({ hasTouch:true, isMobile:true, reducedMotion:"reduce",
  extraHTTPHeaders: { "x-forwarded-for":"198.51.100.167" } });

test("追加で親と先行を選び、折りたたみとタブ移動後も件数・下書きを保つ", async ({page}) => {
  const { api } = await setup(page, "compact-task-links");
  const parent = await api("", { title: "週末のイベントを準備" }, 201);
  const first = await api("", { title: "会場の利用時間を確認" }, 201);
  await api("", { title: "チラシの印刷部数を決める" }, 201);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(dark => localStorage.setItem("taka.display.v1", JSON.stringify(
      dark ? {theme:"dark", textSize:"largest"} : {theme:"light"})), width === 320);
    await page.goto("/app?compose=" + width + "#todo");
    await expect(page.locator("#list .row")).toHaveCount(3);
    await page.locator("#mobile-new-request").click();
    const form = page.locator("#create-editor form");
    await expect(form.locator("select:visible")).toHaveCount(0);
    await expect(form.getByRole("combobox",{name:/プロジェクト/})).toHaveAttribute("aria-haspopup","listbox");
    const toggle = form.locator(".task-links summary");
    const count = toggle.locator(".link-count");
    await expect(count).toBeHidden();
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const priority = form.locator(".plan-inputs .ask-project-name");
    await expect(priority).toHaveText("通常");
    expect(await priority.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, "create-" + width);
    await toggle.tap();
    const parentList = form.getByRole("combobox", {name:"親タスク"});
    await chooseOption(parentList, parent.id);
    await expect(count).toHaveText("1件");
    const dependency = form.locator('input[value="' + first.id + '"]');
    await dependency.check();
    await expect(count).toHaveText("2件");
    expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await toggle.evaluate(el => el.scrollIntoView({block:"start"}));
    await capture(page, "links-" + width);
    await toggle.click();
    await expect(count).toBeVisible();
    await page.getByRole("link", {name:"タスク一覧",exact:true}).click();
    await page.locator("#mobile-new-request").click();
    await expect(count).toHaveText("2件");
    await toggle.press("Enter");
    await expect(dependency).toBeChecked();
    await chooseOption(parentList, "");
    await dependency.uncheck();
    await expect(count).toBeHidden();
  }
});

test("ハヤテの長い検索結果は4件から全件に開け、次の質問後もリンクを使える", async ({page}) => {
  const { api } = await setup(page, "chat-compact-list");
  for (const label of ["会場図","受付表","案内板","出店者一覧","時刻表","配置図"]) {
    await api("", {title:"架空資料 · " + label}, 201);
  }
  await stubHayate(page);
  await page.goto("/app?compact-search#todo");
  const chat = await openHayate(page);
  const input = chat.getByRole("textbox");
  await input.fill("架空資料を探して");
  await input.press("Control+Enter");
  const region = chat.getByRole("region", {name:"会話の履歴"});
  await expect(region.getByRole("link")).toHaveCount(4);
  await expect(region.locator(".hayate-text")).toContainText("「架空資料」に関連するタスクが6件");
  await expect(region.locator(".hayate-text")).toContainText("どのタスク");
  await capture(page, "hayate-search-message");
  const more = region.getByText("ほか2件");
  await more.click();
  await expect(region.getByRole("link")).toHaveCount(6);
  await more.click();
  await input.fill("ありがとう");
  await input.press("Control+Enter");
  await expect(chat.locator(".hayate-answer")).toContainText("どういたしまして");
  await capture(page, "search-390");
  await more.click();
  await region.getByRole("link").last().click();
  await expect(page.locator("#w02")).toBeVisible();
});

test("定期予定の先行タスクを共通メニューで複数選択し、開き直して変更できる", async ({page}) => {
  const { api } = await setup(page, "plan-multiple-picker");
  await api("", {title:"案内を確認"}, 201);
  await api("", {title:"会場を確認"}, 201);
  await page.goto("/app?multi-picker#schedules");
  await page.locator("#new-plan").click();
  const form = page.locator(".plan-form");
  await expect(form.locator(".plan-next")).toContainText(/次回.*09:00/);
  const picker = form.getByRole("combobox",{name:/完了を待つ/});
  await expect(form.locator("select:visible")).toHaveCount(0);
  await picker.click();
  const list = form.getByRole("listbox");
  await expect(list).toHaveAttribute("aria-multiselectable","true");
  await list.getByRole("option").first().click();
  await picker.press("End");
  await picker.press("Enter");
  await expect(picker).toHaveText("2件を選択");
  await picker.press("Escape");
  await expect(list).toBeHidden();
  await picker.click();
  await expect(list.locator("[aria-selected=true]")).toHaveCount(2);
  await list.getByRole("option").first().click();
  await expect(picker).toHaveText("1件を選択");
  await picker.press("Escape");
  await expect(form.locator(".plan-dependencies")).toContainText("#");
  await capture(page,"plan-dependencies");
  await page.keyboard.press("Escape");
  const guard=page.getByRole("dialog",{name:"変更を破棄しますか？"});
  await expect(guard).toBeVisible();
  await capture(page,"plan-discard");
  await guard.getByRole("button",{name:"編集に戻る"}).click();
  await expect(picker).toHaveText("1件を選択");
  await expect(form.locator("select[multiple] option:checked")).toHaveCount(1);
  await page.getByRole("button",{name:"閉じる",exact:true}).click();
  await guard.getByRole("button",{name:"破棄して閉じる"}).click();
  await expect(form).toHaveCount(0);
  await page.locator("#new-plan").click();
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
});
