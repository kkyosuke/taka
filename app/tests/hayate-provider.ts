import { fetchUnconditional } from "./workflow";
import { expect, type Locator, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { localDatabase } from "../src/server/db/local.ts";
import { askBoard } from "../src/server/tasks/ask.ts";

export const call = (name: string, args: object) => ({functionCall:{name,args}});
function fixture(question: string, name: string) {
  switch (question) {
    case "こんにちは": case "こんにちは！": return {text:"こんにちは！" + name + "です。"};
    case "ありがとう": case "ありがとう！": return {text:"どういたしまして。"};
    case "タスクはどうやって作成できますか？":
    case "何ができるの？": return {text:"タスクを作成したり、検索したりできます。"};
    case "今日の判断待ち": case "今日の判断待ちは？": case "判断待ち":
    case "返事が必要なのは？": return call("aggregate_tasks",{group:"判断待ち"});
    case "AIの再開待ち": return call("aggregate_tasks",{group:question});
    case "止まっている仕事は？": return call("aggregate_tasks",{group:"AIの停滞"});
    case "朝のレポート": return call("aggregate_tasks",{by:"morning"});
    case "架空資料を探して": return call("search_tasks",{keyword:"架空資料"});
    case "スマホで検索したあと、一覧に戻っても検索条件を残してほしい":
      return call("propose_task", { title:"スマホの一覧で検索条件を保持", description:"スマホで検索結果を開いたあと、一覧に戻っても同じ条件で結果を確認できるようにする。" });
    case "来週の案内を準備したい":
      return call("propose_task", { title:"来週の案内を準備", description:"来週使う案内を用意する。" });
    default: return call("propose_task",{title:question, description:question + "。"});
  }
}

// Test-only transport. Exercise the real tool loop and the local test board,
// without adding a mock or a provider key to Next's runtime.
export async function stubHayate(
  page: Page,
  respond: (question:string,name:string)=>object = fixture,
  inspectQuery?: (query: unknown) => void,
) {
  const sent: Array<{question:string; boardId:string; conversationId:string; history?: {question:string; answer:string}[];
    summary?:string; focus?:string; screen?:string; projectId?:string}> = [];
  await page.route("**/api/tasks/board", async route => {
    const response = await fetchUnconditional(route);
    await route.fulfill({ response, json: { ...await response.json(), hayateUsesGemini:true } });
  });
  await page.route("**/api/tasks/ask", async route => {
    const input = route.request().postDataJSON();
    sent.push(input);
    // Next may still be committing a board refresh while the local provider reserves a turn.
    const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite", { timeout: 5000 });
    try {
      const board = sqlite.prepare("SELECT owner_id FROM board WHERE id=?").get(input.boardId)!;
      const result = await askBoard(localDatabase(sqlite), {userId:String(board.owner_id), boardId:input.boardId}, input, {
        TAKA_STAGE:"dev", INTAKE_GATEWAY:"taka-intake-dev", GEMINI_API_KEY:"test",
        AI_LIMIT:{limit:async()=>({success:true})},
        AI:{gateway:()=>({run:async ({query})=>{
          inspectQuery?.(query);
          const {contents}=query as {contents:{parts:{text:string}[]}[]};
          const {name}=JSON.parse(contents[0].parts[0].text);
          const last = contents.at(-1)!.parts[0];
          const question = last.text && JSON.parse(last.text).question;
          const part = "functionResponse" in last
            ? { text: "タスクの状況を確認しました。" }
            : typeof question === "string" ? respond(question, name) : { text: "通知についての相談を継続中" };
          return Response.json({candidates:[{finishReason:"STOP",content:{parts:[part]}}]});
        }})},
      });
      await route.fulfill({json:result});
    } finally { sqlite.close(); }
  });
  return sent;
}

// Wait for the response triggered by the composer; there is no second send action.
export async function confirmAsk(dialog: Locator) {
  await expect(dialog.locator(".hayate-thinking")).toHaveCount(0);
}
