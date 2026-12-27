import { expect, test } from "@playwright/test";
import { loginByAPI } from "./task-client";
import { readable, seedDisplay } from "./contrast";
import { capture, fetchUnconditional } from "./workflow";

const labels = ["相棒 AI", "リアルタイム音声会話", "有効な AI エージェント",
  "共有中のプロジェクト", "定期タスクの自動作成", "添付ファイル保存容量"];
for (const width of [390, 320, 1280]) {
  test("使用量の6項目・再読込・プラン導線 " + width, async ({page}) => {
    await page.setViewportSize({width, height:width === 1280 ? 960 : 844});
    await loginByAPI(page.request, "usage-"+width+"@example.test");
    await seedDisplay(page, width === 320 ? {theme:"dark", textSize:"largest"} : {theme:"light"});
    await page.emulateMedia({reducedMotion:"reduce"});
    let reads = 0;
    await page.route("**/api/account/plan", async route => {
      expect(route.request().method()).toBe("GET");
      if (++reads === 1 && width === 320) {
        await route.fulfill({status:503,json:{error:"一時的なエラー"}});
        return;
      }
      const res = await fetchUnconditional(route);
      const json = await res.json();
      if (width !== 1280) Object.assign(json.usage, {
        monthlyAiCalls:width === 320 ? 30 : 12, monthlyLiveSeconds:90,
        activeAgents:width === 320 ? 3 : 1, sharedProjects:0,
        monthlyScheduledTasks:8, attachmentStorageBytes:12*1024*1024,
      });
      await route.fulfill({status:200,json});
    });
    await page.goto("/app#todo");
    await expect(width === 1280 ? page.getByRole("group",{name:"返信状況"}) : page.getByRole("button",{name:"ハヤテに声をかける"})).toBeVisible();
    await page.locator("#profile").click();
    await page.locator('#settings-menu a[href="#usage"]').click();
    const content = page.locator("#settings-content");
    const stats = content.getByRole("region",{name:"利用統計"});
    const rows = stats.getByRole("listitem");
    if (width === 320) {
      await expect(content.getByRole("alert")).toContainText("使用量を取得できませんでした");
      await expect(rows).toHaveCount(0);
      await capture(page,"usage-error");
      const retry = content.getByRole("button",{name:"再読み込み"});
      console.log("retry",await retry.boundingBox());
      expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await retry.click();
    }
    await expect(rows).toHaveCount(6);
    const icons = rows.locator("svg.usage-symbol[aria-hidden=true]");
    await expect(icons).toHaveCount(6);
    expect(new Set(await icons.locator("path").evaluateAll(els=>els.map(el=>el.getAttribute("d")))).size).toBe(6);
    const percentages = width === 1280 ? [0,0,0,0,0,0] : width === 320 ? [100,50,100,0,80,24] : [40,50,50,0,80,24];
    for (const [i,name] of labels.entries()) {
      const row = rows.nth(i);
      const label = row.locator(".plan-metric-label");
      await expect(label).toContainText(name);
      await expect(icons.nth(i)).toBeVisible();
      expect(await icons.nth(i).boundingBox()).toMatchObject({width:32,height:32});
      expect((await icons.nth(i).locator("path").boundingBox())!.height).toBeGreaterThanOrEqual(10);
      await expect(row.getByRole("progressbar",{name:(await label.innerText())+"の使用率"}))
        .toHaveAttribute("aria-valuenow", String(percentages[i]));
      expect((await row.getByRole("progressbar").boundingBox())!.width)
        .toBe((await row.locator(".plan-metric-counts").boundingBox())!.width);
      await readable(label);
      await readable(row.locator(".plan-remaining"));
      expect(await row.evaluate(el=>[el,...el.querySelectorAll("span,div")].every(e=>e.scrollWidth<=e.clientWidth+1))).toBe(true);
    }
    if (width === 320) {
      await expect(rows.nth(0)).toHaveAttribute("data-state","reached");
      await expect(rows.nth(2)).toHaveAttribute("data-state","over");
    }
    if (width !== 1280) {
      await expect(rows.nth(4)).toHaveAttribute("data-state","warning");
      await expect(rows.last()).toContainText("上限まで残り 38 MB");
    }
    expect(reads).toBe(width === 320 ? 2 : 1);
    const link = content.getByRole("link",{name:"プラン・お支払いを見る"});
    const hit = (await link.boundingBox())!;
    console.log(width, "link", hit.width, hit.height, "stats", await stats.boundingBox());
    expect(Math.min(hit.width,hit.height)).toBeGreaterThanOrEqual(44);
    expect(await content.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await capture(page,"usage-"+width);
    await rows.last().evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await capture(page,"stats-"+width);
    await link.press("Enter");
    await expect(page).toHaveURL(/#plan$/);
    await expect(content.locator(".usage-symbol")).toHaveCount(0);
    await page.goto("/account");
    await expect(page.getByRole("region",{name:"利用統計"})).toBeVisible();
    await expect(page.locator(".usage-symbol")).toHaveCount(0);
  });
}
