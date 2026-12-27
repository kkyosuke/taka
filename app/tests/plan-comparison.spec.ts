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

    // 1) All 4 plan radio cards are laid out in a grid (2x2 on mobile, 4-across on desktop).
    const planIds = ["free", "pro", "premium", "apex"] as const;
    const planNames = ["無料", "Pro", "Premium", "Apex"] as const;
    const cardBoxes: Array<{top: number; left: number; width: number; height: number}> = [];
    for (const [index, name] of planNames.entries()) {
      const option = dialog.locator(".plan-option").nth(index);
      await expect(option.getByRole("radio")).toHaveAccessibleName(new RegExp("^"+name));
      const box = await option.evaluate(el => {
        const r = el.getBoundingClientRect();
        return {
          top: r.top,
          left: r.left,
          width: r.width,
          height: r.height,
          overflow: el.scrollWidth > el.clientWidth + 1,
        };
      });
      expect(box.overflow).toBe(false);
      expect(box.height).toBeGreaterThanOrEqual(44);
      cardBoxes.push(box);
    }
    if (width === 1280) {
      expect(Math.abs(cardBoxes[0].top - cardBoxes[3].top)).toBeLessThan(2);
    } else {
      expect(Math.abs(cardBoxes[0].top - cardBoxes[1].top)).toBeLessThan(2);
      expect(Math.abs(cardBoxes[2].top - cardBoxes[3].top)).toBeLessThan(2);
      expect(cardBoxes[2].top).toBeGreaterThan(cardBoxes[0].top);
    }

    // 2) Side-by-side comparison table renders all 10 metrics in single horizontal rows across all 4 plans.
    const table = dialog.locator("table.plan-compare-table");
    const rows = table.locator("tbody tr");
    await expect(rows).toHaveCount(10);
    for (const [index, id] of planIds.entries()) {
      const colCells = table.locator(`tbody td[data-plan-col="${id}"]`);
      await expect(colCells).toHaveCount(10);
      await expect(colCells.locator(".plan-gain")).toHaveCount([0,7,9,7][index]);
    }
    const tableLayout = await table.evaluate(el => {
      const rowEls = [...el.querySelectorAll("tbody tr")];
      const wrap = el.closest(".plan-compare-wrap")!;
      return {
        wrapOverflow: wrap.scrollWidth > wrap.clientWidth + 1,
        sameRow: rowEls.every(tr => {
          const cells = [...tr.querySelectorAll("th, td")].map(c => c.getBoundingClientRect());
          return cells.length === 5 && cells.every(c => Math.abs(c.top - cells[0].top) < 2 && c.height >= 24);
        }),
      };
    });
    expect(tableLayout.sameRow).toBe(true);
    if (width !== 320) expect(tableLayout.wrapOverflow).toBe(false);
    expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);

    // 3) Revised AI & voice limits and gain highlights are visible side-by-side, with WCAG AA contrast.
    await expect(table.locator('tbody tr[data-compare-row="monthlyAiCallsLimit"] td')).toContainText(["30 回", "100 回", "350 回", "1,000 回"]);
    await expect(table.locator('tbody tr[data-compare-row="monthlyLiveSecondsLimit"] td')).toContainText(["3 分", "5 分", "15 分", "45 分"]);
    await expect(table.locator('tbody tr[data-compare-row="monthlyScheduledTasksLimit"] td[data-plan-col="premium"] .plan-gain')).toContainText("無制限");
    await expect(table.locator('tbody tr[data-compare-row="instructionLearning"] td[data-plan-col="premium"] .plan-gain')).toContainText("対応");
    await expect(table.locator('tbody tr[data-compare-row="monthlyLiveSecondsLimit"] td[data-plan-col="apex"] .plan-gain')).toContainText("45 分");
    await expect(table.locator('tbody tr[data-compare-row="sharedProjectsLimit"] td[data-plan-col="apex"] .plan-gain')).toContainText("無制限");
    await readable(table.locator('tbody td[data-plan-col="pro"] .plan-gain').first());
    await readable(table.locator('tbody td[data-plan-col="premium"] .plan-gain').first());
    await readable(table.locator('tbody td[data-plan-col="apex"] .plan-gain').first());

    // 4) Clicking a comparison column header syncs radio selection and column highlight; keyboard & cancel preserve zero writes.
    await table.locator('thead th[data-plan-col="pro"] button.plan-compare-col-btn').click();
    await expect(dialog.getByRole("radio",{name:/^Pro/})).toBeChecked();
    await expect(table.locator('thead th[data-plan-col="pro"]')).toHaveAttribute("data-selected", "true");
    await capture(page, "compare-" + width + "-pro");
    await dialog.getByRole("radio",{name:/^Pro/}).focus();
    await page.keyboard.press("ArrowDown");
    await expect(dialog.getByRole("radio",{name:/^Premium/})).toBeChecked();
    await expect(table.locator('thead th[data-plan-col="premium"]')).toHaveAttribute("data-selected", "true");
    await capture(page, "compare-" + width + "-premium");
    await table.locator('tbody tr[data-compare-row="monthlyAiCallsLimit"] td[data-plan-col="apex"]').click();
    await expect(dialog.getByRole("radio",{name:/^Apex/})).toBeChecked();
    await expect(table.locator('thead th[data-plan-col="apex"]')).toHaveAttribute("data-selected", "true");
    await page.keyboard.press("Escape");
    await expect(entry).toBeFocused();
    await entry.click();
    await expect(dialog.getByRole("radio",{name:/^無料/})).toBeChecked();
    await dialog.getByRole("button",{name:"キャンセル"}).click();
    await expect(entry).toBeFocused();
    expect(writes).toEqual([]);

    // 5) Also verify night theme on 390px mobile chooser.
    if (width === 390) {
      await seedDisplay(page, {theme:"dark"});
      await page.reload();
      await entry.click();
      await table.locator('thead th[data-plan-col="premium"] button.plan-compare-col-btn').click();
      await readable(table.locator('tbody td[data-plan-col="premium"] .plan-gain').first());
      await capture(page, "compare-390-night");
      await page.keyboard.press("Escape");
    }

    await page.goto("/account");
    const account = page.getByRole("region",{name:"ボードのプラン"});
    await account.getByRole("button",{name:"プランを選択"}).click();
    await expect(account.locator("table.plan-compare-table .plan-gain")).toHaveCount(23);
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
