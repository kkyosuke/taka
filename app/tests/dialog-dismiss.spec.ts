import { expect, test, type Locator } from "@playwright/test";
import { loginByAPI } from "./task-client";
import { seedDisplay } from "./contrast";
import { capture } from "./workflow";

async function checkCorner(dialog: Locator) {
  const close = dialog.getByRole("button", {name:"閉じる", exact:true});
  await expect(close).toHaveCount(1);
  for (const end of [false, true]) {
    const result = await close.evaluate((button,end) => {
      const parent = button.closest("dialog")!;
      parent.scrollTop = end ? parent.scrollHeight : 0;
      const box = button.getBoundingClientRect();
      const frame = parent.getBoundingClientRect();
      return {width:box.width,height:box.height,top:box.top-frame.top,right:frame.right-box.right,
        hit:button.contains(document.elementFromPoint(box.x+22,box.y+22)), scroll:parent.scrollTop};
    },end);
    console.log(result);
    expect(result.hit).toBe(true);
    expect(result.width).toBeGreaterThanOrEqual(44);
    expect(result.height).toBeGreaterThanOrEqual(44);
    for (const offset of [result.top,result.right]) {
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(36);
    }
  }
  return close;
}

for (const width of [320,390,1280]) {
  test("設定とプランの右上から閉じる " + width, async ({page}) => {
    await page.setViewportSize({width,height:width===320?520:844});
    await loginByAPI(page.request,"dialog-"+width+"@example.test");
    await seedDisplay(page,width===320?{theme:"dark",textSize:"largest"}:{theme:"light"});
    if(width===320) await page.emulateMedia({reducedMotion:"reduce"});
    await page.goto("/app#todo");
    await expect(width===1280?page.getByRole("group",{name:"返信状況"}):page.getByRole("button",{name:"ハヤテに声をかける"})).toBeVisible();
    const profile = page.locator("#profile");
    await profile.click();
    const menu = page.locator("#settings-menu");
    await menu.locator('a[href="#plan"]').click();
    const open = page.getByRole("button",{name:"プランを選択",exact:true});
    const writes: string[] = [];
    page.on("request", req => {
      if (/\/api\/(billing|account\/plan)/.test(req.url()) && req.method() !== "GET") writes.push(req.method());
    });
    await open.click();
    const plan = page.getByRole("dialog",{name:"プランを選択"});
    await expect(plan).toBeVisible();
    await capture(page,"plan-"+width);
    const exit = await checkCorner(plan);
    await capture(page,"dialog-"+width);
    await exit.focus();
    await page.keyboard.press("Enter");
    await expect(plan).toBeHidden();
    await expect(open).toBeFocused();
    expect(writes).toEqual([]);
    await profile.click();
    const dismiss = await checkCorner(menu);
    await capture(page,"menu-"+width);
    await dismiss.click();
    await expect(profile).toBeFocused();
    if (width < 800) {
      await page.goto("/app#tasks");
      const toggle = page.locator(".task-filter-bar__toggle");
      await toggle.click();
      const sheet = page.locator("#task-filter-sheet");
      const cancel = await checkCorner(sheet);
      await capture(page,"filter-"+width);
      await cancel.click();
      await expect(sheet).toBeHidden();
      await expect(toggle).toBeFocused();
    }
  });
}

test("未保存の定期予定は手前の×で編集に戻る", async ({page}) => {
  await page.setViewportSize({width:390,height:640});
  await loginByAPI(page.request,"dismiss-draft@example.test");
  await seedDisplay(page,{theme:"dark"});
  await page.goto("/app#schedules");
  await page.locator("#new-plan").click();
  const editor = page.locator("dialog.work-dialog");
  const title = editor.getByLabel("タイトル");
  await title.fill("架空の点検");
  const exit = await checkCorner(editor);
  await exit.click();
  const guard = page.locator(".draft-discard");
  const back = await checkCorner(guard);
  await capture(page,"discard-390");
  await back.click();
  await expect(guard).toHaveCount(0);
  await expect(editor).toBeVisible();
  await expect(title).toHaveValue("架空の点検");
  await expect(title).not.toBeFocused();
});
