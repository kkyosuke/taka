import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { askBoard } from "../../src/server/tasks/ask.ts";
import { resolveActor } from "../../src/server/tasks/identity.ts";
import { linkedChatTools, selectHayateTools } from "../../src/server/tasks/hayate-tools.ts";
import { githubReviews, reviewAction } from "../../src/server/tasks/github-reviews.ts";
import { addGithub, beginGithub, disconnectGithub, finishGithub, githubConfig } from "../../src/server/integrations/github.ts";
import type { GatewayRun } from "../../src/server/intake-runner/gemini-gateway.ts";

const config = githubConfig({
  BETTER_AUTH_URL: "https://taka.example.org", BETTER_AUTH_SECRET: "local".repeat(10),
  TAKA_GITHUB_CLIENT_ID: "demo-client", TAKA_GITHUB_CLIENT_SECRET: "example".repeat(4), TAKA_GITHUB_APP_SLUG: "demo",
})!;
const pr = {
  id:"PR_example", number:12, title:"非公開の修正", state:"OPEN", repository:{nameWithOwner:"bookclub/reader"},
  reviewRequests:{nodes:[{requestedReviewer:{databaseId:42}}]},
};
const name = "list_github_reviews";
const session = { userId:"a", sessionId:"s" };
async function fixture(t:TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('a','a@example.test'),('b','b@example.test')");
  migrateDomain(sql);
  const db = localDatabase(sql);
  const actor = await resolveActor(db, null, async () => "a");
  const other = await resolveActor(db, null, async () => "b");
  async function connect() {
    await addGithub(db, "a");
    const url = new URL((await beginGithub(db, config, session))!);
    url.searchParams.set("code", "sample");
    assert.equal(await finishGithub(db, config, session, url.searchParams, async input =>
      Response.json(String(input).endsWith("/user") ? { id:42, login:"aozora" } : {access_token:"linked-token"})), "connected");
  }
  const requests: {query:string; variables: Record<string,string>}[] = [];
  const send: typeof fetch = async (url, init) => {
    assert.equal(String(url),"https://api.github.com/graphql");
    assert.equal(init?.redirect, "manual");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer linked-token");
    const payload = JSON.parse(String(init?.body));
    requests.push(payload);
    if (payload.variables.id) return Response.json({ data:{ node:pr } });
    return Response.json({ data:{ search:{
      pageInfo:{ endCursor:"next1", hasNextPage:true },
      nodes:[pr, { ...pr, id:"team", reviewRequests:{nodes:[{requestedReviewer:{}}]} },
        { ...pr, id:"other", reviewRequests:{nodes:[{requestedReviewer:{databaseId:13}}]} },
        { ...pr, id:"old", state:"CLOSED" }],
    } } });
  };
  const source = { config, send };
  const seen: string[] = [];
  async function ask(part:object, owner = actor, settings = source, tools?: ReturnType<typeof selectHayateTools>) {
    const run: GatewayRun = async ({query}) => {
      seen.push(JSON.stringify(query));
      return Response.json({ candidates:[{finishReason:"STOP",content:{parts:[part]}}] });
    };
    return askBoard(db, owner, { question:"レビュー待ちのPRを見せて", boardId:owner.boardId, consent:true },
      {TAKA_STAGE:"dev",INTAKE_GATEWAY:"taka-intake-dev",GEMINI_API_KEY:"test",AI_LIMIT:{limit:async()=>({success:true})},AI:{gateway:()=>({run})}},
      undefined, tools, settings);
  }
  const input = {boardId:actor.boardId, id:pr.id,title:pr.title, url:"https://github.com/bookclub/reader/pull/12"};
  return {db,actor,other,sql,connect,source,requests,ask,seen,input};
}

test("未追加・追加のみ・別人・失効・解除後は定義も実行権限もなく、連携中も一覧をモデルへ返さない", async t => {
  const {db,actor,other,connect,requests,ask,seen,source,input} = await fixture(t);
  const list = { functionCall:{name} };
  assert.equal(selectHayateTools([name]).allows(name),false);
  await assert.rejects(ask(list), {status:502});
  await addGithub(db, "a");
  await assert.rejects(ask(list), {status:502});
  await assert.rejects(reviewAction(db, actor, input, "task", source), {status:403});
  await connect();
  await assert.rejects(ask(list,other), {status:502});
  assert.ok(seen.every(q=>!q.includes(name)));
  await ask({text:"こんにちは"});
  assert.ok(seen.at(-1)?.includes(name));
  await assert.rejects(ask({functionCall:{name,args:{url:"https://example.test"}}}),{status:502});
  assert.equal(requests.length,0);
  const result = await ask(list);
  assert.ok("items" in result && result.items);
  assert.deepEqual(result.items.map(p=>p.id), [pr.id]);
  assert.equal(result.items[0].url,input.url);
  assert.equal(result.next,"next1");
  assert.equal(seen.length,6);
  assert.doesNotMatch(seen.join(""), /bookclub|非公開|linked-token|aozora/);
  assert.match(requests[0].query, /is:pr is:open user-review-requested:@me/);
  assert.doesNotMatch(requests[0].query,/\b(body|files|comments|diff)\b/);
  assert.deepEqual(await ask({functionCall:{name,args:{position:1}}}),{tool:name,position:1});
  assert.equal(requests.length,1);
  await disconnectGithub(db,"a");
  await assert.rejects(ask(list),{status:502});
  await assert.rejects(reviewAction(db, actor, input, "task", source),{status:403});
  assert.equal(requests.length,1);
  assert.equal(seen.at(-1)?.includes(name),false);
  await connect();
  const failed = await ask(list,actor,{config,send:async()=>new Response(null,{status:401})});
  assert.ok("reconnect" in failed && failed.reconnect);
  await assert.rejects(ask(list),{status:502});
  assert.equal(seen.at(-1)?.includes(name),false);
});

