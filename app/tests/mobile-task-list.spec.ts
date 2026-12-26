import { capture } from "./workflow";
import { PNG } from "pngjs";
import { expect, test } from "@playwright/test";
import { agentClient, login, loginByAPI, registerAgent } from "./task-client";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.125" } });

test("Todoから開いた完了一覧は要約だけを見せ、短い報告も長い報告も展開できる", async ({ page }) => {
  await loginByAPI(page.request, "todo-list-preview@example.test");
  const api = agentClient(page, (await registerAgent(page, "案内係")).token);
  const url = "https://example.test/review/map";
  const summary = "会場マップを更新しました。";
  for (const [title, result] of [
    ["出店者に連絡", { message: "全員に連絡しました。" }],
    ["印刷部数の確認", { message: "部数を確定しました。\n合計300部です。" }],
    ["会場マップを更新", { report: { summary, links: [{ label: "印刷用データ", url }, { label: "会場図", url: "https://github.com/example/map/pull/42" }],
      checks: ["休憩所の位置", "入口からの順路"], details: "案内所の場所も追記しました。" } }],
  ] as const) {
    const task = await api("", { title }, 201);
    await api("/" + task.id + "/claim", { assignedOnly: false });
    await api("/" + task.id + "/complete", { version: 1, ...result });
  }
  await page.goto("/app?from-todo#todo");
  await expect(page.locator("#cards")).toHaveAttribute("data-todo-state", "ready");
  const rows = page.locator('#list [data-board-stage="3"] .row');
  await page.getByRole("link", { name: "タスク一覧", exact: true }).click();
  await expect(rows.locator("[data-mobile-message-ready]")).toHaveCount(3);
  const map = rows.filter({ hasText: "会場マップを更新" });
  await expect(map.locator(".mobile-task-excerpt")).toHaveText(summary);
  await expect(map.getByRole("link", { name: url })).toBeHidden();
  const print = rows.filter({ hasText: "印刷部数の確認" });
  await expect(print.locator(".mobile-task-excerpt")).toHaveText("部数を確定しました。");
  await expect(rows.filter({ hasText: "出店者に連絡" }).locator("details")).toHaveCount(0);
  await expect(map.locator(".mobile-pull-requests a")).toHaveText("map #42");
  const pr = map.locator(".mobile-pull-requests a");
  expect((await pr.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await pr.evaluate(a=>{
    const b=a.getBoundingClientRect();
    return [b.top+1,b.bottom-1].every(y=>document.elementFromPoint(b.x+b.width/2,y)?.closest("a")===a);
  })).toBe(true);
  await expect(map.locator(".mobile-pull-requests svg")).toBeVisible();
  expect(await print.evaluate(el=>parseFloat(getComputedStyle(el).paddingBottom))).toBeGreaterThanOrEqual(10);
  await capture(page, "completed-390");
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({theme:"dark"})));
  await page.reload();
  await expect(map.locator(".mobile-pull-requests svg")).toBeVisible();
  await capture(page, "completed-night-390");
  await map.locator("summary").click();
  await expect(map.locator(".mobile-pull-requests")).toBeHidden();
  await expect(map.getByRole("link", { name: url })).toHaveAttribute("href", url);
  await expect(map.locator(".task-list-message")).toContainText("案内所の場所も追記しました。");
  await print.locator("summary").click();
  await expect(print.locator(".task-list-message")).toContainText("合計300部です。");
});

test("スマホのタスク本文は1行に収まり、展開すると本来のリンクが使える", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 750 });
  await loginByAPI(page.request, "mobile-list-preview@example.test");
  const agent = await registerAgent(page, "モバイル本文の確認 AI");
  const api = agentClient(page, agent.token);
  const paragraph = "スマホの一覧で長い段落の高さを確認します。".repeat(14);
  const task = await api("", {
    title: "長い本文のタスク",
    description: paragraph + "\n\n[関連資料](https://example.test/reference)",
  }, 201);
  await api("", {
    title: "短いタスク",
    description: "[資料](https://example.test/short)",
  }, 201);
  await page.goto("/app#tasks");
  const card = page.locator("#list .row").filter({ has: page.getByRole("link", { name: "長い本文のタスク" }) });
  const toggle = card.getByText("本文を表示", { exact: true });
  const full = card.getByRole("link", { name: "関連資料" });
  const short = page.locator("#list .row").filter({ has: page.getByRole("link", { name: "短いタスク" }) });
  await expect(short.getByRole("link", { name: "資料", exact: true })).toBeVisible();
  await expect(short.locator("details")).toHaveCount(0);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 750 });
    await expect(toggle).toBeVisible();
    await expect(full).toBeHidden();
    const excerpt = card.locator(".mobile-task-excerpt");
    expect(await excerpt.evaluate((node) =>
      node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)
    )).toBeLessThanOrEqual(1.1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await card.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(full).toBeVisible();
    await expect(full).toHaveAttribute("href", "https://example.test/reference");
    await expect(full).toHaveAttribute("target", "_blank");
    await page.keyboard.press("Tab");
    await expect(full).toBeFocused();
    await page.evaluate(() => (window as unknown as {
      takaBoard: { sync: (force: boolean) => Promise<boolean> };
    }).takaBoard.sync(true));
    await expect(full).toBeFocused();
    await card.getByText("本文を閉じる").click();
    await expect(full).toBeHidden();
  }
  await card.getByRole("link", { name: "長い本文のタスク" }).click();
  await expect(page).toHaveURL(new RegExp("#tasks/" + task.id + "$"));
  await expect(page.locator("#w02").getByRole("link", { name: "関連資料" })).toBeVisible();

  await page.setViewportSize({ width: 1256, height: 820 });
  await page.goto("/app#tasks");
  const desktop = page.locator("#board .card").filter({ has: page.getByRole("link", { name: "長い本文のタスク" }) });
  await expect(desktop.getByRole("link", { name: "関連資料" })).toBeVisible();
  await expect(desktop.locator("details")).toHaveCount(0);
});

