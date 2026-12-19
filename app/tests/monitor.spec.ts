import { expect, test, type Page } from "@playwright/test";
import { authenticate } from "./task-client";
import { capture } from "./workflow";

async function operator(page:Page, ip:number) {
  await page.setExtraHTTPHeaders({"x-forwarded-for":"192.0.2."+ip});
  await authenticate(page,"operator@example.test");
  const title=page.getByRole("heading",{level:1});
  await expect(title).toHaveText(/アカウント設定|ご利用前の確認|改定内容のご確認/);
  if ((await title.textContent()) !== "アカウント設定") {
    // A previous legal revision can require consent to only one document.
    for (const box of await page.getByRole("checkbox").all()) await box.check();
    await page.getByRole("button",{name:"同意して続ける"}).click();
    await expect(title).toHaveText("アカウント設定");
  }
}

test("質問失敗時の番号で障害を調査し、会話本文をログに残さない",async ({page})=>{
  await operator(page,191);
  await page.route("**/api/tasks/board",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),hayateUsesGemini:true}});
  });
  await page.goto("/");
  await expect(page.locator("#ask-hayate")).toBeVisible();
  await page.waitForFunction(() => (window as Window & {takaBoard?:{boardId:()=>string}}).takaBoard?.boardId());
  await page.locator("#ask-hayate").click();
  const dialog=page.locator(".hayate-ask");
  await dialog.getByRole("textbox").fill("今から何を始めよう？");
  await dialog.getByRole("textbox").press("Enter");
  const answer=page.waitForResponse(r=>r.url().endsWith("/api/tasks/ask"));
  await dialog.locator("[data-gemini]").click();
  const response=await answer;
  expect(response.status()).toBe(503);
  const id=response.headers()["x-taka-trace"];
  expect(id).toMatch(/^[a-f0-9-]{36}$/);
  await expect(dialog.locator(".hayate-answer")).toContainText(id);
  await capture(page,"receipt");
  await page.setViewportSize({width:1280,height:850});
  await page.goto("/admin/logs");
  await page.getByRole("searchbox").fill(id);
  const row=page.getByRole("row").filter({hasText:"tasks.503"});
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await row.getByRole("button").click();
  await page.getByRole("button",{name:"障害の詳細を開く"}).click();
  await expect(page.getByRole("dialog")).toContainText("AI_NOT_CONFIGURED");
  await expect(page.getByRole("dialog")).not.toContainText("今から何を");
  await capture(page,"diagnosis");
});

test("管理画面で定期処理と返信後の再開待ちを確認できる",async ({page})=>{
  await operator(page,192);
  await page.goto("/admin");
  const panel=page.locator(".operations");
  await expect(panel).toContainText("通知配信");
  await expect(panel).toContainText("返信後1時間以上");
  for(const width of [390,1280]) {
    await page.setViewportSize({width,height:900});
    await panel.evaluate(el=>el.scrollIntoView({block:"center"}));
    await expect(panel).toBeInViewport();
    await capture(page,"health-"+width);
  }
});
