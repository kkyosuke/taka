import { expect, test } from "@playwright/test";
import { loginByAPI } from "./task-client";
import { readable, seedDisplay } from "./contrast";
import { capture } from "./workflow";

for (const width of [390, 320, 1280]) {
  test("料金比較の増加項目と選択キャンセル " + width, async ({page}) => {
    await page.setViewportSize({width, height:width === 1280 ? 960 : 844});
    await loginByAPI(page.request, "compare-" + width + "@example.test");
    await seedDisplay(page, width === 320 ? {theme:"dark", textSize:"largest"} : {theme:"light"});
    const writes: string[] = [];
    await page.route(/\/api\/account\/(plan|billing)/, route => {
      if (route.request().method() === "GET") return route.continue();
      writes.push(route.request().method());
      return route.abort();
    });
    await page.goto("/app#todo");
    await page.locator("#profile").click();
    await page.locator('#settings-menu a[href="#plan"]').click();
    const entry = page.getByRole("button", {name:"プランを選択"});
    await entry.click();
    const dialog = page.getByRole("dialog",{name:"プランを選択"});
    await expect(dialog.getByRole("radio")).toHaveCount(4);
    for (const [index, name] of ["無料","Pro","Premium","Apex"].entries()) {
      const option = dialog.locator(".plan-option").nth(index);
      await expect(option.getByRole("radio")).toHaveAccessibleName(new RegExp("^"+name));
      await expect(option.locator(".plan-specs li")).toHaveCount(10);
      await expect(option.locator(".plan-gain")).toHaveCount([0,7,9,7][index]);
      await option.evaluate(el => el.scrollIntoView({block:"start",behavior:"instant"}));
      const layout = await option.evaluate(el => {
        const box = el.getBoundingClientRect();
        const rows = [...el.querySelectorAll("li")];
        return {width:box.width,height:box.height,overflow:[el,...rows,...el.querySelectorAll("li > *")].some(r=>r.scrollWidth>r.clientWidth+1),
          aligned:rows.every(r=>Math.abs(r.lastElementChild!.getBoundingClientRect().right-r.getBoundingClientRect().right)<1)};
      });
      console.log(width,name,layout);
      expect(layout.overflow).toBe(false);
      expect(layout.aligned).toBe(true);
      expect(layout.height).toBeGreaterThanOrEqual(44);
      if (index) {
        await readable(option.locator(".plan-gain").first());
        await capture(page,"compare-"+width+"-"+index);
      }
    }
    expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    const premium = dialog.locator(".plan-option").nth(2);
    await expect(premium).toContainText("1,000 回");
    await expect(premium).toContainText("45 分");
    await expect(premium).toContainText("5 GB");
    await expect(premium.locator(".plan-gain")).toContainText(["無制限","対応"]);
    await expect(dialog.locator(".plan-option").last().locator(".plan-gain")).toContainText(["120 分","無制限"]);
    await dialog.getByRole("radio",{name:/^Pro/}).check();
    await page.keyboard.press("ArrowDown");
    await expect(premium.getByRole("radio")).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(entry).toBeFocused();
    await entry.click();
    await expect(dialog.getByRole("radio",{name:/^無料/})).toBeChecked();
    await dialog.getByRole("button",{name:"キャンセル"}).click();
    await expect(entry).toBeFocused();
    expect(writes).toEqual([]);
    await page.goto("/account");
    const account = page.getByRole("region",{name:"ボードのプラン"});
    await account.getByRole("button",{name:"プランを選択"}).click();
    await expect(account.locator(".plan-gain")).toHaveCount(23);
    await page.keyboard.press("Escape");
    expect(writes).toEqual([]);
    await page.goto("/");
    const plans = page.locator("#plans");
    await expect(plans.locator("[data-plan-card]")).toHaveCount(4);
    await plans.locator('[data-plan-card="premium"]').evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await expect(plans.locator('[data-plan-card="premium"] .plan-summary')).toContainText("Pro");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    const grid = plans.locator(".plans-grid");
    await expect(grid.locator(".plan-gain")).toHaveCount(23);
    if (process.env.TAKA_SCREENSHOTS) {
      const cards = width === 1280 ? grid : grid.locator('[data-plan-card="premium"]');
      await cards.screenshot({path:process.env.TAKA_SCREENSHOTS+"/pricing-"+width+".png",animations:"disabled"});
    }
  });
}
