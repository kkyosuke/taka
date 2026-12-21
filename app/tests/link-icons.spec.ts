import { expect, test } from "@playwright/test";
import { capture, setup } from "./workflow";
import { openHayate } from "./hayate-quick";
import { stubHayate } from "./hayate-provider";
import { setDarkMode } from "./contrast";

const repo = "https://github.com/example/guide";
const notes = "https://example.org/notes";
test("タスクのリンク先をアイコンで区別し、ラベル・遷移先・PR表示を保つ", async ({ page }) => {
  const { api } = await setup(page,"link-icons");
  const external: string[] = [];
  const origin = new URL(page.url()).origin;
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const { id } = await api("", { title:"イベント案内の確認", description:"公開前の資料を確認する" }, 201);
  const path = "/" + id;
  await api(path + "/claim", {});
  const message = ["案内ページを更新しました。", repo, "[変更内容]("+repo+"/pull/12)", "[会場の地図]("+notes+")"].join("\n");
  await api(path + "/questions", { version:1, message });
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(() => localStorage.setItem("taka.display.v1", JSON.stringify({theme:"light"})));
  await page.reload();
  const question = page.locator("#cards .todo-question-links");
  await expect(question.locator("a").first()).toBeVisible({timeout:25000});
  await expect(question.locator("svg.github-link")).toHaveCount(1);
  await expect(question.getByRole("link",{name:"github.com"})).toHaveAttribute("href",repo);
  await capture(page,"links-todo-390");
  await page.getByRole("link",{name:/詳細を見る/}).first().click();
  const feed = page.locator("#w02 .w-feed");
  for (const [name, href, selector] of [[repo,repo,"svg.github-link"],["変更内容",repo+"/pull/12",".github-pr svg"],["会場の地図",notes,"svg.web-link"]]) {
    const link = feed.getByRole("link",{name,exact:true});
    await expect(link).toHaveAttribute("href",href);
    await expect(link).toHaveText(name);
    await expect(link.locator("svg")).toHaveCount(1);
    await expect(feed.locator(selector)).toHaveAttribute("aria-hidden","true");
    await expect(feed.locator(selector)).toBeVisible();
  }
  for (const width of [390,1280]) {
    await page.setViewportSize({width,height:844});
    await expect(feed.locator("svg.github-link")).toBeVisible();
    await capture(page,"links-detail-"+width);
  }
  expect(external).toEqual([]);
});

test("夜のハヤテは本文をリンク化せず、URLの横にだけアイコンを添える", async ({ page }) => {
  await page.setViewportSize({width:320,height:740});
  await setup(page,"links-chat");
  await setDarkMode(page);
  const answer = "こちらの資料もご確認ください。\n"+notes;
  const sent = await stubHayate(page,()=>({text:answer}));
  await page.reload();
  const dialog = await openHayate(page);
  const question = "この資料を確認したい\n"+repo;
  await dialog.getByRole("textbox").fill(question);
  await dialog.locator("[type=submit]").click();
  const reply = dialog.locator(".hayate-text");
  await expect(reply).toHaveText(answer);
  await expect(reply.locator("svg.web-link")).toBeVisible();
  await expect(dialog.locator(".hayate-chat-prompt svg.github-link")).toBeVisible();
  await expect(dialog.locator("section a")).toHaveCount(0);
  expect(sent[0].question).toBe(question);
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await capture(page,"links-chat-320");
  const other = "https://github.com.example.org/ https://user@github.com/ <img src=x>";
  await dialog.getByRole("textbox").fill(other);
  await dialog.locator("[type=submit]").click();
  const prompt = dialog.locator("section > .hayate-chat-prompt");
  await expect(prompt).toHaveText(other);
  await expect(prompt.locator("svg.web-link")).toHaveCount(1);
  await expect(prompt.locator("svg.github-link,img,a")).toHaveCount(0);
  await expect(dialog.locator(".hayate-chat-history svg.github-link")).toHaveCount(1);
  await expect(reply).toHaveText([answer, answer]);
});