test("レビューを本人のプロジェクトに一度だけ登録し、再取得でも元のタスクを案内", async t => {
  const {db,actor,sql,other,connect,source,input,requests}=await fixture(t);
  await connect();
  await reviewAction(db,actor,{boardId:actor.boardId,after:"cursor-2"},undefined,source);
  assert.deepEqual(requests[0].variables, {after:"cursor-2"});
  assert.equal(sql.prepare("SELECT * FROM task").get(),undefined);
  sql.prepare("INSERT INTO project(id,board_id,name,color,created_at) VALUES(?,?,'読書','#123456',0)").run("p",actor.boardId);
  sql.prepare("INSERT INTO project(id,board_id,name,color,created_at) VALUES(?,?,'別件','#123456',0)").run("q",other.boardId);
  const save = () => reviewAction(db,actor,{...input,projectId:"p"},"task",source);
  await assert.rejects(reviewAction(db,actor,{...input,projectId:"q"},"task",source),{status:403});
  const [one,two] = await Promise.all([save(),save()]);
  assert.deepEqual(one,two);
  assert.equal(sql.prepare("SELECT count(*) n FROM task").get()?.n,1);
  const saved=sql.prepare("SELECT * FROM task").get()!;
  assert.equal(saved.project_id,"p");
  assert.equal(saved.assigned_agent_id,null);
  assert.equal(saved.intake,0);
  assert.ok(String(saved.description).includes(input.url));
  assert.ok(String(saved.title).includes(pr.title));
  sql.exec("UPDATE task SET title='編集済み'");
  assert.deepEqual(await save(),one);
  const rows=await githubReviews(db,actor,source);
  assert.equal(rows.items[0].taskId,saved.id);
  assert.equal(sql.prepare("SELECT title FROM task").get()?.title, "編集済み");
});

test("認可・本人のレビュー依頼・選択時のPRを作成直前に再確認し、外部障害や解除と競合しても作成しない", async t => {
  const {db,actor,other,sql,connect,source,input,requests}=await fixture(t);
  await connect();
  await assert.rejects(reviewAction(db,actor,input,"task",{config:null}),{status:403});
  await assert.rejects(reviewAction(db,other,input,"task",source),{status:403});
  await assert.rejects(reviewAction(db,actor,{...input,boardId:other.boardId},"task",source),{status:403});
  await assert.rejects(reviewAction(db,{agentId:"m",boardId:actor.boardId},input,"task",source),{status:403});
  await assert.rejects(reviewAction(db,actor,{...input,autoAssign:true},"task",source),{status:400});
  assert.equal(requests.length,0);
  for(const node of [null,{...pr,state:"MERGED"},{...pr,id:"other"},{...pr,title:"変更済み"},
    {...pr,repository:{nameWithOwner:"another/repo"}},{...pr,reviewRequests:{nodes:[]}}]) {
    await assert.rejects(reviewAction(db,actor,input,"task",{config,send:async()=>Response.json({data:{node}})}),{status:409});
  }
  await assert.rejects(githubReviews(db,actor,{config,send:async()=>Response.json({errors:[{message:"private"}]})}),{status:503});
  await assert.rejects(githubReviews(db,actor,{config,send:async (...args)=>{
    await disconnectGithub(db,"a");
    return source.send(...args);
  }}),{status:403});
  await connect();
  await assert.rejects(reviewAction(db,actor,input,"task",{config,send:async()=>{
    await disconnectGithub(db,"a");
    return Response.json({data:{node:pr}});
  }}),{status:403});
  assert.equal(sql.prepare("SELECT * FROM task").get(),undefined);
});

test("以前のツール構成や任意のプロファイルから本人の連携条件を引き継がない", async t => {
  const {db,actor,other,connect,source,ask,seen,requests} = await fixture(t);
  await connect();
  const linked = await linkedChatTools(db, "a", source);
  assert.ok(linked?.allows(name));
  const list = {functionCall:{name}};
  await assert.rejects(ask(list,other,source,linked), {status:502});
  await assert.rejects(ask(list,actor,source,selectHayateTools(["search_tasks"])), {status:502});
  await disconnectGithub(db,"a");
  await assert.rejects(ask(list,actor,source,linked), {status:502});
  assert.ok(seen.every(q => !q.includes(name)));
  assert.equal(requests.length,0);
});
