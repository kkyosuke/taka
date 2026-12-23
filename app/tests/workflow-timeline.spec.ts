import { test, expect } from "@playwright/test";
import { setDarkMode } from "./contrast";
import { setup, capture, fetchUnconditional } from "./workflow";

test("同時刻の予定は時刻を共有し、件数・状態・詳細へのリンクは実行回ごとに保つ", async ({page}) => {
  const {api, ask} = await setup(page, "timeline");
  const afternoon = await api("", {title:"午後のチェック"}, 201);
  const morning = await api("", {title:"昨日の売上レポートを作成"}, 201);
  const review = await ask("在庫の少ない商品の発注数を確認");
  await page.route("**/api/tasks/board",async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.schedules = data.tasks.map((t: {id:string; title:string; scheduleId:string; scheduledAt:string}) => {
      t.scheduleId = t.id;
      const hour = t.id === afternoon.id ? 14 : 7;
      t.scheduledAt = data.today + (hour === 7 ? "T07:00:00+09:00" : "T14:00:00+09:00");
      if (t.id === review) t.scheduledAt = new Date(t.scheduledAt).toISOString();
      return {id:t.id,title:t.title,enabled:true,timeZone:"Asia/Tokyo",rule:{frequency:"daily",minute:0,hour}};
    });
    await route.fulfill({response,json:data});
  });
  await setDarkMode(page);
  await page.goto("/app?timeline#schedules");
  const panel = page.locator("#day-timeline");
  const summary = panel.locator("summary");
  await expect(summary).toContainText("3件");
  await summary.click();
  await expect(panel.locator("time")).toHaveText(["07:00", "14:00"]);
  const first = panel.getByRole("region", { name: "07:00" });
  await expect(first.locator("strong")).toHaveText(["昨日の売上レポートを作成", "在庫の少ない商品の発注数を確認"]);
  await expect(first.locator(".tag")).toHaveText(["未着手", "確認待ち"]);
  await expect(first.locator("a").first()).toHaveAttribute("href", "#schedules/" + morning.id);
  await expect(first.locator("a").last()).toHaveAccessibleDescription("07:00");
  await expect(panel.getByRole("region", { name: "14:00" }).locator("strong")).toHaveText("午後のチェック");
  await capture(page, "timeline-night");
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    expect(await panel.locator(".timeline-list").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, "timeline-" + width);
  }
  await summary.click();
  await expect(first).toBeHidden();
  await summary.click();
  await first.getByRole("link", {name: /発注数を確認/}).click();
  await expect(page).toHaveURL(new RegExp("#schedules/" + review + "$"));
});

test("同時刻の工程は所属する実行回に残り、スクロールしても時刻が見える", async ({ page }) => {
  const { api } = await setup(page, "timeline-steps");
  const first = await api("", { title: "週次レポートの作成" }, 201);
  await api("", { title: "お知らせの更新" }, 201);
  await page.route("**/api/tasks/board", async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    data.schedules = data.tasks.map((task: {id: string; title: string}) => {
      Object.assign(task, { scheduleId: task.id, scheduledAt: data.today + "T07:00:00+09:00" });
      if (task.id === first.id) Object.assign(task, { runWorkflow: {
        overlap: "serial", depends_on: [], steps: ["集計", "検算", "前週との比較", "グラフ化", "配信"],
      } });
      return { id: task.id, title: task.title, enabled: true, timeZone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 7, minute: 0 } };
    });
    await route.fulfill({ response, json: data });
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/app?steps#schedules");
  const panel = page.locator("#day-timeline");
  await panel.locator("summary").click();
  await expect(panel.locator("time")).toHaveText(["07:00"]);
  const runs = panel.locator(".track-stop");
  await expect(runs.first().locator(".run-stops li")).toHaveCount(5);
  await expect(runs.last().locator(".run-stops")).toHaveCount(0);
  const list = panel.locator(".timeline-list");
  await list.evaluate(el => el.scrollTop = el.scrollHeight);
  expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(44);
  await expect(panel.locator("time")).toBeInViewport();
  await expect(runs.last()).toBeInViewport();
});
