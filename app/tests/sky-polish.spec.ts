import { chooseOption } from "./board-choice";
import { test, expect, type Page } from "@playwright/test";
import { setup, capture, fetchUnconditional } from "./workflow";

async function preferences(page: Page) {
  await page.locator("#profile").click();
  await page.locator("[data-display]:visible").click();
  const panel = page.locator("#display-settings");
  await expect(panel).toBeVisible();
  return panel;
}

test("予報は選択後だけ取得、地域と配色を保存、失敗時も操作できる", async ({page}) => {
  const {agent} = await setup(page, "sky-options");
  const forbidden = await page.request.get("/api/tasks/forecast/999999", {
    headers: {Authorization:"Bearer "+agent.token},
  });
  expect(forbidden.status()).toBe(403);
  let requests = 0;
  await page.route("**/api/tasks/forecast/*", route => {
    requests++;
    expect(route.request().url()).toContain("/forecast/270000");
    return requests === 1 ? route.fulfill({json:{sky:"rain", district:"大阪府", day:"2026-12-19"}})
      : route.fulfill({status:503});
  });
  await page.goto("/app?options#todo");
  const sky = page.locator("#mobile-sky");
  await expect(sky).toHaveAttribute("data-weather","off");
  const panel = await preferences(page);
  await chooseOption(panel.locator("[name=theme]"), "dark");
  await chooseOption(panel.locator("[name=sky]"), "forecast");
  await chooseOption(panel.locator("[name=region]"), "270000");
  await capture(page, "settings");
  expect(requests).toBe(0);
  await panel.locator("[value=save]").click();
  await expect(sky).toHaveAttribute("data-weather","rain");
  await expect(sky).toHaveAttribute("data-light","night");
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
  await capture(page,"night");
  await page.locator('nav a[href="#create"]').click();
  await capture(page,"create-night");
  await page.reload();
  await expect(sky).toHaveAttribute("data-weather","off");
  await preferences(page);
  await expect(panel.locator("output")).toContainText("取得できない");
  await expect(panel.locator("[name=region]")).toHaveValue("270000");
  await chooseOption(panel.locator("[name=sky]"), "snow");
  await chooseOption(panel.locator("[name=theme]"), "light");
  await panel.locator("[value=save]").click();
  await expect(sky).toHaveAttribute("data-weather","snow");
  await expect(sky).toHaveAttribute("data-light","day");
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect(sky.locator(".precipitation")).toHaveCSS("animation-name","none");
  expect(requests).toBe(2);
});

test("最後の返信で1体が回転、スキップでは祝わず操作の振動を切替可能", async ({page}) => {
  const {ask} = await setup(page, "sky-reply");
  await ask("公開してよいですか");
  await ask("掲載日のお知らせ");
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "vibrate",{value:(pattern:unknown) => {
      document.body.dataset.pulse = JSON.stringify(pattern);
      return true;
    }});
    localStorage.setItem("taka.display.v1", JSON.stringify({theme:"dark",sky:"snow"}));
    new MutationObserver(records => {
      if (records.some(r => [...r.addedNodes].some(el => el instanceof Element && el.matches(".todo-confetti"))))
        document.body.dataset.celebrated = "yes";
    }).observe(document, {childList:true,subtree:true});
  });
  await page.goto("/app?delivery#todo");
  const deck = page.locator("#cards .deck:not(.outgoing)");
  await expect(deck.locator(".todo-perched-bird")).toBeVisible();
  await capture(page,"question");
  const first = await deck.locator("h1").innerText();
  await deck.locator(".skip").click();
  await expect(deck.locator("h1")).not.toHaveText(first);
  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-pulse","8");
  const send = async () => {
    await deck.locator("textarea").fill("進めてください");
    await deck.locator("button[type=submit]").click();
  };
  await page.route("**/api/tasks/*/replies", route => route.abort(), {times:1});
  await send();
  await expect(deck.locator(".reply-error")).toBeVisible();
  await expect(body).toHaveAttribute("data-pulse","8");
  await expect(body).not.toHaveAttribute("data-celebrated","yes");
  await send();
  await expect(body).toHaveAttribute("data-pulse","[12,45,16]");
  await expect(deck.locator("h1")).toHaveText(first);
  await expect(body).not.toHaveAttribute("data-celebrated","yes");
  const panel = await preferences(page);
  await panel.locator("[name=haptics]").uncheck();
  await panel.locator("[value=save]").click();
  await body.evaluate(el => el.removeAttribute("data-pulse"));
  if (process.env.TAKA_SCREENSHOTS) {
    await page.evaluate(() => {
      new MutationObserver((_, watcher) => {
        const burst = document.querySelector(".todo-confetti");
        if (!burst) return;
        watcher.disconnect();
        for (const anim of document.getAnimations()) {
          if (anim.id === "todo-celebrate" || burst.getAnimations({subtree:true}).includes(anim)) {
            anim.pause();
            anim.currentTime = 516;
          }
        }
      }).observe(document.body,{childList:true,subtree:true});
    });
  }
  await send();
  await expect(body).toHaveAttribute("data-celebrated","yes");
  await expect(page.locator("#todo-greeting-replay")).toHaveCSS("transform","none");
  if (process.env.TAKA_SCREENSHOTS) {
    await page.screenshot({path:process.env.TAKA_SCREENSHOTS+"/celebrate.png"});
    await page.evaluate(() => {
      for (const anim of document.getAnimations()) if (anim.playState === "paused") anim.play();
    });
  }
  await expect(body).not.toHaveAttribute("data-pulse",/.+/);
  await expect(page.locator(".todo-confetti")).toHaveCount(0);
  await expect(page.locator("#todo-greeting-replay")).toBeVisible();
});