test("右上で本文だけを開閉し、タイトルから同じプロジェクト画像の詳細へ進む", async ({ page }) => {
  await login(page,"compact-list@example.test");
  const api = agentClient(page,(await registerAgent(page,"編集担当")).token);
  const png = new PNG({width:64,height:64});
  for (let y=0;y<64;y++) for (let x=0;x<64;x++) {
    const sun = (x-42)**2+(y-18)**2 < 72;
    const mountain = y>25+Math.abs(x-22)*.9 || y>33+Math.abs(x-45)*.8;
    png.data.set(sun ? [255,214,66,255] : mountain ? [22,139,115,255] : [156,224,255,255],(y*64+x)*4);
  }
  const icon = "data:image/png;base64," + PNG.sync.write(png).toString("base64");
  const origin = new URL(page.url()).origin;
  const project = async (name:string, defaults:object) => {
    const response = await page.request.post("/api/tasks/projects",{headers:{origin},data:{name,color:"#205bda",defaults}});
    expect(response.ok()).toBe(true);
    return (await response.json()).id;
  };
  const plain = await api("",{title:"出展の申請",projectId:await project("事務局",{})},201);
  const title = "週末のマルシェで配布する会場マップと案内ポスターの印刷データを確認する";
  const task = await api("",{title,projectId:await project("森のマルシェ",{icon}),
    description:"会場マップの入口と休憩所の位置を確認してください。案内ポスターは入口と受付の2か所に掲示します。印刷前に日付と開場時間も確認してください。"},201);
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width,height:844});
    await page.evaluate(small => localStorage.setItem("taka.display.v1",JSON.stringify(
      small ? {theme:"dark",textSize:"largest"} : {theme:"light"})),width===320);
    await page.goto("/app?compact="+width+"#tasks");
    const card = page.locator(width===1280 ? "#board .card" : "#list .row").filter({hasText:title});
    const link = card.getByRole("link",{name:title});
    await expect(link).toBeVisible();
    if (width!==1280) {
      const toggle = card.locator("summary");
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
      expect((await card.locator(".assignment-button").boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const box = (await toggle.boundingBox())!, row = (await card.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.y-row.y).toBeLessThan(14);
      expect(row.x+row.width-box.x-box.width).toBeLessThan(18);
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await capture(page,"list-"+width);
      await toggle.click();
      await expect(card.locator("details")).toHaveAttribute("open","");
      await expect(page).toHaveURL(/#tasks$/);
      await expect(card).not.toHaveCSS("box-shadow", /inset/);
      await capture(page,"expanded-"+width);
      await toggle.press("Space");
      await expect(card.locator("details")).not.toHaveAttribute("open","");
    }
    expect(await card.evaluate(el => el.scrollWidth<=el.clientWidth)).toBe(true);
    await link.click();
    await expect(page).toHaveURL(new RegExp(task.id+"$"));
    const detail = page.locator("#w02 .w-info .project-label");
    await expect(detail).toHaveText("森のマルシェ");
    await expect(detail.locator("img")).toHaveAttribute("src",icon);
    await expect(detail.locator("img")).toHaveJSProperty("naturalWidth",64);
    expect(await page.locator("#w02").evaluate(el => el.scrollWidth<=el.clientWidth)).toBe(true);
    await detail.scrollIntoViewIfNeeded();
    await capture(page,"detail-"+width);
    await page.goBack();
    await expect(link).toBeVisible();
  }
  await page.goto("/app#tasks/"+plain.id);
  await expect(page.locator("#w02 .w-info .project-label")).toHaveText("事務局");
  await expect(page.locator("#w02 .w-info .project-label img")).toHaveCount(0);
});
