import { test, expect } from "@playwright/test";
import { openHayate } from "./hayate-quick";
import { stubHayate, confirmAsk } from "./hayate-provider";
import { setDarkMode } from "./contrast";
import { capture, setup } from "./workflow";

const samples = ["読書履歴の並び順を修正", "検索結果に著者名を表示", "通知設定の文言を調整", "本棚にフィルターを追加"];
function item(n:number) {
  const title = samples[n];
  const label = "bookclub/" + (n === 2 ? "api" : "reader") + "#" + (82 - n);
  const url = "https://github.com/" + label.replace("#","/pull/");
  return { title, label, url, id:"PR_sample_" + n, taskTitle:"PRレビュー　" + title,
    description:label + " をレビューする。\n" + url };
}

for (const width of [390,1280]) {
  test("レビュー待ちの一覧から確認して作成し、番号で次の案を開ける " + width, async ({page}) => {
    await page.setViewportSize({width,height:844});
    await page.emulateMedia({reducedMotion:"reduce"});
    await stubHayate(page);
    await setup(page,"review-list-" + width);
    if (width === 390) await setDarkMode(page);
    const sent: string[] = [];
    const saves: Record<string,unknown>[] = [];
    await page.route("**/api/tasks/ask", route=>{
      const req=route.request().postDataJSON();
      sent.push(JSON.stringify(req));
      const tool="list_github_reviews";
      return route.fulfill({json:sent.length===1
        ? {tool,items:[item(0),item(1),{...item(2),taskId:"t3"}],next:"more"}
        : {tool,position:2}});
    });
    await page.route("**/api/tasks/github-reviews", route=>route.fulfill({json:{items:[item(1),item(3)],next:null}}));
    await page.route("**/api/tasks/github-reviews/task",route=>{
      saves.push(route.request().postDataJSON());
      if (saves.length===1) return route.fulfill({status:503,json:{error:"GitHubに接続できませんでした。"}});
      return route.fulfill({json:{id:"created-review"}});
    });
    await page.goto("/app#todo");
    const dialog=await openHayate(page,false);
    const field=dialog.getByRole("textbox");
    const say=async(text:string)=>{
      await field.fill(text);
      await field.press("Control+Enter");
      await confirmAsk(dialog);
    };
    await say("自分のレビュー待ちのPRを見せて");
    const answer=dialog.locator(".hayate-answer");
    const inbox=answer.locator(".review-inbox");
    await expect(inbox.locator(".review-item")).toHaveCount(3);
    await expect(inbox.locator(".review-pr").first()).toHaveAttribute("href",item(0).url);
    await expect(inbox.locator(".review-task")).toHaveAttribute("href","#tasks/t3");
    await capture(page,"review-inbox-" + width);
    const first=inbox.getByRole("button",{name:/reader#82/});
    await first.click();
    const card=answer.locator(".hayate-task-confirm");
    await expect(card).toBeVisible();
    await expect(card).toContainText(item(0).url);
    await capture(page,"review-confirm-" + width);
    await card.getByText("今回は作らない").click();
    await expect(card).toHaveCount(0);
    expect(saves).toHaveLength(0);
    await first.click();
    const create=card.getByRole("button",{name:"タスクを作成"});
    await create.click();
    await expect(card).toContainText("GitHubに接続できませんでした");
    await create.click();
    await expect(card).toHaveCount(0);
    await expect(inbox.locator(".review-task").first()).toHaveAttribute("href","#tasks/created-review");
    expect(saves).toHaveLength(2);
    expect(saves[0]).toEqual(saves[1]);
    expect(saves[0]).toEqual({id:item(0).id, title:item(0).title, url:item(0).url,boardId:expect.any(String)});
    await inbox.getByText("続きを見る").click();
    await expect(inbox.locator(".review-item")).toHaveCount(4);
    await capture(page,"review-created-" + width);
    await say("2番目をタスクにして");
    await expect(card).toBeVisible();
    await expect(card).toContainText(item(1).url);
    expect(sent[1]).not.toMatch(/bookclub|reader|PR_sample|並び順|著者名/);
    expect(sent[1]).toContain("github_reviews");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(dialog.locator(".hayate-chat-history .review-pick")).toHaveCount(0);
    if(width===390) {
      await page.setViewportSize({width:320,height:640});
      await expect(inbox).toBeVisible();
      expect(await inbox.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      const past=dialog.locator(".hayate-chat-history .review-inbox");
      expect(await past.evaluate(el=>el.getBoundingClientRect().right <= el.closest("section")!.getBoundingClientRect().right)).toBe(true);
      await inbox.scrollIntoViewIfNeeded();
      await capture(page,"review-small");
    }
  });
}

test("依頼ゼロ、内容の変更、連携解除を区別し、古い一覧から再登録させない", async ({page}) => {
  await stubHayate(page);
  await setup(page,"review-stale");
  let count=0;
  await page.route("**/api/tasks/ask",route=>route.fulfill({
    json:{ tool:"list_github_reviews",items:count++ ? [item(0),item(1)] : [] },
  }));
  const invalid=[{status:409,error:"レビュー依頼が変わりました。"},{status:403,error:"外部連携でGitHubとの連携を確認してください。"}];
  await page.route("**/api/tasks/github-reviews/task",route=>{
    const {status,error}=invalid.shift()!;
    return route.fulfill({status,json:{error}});
  });
  await page.goto("/app#todo");
  const dialog=await openHayate(page,false);
  const field=dialog.getByRole("textbox");
  const ask=async()=>{
    await field.fill("レビュー待ちのPRを見せて");
    await field.press("Control+Enter");
    await confirmAsk(dialog);
  };
  await ask();
  const inbox=dialog.locator(".hayate-answer .review-inbox");
  await expect(inbox).toContainText("自分宛てのレビュー依頼はありません");
  await expect(inbox.locator(".review-pick")).toHaveCount(0);
  await ask();
  const confirm=async()=>{
    await inbox.locator(".review-pick").first().click();
    await dialog.locator(".hayate-task-confirm").getByRole("button",{name:"タスクを作成"}).click();
    await expect(dialog.locator(".hayate-task-confirm")).toHaveCount(0);
  };
  await confirm();
  await expect(page.locator(".taka-toast[role=alert]")).toContainText("レビュー依頼が変わりました");
  await expect(inbox.locator(".review-pick")).toHaveCount(1);
  await confirm();
  await expect(inbox.locator(".review-item")).toHaveCount(0);
  await expect(inbox.getByRole("link",{name:"外部連携を開く"})).toHaveAttribute("href","#integrations");
  await expect(inbox.getByRole("button")).toHaveCount(0);
  expect(invalid).toHaveLength(0);
});