test("一覧にAI通信と期限、当日の実行回には作成時点の先行・工程を表示", async ({page}) => {
  const {api,ask} = await setup(page,"sky-tasks");
  const parent = await ask("朝のレポート");
  const prior = await api("",{title:"集計データの確認"},201);
  const child = await api("",{title:"売上を分析"},201);
  await page.route("**/api/tasks/board",async route => {
    const response = await fetchUnconditional(route);
    const data = await response.json();
    const schedule = {id:parent,createdBy:data.agents[0].id,title:"朝のレポート",enabled:true,timeZone:"Asia/Tokyo",
      rule:{frequency:"daily",minute:0,hour:9},workflow:{overlap:"serial",depends_on:[],steps:["新版の工程"]}};
    data.schedules = [schedule];
    data.projects = [{id:"test",name:"営業",color:"#357899",defaults:{icon:"/brand/icon.svg"}}];
    for (const task of data.tasks) {
      if (task.id === parent) Object.assign(task,{scheduleId:parent,scheduledAt:data.today+"T09:00:00+09:00",
        projectId:"test",projectName:"営業",dueOn:data.today,
        runWorkflow:{overlap:"serial",depends_on:[prior.id],steps:["売上を分析","担当者へ報告"]}});
      if (task.id === child.id) Object.assign(task,{parentId:parent,flowStep:0});
      if (task.id === prior.id) Object.assign(task,{overdue:true,dueOn:"2026-01-02"});
    }
    await route.fulfill({response,json:data});
  });
  await page.clock.setFixedTime(new Date(2026,11,19,4));
  await page.goto("/app?list#tasks");
  const list = page.locator("#list");
  await expect(list.locator(".deadline.today:visible")).toContainText("今日が期限");
  await expect(list.locator(".deadline.late:visible")).toContainText("期限超過");
  await expect(list.locator(".project-label img:visible")).toHaveCount(1);
  await expect(list.locator("[data-connection=recent]:visible")).toHaveCount(1);
  await capture(page,"list");
  await page.setViewportSize({width:1280,height:800});
  await expect(page.locator("#board .project-label img:visible")).toHaveCount(1);
  await capture(page,"desktop");
  await page.setViewportSize({width:320,height:760});
  await page.locator('nav a[href="#schedules"]').click();
  await page.locator("#day-timeline summary").click();
  const stops = page.locator(".run-stops");
  await expect(stops.locator("li")).toHaveCount(3);
  await expect(stops.locator("a").last()).toHaveAttribute("href","#schedules/"+child.id);
  await expect(stops).toContainText("担当者へ報告 · 未生成");
  await expect(stops).not.toContainText("新版の工程");
  await page.locator("#plans .plan-summary").click();
  await expect(page.locator(".plan-flow")).toContainText("新版の工程");
  await capture(page,"rail");
  await page.locator(".plan-agent").evaluate(el => el.scrollIntoView({block:"center",behavior:"instant"}));
  await capture(page,"agent");
  await expect(page.locator(".plan-agent")).toContainText("直近5分に通信あり");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
