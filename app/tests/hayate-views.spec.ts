import { expect, test } from "@playwright/test";
import { openHayate } from "./hayate-quick";
import { call, stubHayate } from "./hayate-provider";
import { capture, setup } from "./workflow";

test.use({ reducedMotion: "reduce", hasTouch: true });

for (const width of [390, 1280]) {
  test("予定表の下書き・読み込み失敗・週移動・定期予定の編集をチャットで確認 " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { origin, agent } = await setup(page, "hayate-calendar-" + width);
    const added = await page.request.post("/api/tasks/schedules", {
      headers: { origin }, data: {
        title:"朝の点検", agentId:agent.id, time_zone:"Asia/Tokyo",
        brief:{goal:"日々の確認",work:"状態を確認",done:"結果を記録"},
        rule:{ frequency:"daily", hour:9, minute:30 },
      },
    });
    expect(added.ok()).toBe(true);
    const tomorrow = new Date(Date.now() + 33 * 3600000).toISOString().slice(0,10);
    const sent = await stubHayate(page, q => q.includes("明日") ? call("show_calendar", {date:tomorrow}) : {text:"確認しました。"});
    await page.goto("/app");
    const chat = await openHayate(page, false);
    const field = chat.locator(".ask-message textarea");
    await capture(page, "starters-" + width);
    await chat.getByRole("button",{name:"予定表",exact:true}).tap();
    await expect(field).toHaveValue(/カレンダー/);
    expect(sent).toHaveLength(0);
    await page.route("**/api/tasks/schedules/calendar?*", route => route.fulfill({ status:503 }), {times:1});
    await field.fill("明日の予定を見せて");
    await field.press("Control+Enter");
    const calendar = chat.locator(".hayate-calendar");
    await calendar.getByText("再読み込み").click();
    await expect(calendar).toContainText("朝の点検");
    await expect(calendar.locator(".hayate-week [aria-pressed=true]")).toHaveAttribute("aria-label",tomorrow + " 1件");
    await calendar.getByText("翌週").click();
    await expect(calendar.locator(".hayate-week [aria-pressed=true]")).not.toHaveAttribute("aria-label",tomorrow + " 1件");
    await calendar.getByText("前週").click();
    await expect(calendar).toContainText("朝の点検");
    await expect(calendar.locator(".hayate-week [aria-pressed=true]")).toHaveAttribute("aria-label",tomorrow + " 1件");
    await capture(page, "calendar-" + width);
    await calendar.getByText("予定を編集").click();
    const edit = page.getByRole("dialog",{name:"定期予定を編集"});
    await edit.locator("input[name=title]").fill("設備の点検");
    await edit.getByText("保存する").click();
    await expect(edit).toHaveCount(0);
    await expect(calendar).toContainText("設備の点検");
    await calendar.getByText("定期予定を追加").click();
    const create = page.getByRole("dialog",{name:"定期予定を追加"});
    await expect(create.locator("select[name=frequency]")).toHaveValue("weekly");
    await create.getByRole("button",{name:"閉じる"}).click();
    await field.fill("ありがとう");
    await field.press("Control+Enter");
    await expect(chat.locator(".hayate-answer")).toContainText("確認しました");
    await expect(chat.locator(".hayate-calendar")).toHaveCount(0);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain("設備の点検");
  });

  test("朝のレポート・状態別の絞り込み・成果物だけを検索し比較する " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { api, agent } = await setup(page, "hayate-report-" + width);
    const { id } = await api("", { title:"展示会のお知らせ" },201);
    await api("/" + id + "/claim", { assignedOnly:false });
    for (const title of ["展示会のお知らせ", "春の展示会のお知らせ"]) {
      const response = await page.request.post("/mcp", {
        headers:{ Authorization:"Bearer " + agent.token, Accept:"application/json, text/event-stream" },
        data:{ jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"submit_artifact",
          arguments:{task_id:id,version:1,name:title + ".html",html:"<h1>" + title + "</h1>"}} },
      });
      expect(response.ok()).toBe(true);
    }
    await api("/" + id + "/questions",{version:1,questionType:"review",message:"見出しを確認してください"});
    await api("", {title:"案内を印刷"},201);
    await api("", {title:"配布を準備"},201);
    const sent = await stubHayate(page, q => q.includes("成果物") ? call("search_tasks",{hasArtifacts:true}) :
      call("aggregate_tasks",{by:q.includes("朝") ? "morning" : "status"}));
    await page.goto("/app");
    const chat = await openHayate(page,false);
    const field = chat.locator(".ask-message textarea");
    const answer = chat.locator(".hayate-answer");
    await chat.getByRole("button",{ name:"朝のレポート" }).click();
    await field.press("Control+Enter");
    await expect(answer).toContainText("判断待ち　1件");
    await field.fill("状態別で集計して");
    await field.press("Control+Enter");
    await answer.getByRole("button", { name:"確認待ちのタスクを絞り込む" }).click();
    await expect(answer.locator(".hayate-result:visible")).toHaveCount(1);
    await expect(answer.locator(".hayate-result:visible")).toContainText("展示会のお知らせ");
    await expect(answer.getByText("担当を相談")).toHaveCount(0);
    await capture(page,"report-" + width);
    await answer.getByText("絞り込み解除").click();
    await expect(answer.locator(".hayate-result:visible")).toHaveCount(3);
    expect(sent).toHaveLength(2);
    await answer.getByRole("button", { name:"確認待ちのタスクを絞り込む" }).click();
    await field.fill("成果物のある仕事を見せて");
    await field.press("Control+Enter");
    const result = answer.locator(".hayate-result");
    await expect(result).toHaveCount(1);
    await expect(result).toContainText("成果物 2件");
    await result.click();
    await chat.locator(".hayate-workspace [data-artifacts]").click();
    const viewer = page.locator(".artifact-viewer[open]");
    await viewer.getByText("変更前と比較").click();
    await expect(viewer).toHaveClass(/comparing/);
    await expect(viewer.locator("iframe[sandbox]")).toHaveCount(2);
    expect(JSON.parse(sent[2].focus!)).toMatchObject({ segment:"waiting_for_input",numbers:[1] });
    await expect(page.frameLocator(".comparing iframe").last().locator("h1")).toHaveText("春の展示会のお知らせ");
    await capture(page,"artifacts-" + width);
    await page.keyboard.press("Escape");
    await expect(chat.locator(".hayate-workspace[open]")).toBeVisible();
    expect(sent).toHaveLength(3);
  });
}
