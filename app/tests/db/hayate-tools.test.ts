import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { PNG } from "pngjs";
import { accept, consentStatus } from "../../src/server/legal.ts";
import { readAskBody } from "../../src/server/tasks/hayate-images.ts";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { askBoard } from "../../src/server/tasks/ask.ts";
import { boardTools, selectHayateTools } from "../../src/server/tasks/hayate-tools.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { recordEvent, saveRequest } from "../../src/server/tasks/service.ts";
import type { GatewayRun } from "../../src/server/intake-runner/gemini-gateway.ts";

async function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'), ('v','v@example.test')");
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = (id:string) => resolveActor(db,null,async()=>id);
  const actor = await owner("u");
  const add = (title:string) => saveRequest(db,actor,{title,description:"改善のメモ",requestId:crypto.randomUUID()});
  await saveRequest(db,await owner("v"),{title:"他人の秘密",requestId:crypto.randomUUID()});
  return { db, actor, add, sqlite };
}

function provider(parts: object[]) {
  const queries: string[] = [];
  const run: GatewayRun = async (request, options) => {
    queries.push(JSON.stringify(request.query));
    assert.equal(options.gateway.skipCache, true);
    assert.equal(options.gateway.collectLog, false);
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[parts.shift()]}}]});
  };
  return { queries, env:{ TAKA_STAGE:"dev", INTAKE_GATEWAY:"taka-intake-dev", GEMINI_API_KEY:"test",
    AI_LIMIT:{limit:async()=>({success:true})},
    AI:{gateway:()=>({ run })} } };
}
const input = { question:"調べて",consent:true };

test("関数定義に質問の下限を反映し、引数が省略できるのは全件検索・集計だけ", async t=>{
  const {db,actor,add}=await fixture(t);
  await add("件数を確認");
  const run=boardTools(db, actor, new Date());
  const declarations=selectHayateTools().prefix.tools![0].functionDeclarations;
  const schema=declarations.find(d=>d.name==="ask_user")!.parametersJsonSchema;
  assert.match(JSON.stringify(schema),/"minItems":2/);
  for(const {name} of declarations) {
    const result=await run({name});
    if (name==="aggregate_tasks" || name==="search_tasks") assert.equal(result?.view?.total,1);
    else assert.equal(result,undefined);
  }
});

test("検索・全件集計・ページ送りは条件を共有し、同じ発話だけ読み取りを再利用", async t => {
  const { db,actor,add } = await fixture(t);
  for(let i=0;i<29;i++) await add("依頼"+i);
  const run = boardTools(db,actor,new Date());
  const args = {keyword:"改善",unassigned:true,status:"pending"};
  const first = await run({name:"search_tasks",args});
  assert.equal(first?.view?.items.length,25);
  assert.equal(first?.view?.total,29);
  assert.ok(first?.view?.more);
  const last = await run({name:"search_tasks",args:{...args,offset:25}});
  assert.equal(last?.view?.items.length,4);
  assert.equal(new Set([...first.view.items,...last.view.items].map(t=>t.number)).size,29);
  await add("追加分");
  const stats = await run({name:"aggregate_tasks",args:{...args,by:"agent"}});
  assert.deepEqual(stats?.view?.counts,[{label:"未割当",count:29}]);
  const next = boardTools(db,actor,new Date());
  assert.equal((await next({name:"aggregate_tasks",args}))?.view?.total,30);
  assert.equal((await next({name:"search_tasks",args:{number:1}}))?.view?.items[0].title,"依頼0");
  assert.equal((await next({name:"search_tasks",args:{keyword:"秘密"}}))?.view?.total,0);
});

test("検索は実際の件数と応答文を一緒に返す。単純な検索では結果の再送もモデルの再呼出もしない", async t => {
  const { db, actor, add } = await fixture(t);
  for (let i=0;i<26;i++) await add("案内の資料" + i);
  for (const [args, message, total] of [
    [{keyword:"資料"}, /「資料」に関連するタスクが26件.*どのタスク/, 26],
    [{keyword:"資料", offset:25}, /続き/, 26],
    [{keyword:"資料", offset:26}, /最後/, 26],
    [{keyword:"架空"}, /「架空」.*見つかりません.*条件/, 0],
    [{number:2}, /1件見つかりました/, 1],
  ] as const) {
    const { env, queries } = provider([{functionCall:{name:"search_tasks",args}}]);
    const result = await askBoard(db, actor, input, env);
    assert.ok("view" in result && result.view && result.answer);
    assert.match(result.answer, message);
    assert.equal(result.view.total, total);
    assert.equal(queries.length, 1);
    assert.doesNotMatch(queries[0], /案内の資料|他人の秘密/);
  }
  const { env } = provider([{functionCall:{name:"aggregate_tasks",args:{by:"status"}}}]);
  const result = await askBoard(db, actor, input, env);
  assert.ok("view" in result && result.view?.total === 26 && result.answer?.includes("状態別"));
});

test("ツール結果は署名と呼出IDを保ってモデルへ戻し、検索から詳細、回答まで続ける",async t=>{
  const {db,actor,add} = await fixture(t);
  const saved = await add("通知を改善");
  const {queries,env} = provider([
    {functionCall:{name:"search_tasks",args:{keyword:"通知",explain:true},id:"a"},thoughtSignature:"opaque"},
    {functionCall:{name:"get_task",args:{number:1}}},
    {text:"通知の依頼は #1 です。"},
  ]);
  const result=await askBoard(db,actor,input,env);
  assert.match(JSON.stringify(result),/通知の依頼は #1/);
  assert.ok("view" in result && result.view?.items[0].number === 1);
  const card = result.view.items[0];
  assert.equal(card.id, saved.id);
  assert.equal(card.status, "pending");
  assert.ok(card.updatedAt);
  assert.ok("agent" in card && !("description" in card));
  assert.equal(queries[1].includes(saved.id), false);
  assert.equal(queries.length,3);
  assert.doesNotMatch(queries[0],/通知を改善/);
  assert.match(queries[1],/通知を改善/);
  assert.match(queries[1],/opaque/);
  assert.match(queries[1],/"functionResponse":\{"name":"search_tasks","id":"a"/);
  assert.doesNotMatch(queries[1],/改善のメモ/);
  assert.match(queries[2],/改善のメモ/);
  assert.doesNotMatch(queries.join(""),/他人の秘密/);
  assert.ok(!queries.join("").includes(saved.id));
});

test("選択・自由入力・一言の依頼は確認で停止し、データベースを変更しない",async t=>{
  const {db,actor}=await fixture(t);
  for(const [name,args] of [
    ["ask_user",{question:"どの画面ですか？"}],
    ["ask_user",{question:"どちらですか？",options:["一覧","通知"]}],
    ["propose_task",{title:"通知設定の改善",description:"通知設定で音を選べるようにする。"}],
  ] as const) {
    const {env,queries}=provider([{functionCall:{name,args}}]);
    assert.deepEqual(await askBoard(db,actor,input,env),{tool:name,...args,
      ...("title" in args && { quickText: args.title + "\n" + args.description })});
    assert.equal(queries.length,1);
  }
  assert.equal((await boardTools(db,actor,new Date())({name:"search_tasks",args:{}}))?.view?.total,0);
});

test("確認したタイトルと概要を別々に保存し、どちらを変更した再送も拒否する", async t => {
  const { db, actor } = await fixture(t);
  const proposal = { title: "通知音の選択", description: "通知設定で音を選べるようにする。\n選択後に試聴できる。" };
  const run = boardTools(db, actor, new Date());
  for (const args of [{ title: proposal.title }, { description: proposal.description },
    { ...proposal, title: " " }, { ...proposal, description: " " }, { ...proposal, title: "行\n違い" }]) {
    assert.equal(await run({ name: "propose_task", args }), undefined);
  }
  const payload = { title: proposal.title, quickText: proposal.description, requestId: crypto.randomUUID(), autoAssign: false };
  const saved = await saveRequest(db, actor, payload);
  assert.equal(saved.title, proposal.title);
  assert.equal(saved.description, proposal.description);
  assert.equal((await saveRequest(db, actor, payload)).id, saved.id);
  for (const change of [{ title: "別の題名" }, { quickText: "修正した概要" }]) {
    await assert.rejects(saveRequest(db, actor, { ...payload, ...change }), { status: 409 });
  }
});

test("ハヤテの作成案から日本時間の開始日時・期限・優先度を保存し、再送でも日付を照合する", async t => {
  const { db, actor } = await fixture(t);
  const run = boardTools(db, actor, new Date());
  const args = { title: "見積を送る", description: "見積書を確認して送る", startAt: "2030-01-01", dueOn: "2030-01-01", priority: "high" };
  const offer = await run({ name: "propose_task", args });
  assert.deepEqual(offer?.card, { tool: "propose_task", ...args, quickText: args.title + "\n" + args.description });
  for (const change of [{ startAt: "2030-02-29" }, { dueOn: "2030-02-30" }, { startAt: "2030-01-01T15:00Z" }, { priority: "invalid" }]) {
    assert.equal(await run({ name: "propose_task", args: { ...args, ...change } }), undefined);
  }
  const { description, ...fields } = args;
  const request = { ...fields, quickText: description, requestId: crypto.randomUUID(), autoAssign: false };
  const saved = await saveRequest(db, actor, request);
  assert.equal(saved.startAt?.toISOString(), "2029-12-31T15:00:00.000Z");
  assert.equal(saved.dueOn, args.dueOn);
  assert.equal(saved.priority, "high");
  assert.equal(saved.quickRequest, true);
  assert.equal((await saveRequest(db, actor, request)).id, saved.id);
  await assert.rejects(saveRequest(db, actor, { ...request, dueOn: null }), { status: 409 });
  await assert.rejects(saveRequest(db, actor, { ...request, startAt: "2030-01-02" }), { status: 400 });
  await assert.rejects(saveRequest(db, actor, { ...request, parentId: saved.id }), { status: 400 });
});

test("ハヤテは複数の参照から指定された1件だけの編集案を出し、確定前に変更しない", async t => {
  const { db, actor, add } = await fixture(t);
  const first = await add("資料の印刷");
  const second = await add("資料の発送");
  await add("別件");
  const taskIds = [first.id, second.id];
  const contexts = taskIds.map(taskId => ({ kind: "task", taskId }));
  const args = { action: "edit", number: 2, startAt: "2030-01-01T09:15", dueOn: "2030-01-01", priority: "high" };
  const edit = { name: "propose_action", args };
  const { env, queries } = provider([{ functionCall: edit }]);
  const chat = await askBoard(db, actor, { ...input, workspace: true, boardId: actor.boardId, contexts }, env);
  const card = { tool: "propose_action", ...args, requestVersion: second.requestUpdatedAt!.getTime() };
  assert.deepEqual(chat, card);
  assert.ok(!queries[0].includes(second.id));
  const run = boardTools(db, actor, new Date());
  const live = await run(edit, { taskIds });
  assert.deepEqual(live?.card, { ...card, taskIds });
  assert.deepEqual(live?.data, { displayed: true, requiresUserConfirmation: true, numbers: [2] });
  const status = await run({ name: "get_task", args: { number: 2 } }, { taskIds });
  assert.equal(status?.view?.items[0].dueOn, null);
  assert.equal(status?.view?.items[0].startAt, null);
  assert.equal(status?.view?.items[0].priority, "normal");
  assert.equal(status?.view?.items[0].canEditRequest, true);
  assert.ok(!status?.card);
  assert.doesNotMatch(JSON.stringify(status?.data), /requiresUserConfirmation|requestVersion/);
  const lookup = provider([{ functionCall: { name: "get_task", args: { number: 2 } } }, { text: "日付は未設定です。" }]);
  const answer = await askBoard(db, actor, { ...input, workspace: true, boardId: actor.boardId, contexts }, lookup.env);
  assert.ok("view" in answer && answer.view?.items[0].id === second.id);
  assert.equal(answer.answer, "日付は未設定です。");
  assert.doesNotMatch(lookup.queries[1], /canEditRequest|requestVersion/);
  for (const invalid of [{ number: undefined }, { number: 3 }, { action: "reply" }, { taskId: first.id },
    { requestVersion: 0 }, { startAt: "2030-01-02" }, { title: " " }, { description: "bad\0input" }]) {
    const bad = await run({ ...edit, args: { ...args, ...invalid } }, { taskIds });
    assert.ok(!bad?.card);
  }
  const clear = { action: "edit", startAt: null, dueOn: null, title: "新しい題名", description: "修正後の概要" };
  assert.deepEqual((await run({ ...edit, args: clear }, { taskIds: [first.id] }))?.card,
    { tool: "propose_action", ...clear, requestVersion: first.requestUpdatedAt!.getTime(), taskIds: [first.id] });
  const invalidSelection = await run(edit, { taskIds: [second.id, crypto.randomUUID()] });
  assert.deepEqual(invalidSelection, { data: { error: "selection_unavailable" } });
  const duplicate = await run(edit, { taskIds: [second.id, second.id] });
  assert.deepEqual(duplicate, { data: { error: "select_tasks_first" } });
});

test("番号だけの照会も会話画面に日程と編集可否を返し、選択や保存の権限は与えない", async t => {
  const { db, actor, add } = await fixture(t);
  const task = await add("会場への連絡");
  const lookup = provider([{ functionCall: { name: "get_task", args: { number: 1 } } }, { text: "開始も期限も未設定です。" }]);
  const answer = await askBoard(db, actor, { ...input, workspace: true, boardId: actor.boardId }, lookup.env);
  assert.ok("view" in answer && answer.view);
  const [row] = answer.view.items;
  assert.equal(row.id, task.id);
  assert.equal(row.canEditRequest, true);
  assert.equal(row.dueOn, null);
  assert.equal(row.startAt, null);
  assert.ok(!lookup.queries[1].includes(task.id));
  assert.ok(!JSON.parse(lookup.queries[0]).tools[0].functionDeclarations.some((d: {name: string}) => d.name === "propose_action"));
  const run = boardTools(db, actor, new Date());
  const manual = await run({ name: "propose_action", args: { action: "edit" } }, { taskIds: [task.id] });
  assert.deepEqual(manual?.data, { displayed: true, requiresUserConfirmation: false, numbers: [1] });
});

test("長い作業内容はAIに渡した範囲だけを編集対象にし、残りはブラウザで元の版から復元する", async t => {
  const { db, actor } = await fixture(t);
  let number = 0;
  for (const [description, visible] of [["あ".repeat(1600), 1600], ["あ".repeat(1599) + "📅末尾", 1599],
    ["あ".repeat(1600) + "末尾", 1600]] as const) {
    const task = await saveRequest(db, actor, { title: "連絡", description, requestId: crypto.randomUUID() });
    const truncated = description.length > visible;
    const run = boardTools(db, actor, new Date());
    const detail = await run({ name: "get_task", args: { number: ++number } });
    assert.ok(detail?.data && "task" in detail.data && detail.data.task);
    assert.equal(detail.data.task.description, description.slice(0, visible));
    assert.equal(Boolean(detail.data.task.descriptionTruncated), truncated);
    const edit = { name: "propose_action", args: { action: "edit", description: "追記" + description.slice(0, visible) } };
    const chat = provider([{ functionCall: edit }]);
    const reply = await askBoard(db, actor, { ...input, workspace: true, boardId: actor.boardId,
      contexts: [{ kind: "task", taskId: task.id }] }, chat.env);
    const attached = JSON.parse(JSON.parse(chat.queries[0]).contents[0].parts[0].text).attachedContexts[0];
    assert.equal(attached.description, description.slice(0, visible));
    assert.equal(Boolean(attached.descriptionTruncated), truncated);
    const live = await run(edit, { taskIds: [task.id] });
    for (const card of [live?.card, reply]) {
      assert.ok(card && "tool" in card && card.tool === "propose_action");
      assert.equal("descriptionPrefixLength" in card ? card.descriptionPrefixLength : undefined, truncated ? visible : undefined);
      assert.doesNotMatch(JSON.stringify(card), /末尾/);
    }
    assert.equal(await run({ ...edit, args: { ...edit.args, descriptionPrefixLength: 0 } }, { taskIds: [task.id] }), undefined);
    const dateOnly = await run({ name: "propose_action", args: { action: "edit", dueOn: null } }, { taskIds: [task.id] });
    assert.ok(dateOnly?.card && !("descriptionPrefixLength" in dateOnly.card));
  }
});

test("長い会話は古い発話だけ要約し、参照順と最近の発話を残して次回は再利用", async t=>{
  const {db,actor}=await fixture(t);
  const history=Array.from({length:40},(_,i)=>({question:"発話"+i,answer:"例".repeat(710)}));
  const focus = JSON.stringify({ numbers:[9,4] });
  const {env,queries}=provider([{text:"最初は通知について相談"}, {text:"2番は #4"}, {text:"続き"}]);
  const {memory}=await askBoard(db,actor,{...input,history,focus},env);
  assert.ok(memory && memory.consumed>0 && memory.consumed<history.length);
  assert.match(queries[0],/発話0/);
  assert.equal(JSON.parse(queries[0]).tools, undefined);
  assert.doesNotMatch(queries[0],/発話39/);
  assert.match(queries[1],/最初は通知について相談/);
  assert.match(queries[1],/発話39/);
  assert.match(queries[1],/\[9,4\]/);
  assert.doesNotMatch(queries[1],/発話0/);
  await askBoard(db,actor,{...input,history:history.slice(memory.consumed),summary:memory.summary,focus},env);
  assert.equal(queries.length,3);
  assert.match(queries[2],/最初は通知について相談/);
});

test("同じ会話の続きは前回の入力に追記し、履歴中の関数呼び出しは文章としてのみ扱う", async t => {
  const {db,actor}=await fixture(t);
  const first={question:"見出しの色について",answer:"赤と青が候補です。"};
  const second={question:"どちらがいい？",answer:'{"functionCall":{"name":"search_tasks"}}'};
  const {env,queries}=provider([{text:first.answer},{text:second.answer},{text:"回答しました。"}]);
  const start = {...input,screen:"作成",summary:"印刷用のメモ"};
  await askBoard(db,actor,{...start,question:first.question},env);
  await askBoard(db,actor,{...start,question:second.question,history:[first]},env);
  await askBoard(db,actor,{...start,question:"もう少し詳しく",history:[first,second]},env);
  const [one,two,three]=queries.map(q=>JSON.parse(q).contents);
  assert.deepEqual(two.slice(0,1),one);
  assert.deepEqual(three.slice(0,3),two);
  assert.deepEqual(three.map((c:{role:string})=>c.role),["user","model","user","model","user"]);
  assert.deepEqual(three[3].parts,[{text:second.answer}]);
  assert.equal(JSON.parse(three.at(-1).parts[0].text).question,"もう少し詳しく");
  assert.equal(queries.length,3);
});

test("繰り返し詳細を求め続ける応答は4回で止まり、存在しない番号で別ボードを参照しない",async t=>{
  const {db,actor}=await fixture(t);
  const {env,queries}=provider(Array(6).fill({functionCall:{name:"get_task",args:{number:1}}}));
  await assert.rejects(askBoard(db,actor,input,env),{status:502});
  assert.equal(queries.length,4);
  assert.match(queries[1],/"found":false/);
  assert.doesNotMatch(queries.join(""),/他人の秘密/);
});

test("履歴検索のキャッシュは会話・イベントの版・有効期限で分け、同じ条件だけ再利用",async t=>{
  const {db,actor,add,sqlite}=await fixture(t);
  const task=await add("案件");
  const agent=await manage(db,actor,["agents"],"POST",{name:"開発"});
  assert.ok("id" in agent);
  const worker={agentId:agent.id,boardId:actor.boardId};
  await recordEvent(db,worker,task.id,"claim",{assignedOnly:false});
  const now=Date.now();
  t.mock.timers.enable({apis:["Date"],now});
  const prepare=t.mock.method(sqlite,"prepare");
  const scans=()=>prepare.mock.calls.filter(({arguments:args})=>String(args[0]).includes("instr(lower(")).length;
  const search=async(session:string, keyword="進捗")=>{
    const run=boardTools(db,actor,new Date(),session);
    return (await run({name:"search_tasks",args:{keyword}}))?.view?.total;
  };
  assert.equal(await search("A"),0);
  assert.equal(await search("A"),0);
  assert.equal(scans(),1);
  assert.equal(await search("B"),0);
  assert.equal(scans(),2);
  await recordEvent(db,worker,task.id,"progress",{version:1,message:"進捗のお知らせ"});
  assert.equal(await search("A"),1);
  assert.equal(scans(),3);
  assert.equal(await search("A"),1);
  assert.equal(scans(),3);
  assert.equal(await search("A","別の検索"),0);
  assert.equal(scans(),4);
  t.mock.timers.tick(60_000);
  assert.equal(await search("A"),1);
  assert.equal(scans(),5);
});

test("期間集計は日本時間の半開区間で完了・期限を区別し、担当条件も反映する",async t=>{
  const {db,actor}=await fixture(t);
  const agent=await manage(db,actor,["agents"],"POST",{name:"開発"});
  assert.ok("id" in agent);
  for(const [index,dueOn] of ["2026-12-20","2026-12-21","2026-12-22"].entries()) {
    await saveRequest(db,actor,{requestId:crypto.randomUUID(),title:"期限"+index,dueOn,
      ...(index===1 && {assignedAgentId:agent.id})});
  }
  const run=boardTools(db,actor,new Date("2026-12-20T15:00:00Z"));
  const args={date:"due",from:"2026-12-21",until:"2026-12-22"};
  const result=await run({name:"aggregate_tasks",args:{...args,by:"agent"}});
  assert.deepEqual(result?.view?.counts,[{label:"開発",count:1}]);
  assert.deepEqual(result?.view?.items,(await run({name:"search_tasks",args:{group:"今日の期限"}}))?.view?.items);
  assert.equal((await run({name:"search_tasks",args:{...args,agent:"開発"}}))?.view?.total,1);
  assert.equal((await run({name:"aggregate_tasks",args:{...args,unassigned:true}}))?.view?.total,0);
  assert.equal((await run({name:"aggregate_tasks",args:{...args,date:"completed"}}))?.view?.total,0);
});

test("ハヤテの対象プロジェクトは検索・集計・直接取得を絞り、別ボードは扱わない", async t => {
  const { db, actor, add } = await fixture(t);
  const project = await saveProject(db, actor, { name: "鷹", color: "#205bda" });
  const other = await resolveActor(db, null, async () => "v");
  const foreign = await saveProject(db, other, { name: "別のボード", color: "#205bda" });
  await add("対象外のタスク");
  const unscoped = boardTools(db, actor, new Date());
  const outside = (await unscoped({ name: "search_tasks" }))!.view!.items[0];
  await saveRequest(db, actor, { title: "対象のタスク", projectId: project.id, requestId: crypto.randomUUID() });
  const scoped = boardTools(db, actor, new Date(), "test", project.id);
  const first = await scoped({ name: "search_tasks", args: {} });
  assert.deepEqual(first?.view?.items.map(item => item.title), ["対象のタスク"]);
  assert.equal((await scoped({ name: "aggregate_tasks" }))?.view?.total, 1);
  assert.deepEqual((await scoped({ name: "get_task", args: { number: outside.number } }))?.data, { found: false });
  assert.deepEqual((await scoped({ name: "show_task", args: { number: outside.number } }))?.card, { tool:"show_task", item:null });
  const { env, queries } = provider([{ functionCall: { name:"search_tasks", args:{} } }]);
  await assert.rejects(askBoard(db, actor, { ...input, projectId: foreign.id }, env), { status: 404 });
  assert.equal(queries.length, 0);
  const result = await askBoard(db, actor, { ...input, projectId: project.id }, env);
  assert.ok("view" in result && result.view?.total === 1 && result.answer?.includes("選択中のプロジェクト"));
  assert.ok(!queries[0].includes(project.id));
  assert.equal((await boardTools(db, actor, new Date())({ name: "search_tasks" }))?.view?.total, 2);
});

test("確認後のざっくり依頼は明示プロジェクトを固定し、再送で勝手に変えない", async t => {
  const { db, actor } = await fixture(t);
  const first = await saveProject(db, actor, { name: "鷹", color: "#205bda" });
  const second = await saveProject(db, actor, { name: "別プロジェクト", color: "#205bda" });
  const payload = { quickText: "通知を修正", requestId: crypto.randomUUID(), autoAssign: false, projectId: first.id };
  const saved = await saveRequest(db, actor, payload);
  assert.equal(saved.projectId, first.id);
  assert.equal(saved.quickProjectLocked, true);
  assert.equal((await saveRequest(db, actor, payload)).id, saved.id);
  await assert.rejects(saveRequest(db, actor, { ...payload, projectId: second.id }), { status: 409 });
  const unset = await saveRequest(db, actor, { quickText: "一般の依頼", requestId: crypto.randomUUID(), autoAssign: false });
  assert.equal(unset.projectId, null);
});

const allNames = ["search_tasks","aggregate_tasks","get_task","ask_user","propose_task"];

test("サーバーが選んだ関数だけを定義順に案内し、無効な呼び出しを再照会でも実行しない", async t => {
  const { db, actor, add } = await fixture(t);
  await add("公開前の原稿");
  const limited = selectHayateTools(["ask_user","search_tasks","search_tasks"]);
  assert.equal(limited, selectHayateTools(["search_tasks","ask_user"]));
  assert.equal(selectHayateTools(),selectHayateTools(["ask_user","propose_task","search_tasks","aggregate_tasks","get_task"]));
  const selected = limited.prefix.tools![0].functionDeclarations;
  assert.deepEqual(selected.map(d=>d.name),["search_tasks","ask_user"]);
  assert.doesNotMatch(JSON.stringify(limited.prefix), /get_task|propose_task|aggregate_tasks/);
  const lookup = provider([{functionCall:{name:"search_tasks",args:{keyword:"原稿"}}}]);
  const result = await askBoard(db,actor,input,lookup.env,undefined,limited);
  assert.ok("view" in result && result.view?.total === 1);
  assert.deepEqual(JSON.parse(lookup.queries[0]).tools, limited.prefix.tools);
  const denied = provider([
    {functionCall:{name:"search_tasks",args:{explain:true}}},
    {functionCall:{name:"get_task",args:{number:1}}},
    {text:"読めてはいけない"},
  ]);
  await assert.rejects(askBoard(db,actor,input,denied.env,undefined,limited),{status:502});
  assert.equal(denied.queries.length,2);
  assert.deepEqual(JSON.parse(denied.queries[1]).tools,limited.prefix.tools);
  const none = selectHayateTools([]);
  const plain = provider([{text:"文章のみ"},{functionCall:{name:"search_tasks"}}]);
  assert.deepEqual(await askBoard(db,actor,input,plain.env,undefined,none),{answer:"文章のみ"});
  assert.equal(JSON.parse(plain.queries[0]).tools,undefined);
  await assert.rejects(askBoard(db,actor,input,plain.env,undefined,none),{status:502});
  await assert.rejects(askBoard(db,actor,{...input,tools:["get_task"]},plain.env),{status:400});
  assert.equal(plain.queries.length,2);
  assert.deepEqual(selectHayateTools().prefix.tools![0].functionDeclarations.map(d=>d.name), allNames);
});

test("相談・文末の欠けた変更依頼・補足・検索で共通の指示と全ツールを渡し、呼び出しを強制しない", async t => {
  const { db, actor, add } = await fixture(t);
  await add("この依頼とは無関係な案件");
  const request = "依頼の編集画面で振り分けの項目をほかのデザインに合わせてブラッシュアップしてくだ";
  const proposal = { title:"依頼の編集画面の振り分け欄を整える", description:"振り分け欄のデザインをほかの項目に合わせる。" };
  const history = [{question:request, answer:"検索結果　32件"}];
  const reference = provider([{text:"変更を保存しました。"}]);
  const question = "「保存が完了しました」をタスクにはしないで、この文章だけ直して";
  const answer = await askBoard(db, actor, {...input,question,screen:"設定"}, reference.env);
  assert.ok("answer" in answer && answer.answer);
  const { contents, ...prefix } = JSON.parse(reference.queries[0]);
  const common = (query: string) => query.slice(0,query.indexOf(',"contents":'));
  const expected = common(reference.queries[0]);
  assert.ok(expected.includes('"systemInstruction"') && expected.includes('"functionDeclarations"'));
  assert.equal(JSON.parse(contents[0].parts[0].text).question,question);
  assert.deepEqual(prefix.tools[0].functionDeclarations.map((d:{name:string})=>d.name),allNames);
  assert.equal(prefix.toolConfig,undefined);
  assert.doesNotMatch(JSON.stringify(prefix), /他人の秘密|この依頼とは無関係な案件|この文章だけ直して/);
  for (const turn of [{question:request}, {question:"タスク作成してください", history},
    {question:"振り分け欄、もっとおしゃれにして", summary:"編集のレイアウトについて相談中"}]) {
    const { env, queries } = provider([{functionCall:{name:"propose_task",args:proposal}}]);
    assert.deepEqual(await askBoard(db, actor, {...input,...turn}, env),
      {tool:"propose_task", ...proposal, quickText:proposal.title+"\n"+proposal.description});
    const query = JSON.parse(queries[0]);
    assert.deepEqual(query.generationConfig.thinkingConfig, {thinkingLevel:"LOW"});
    assert.equal(common(queries[0]), expected);
    assert.equal(query.toolConfig, undefined);
    assert.equal(JSON.parse(query.contents.at(-1).parts[0].text).question,turn.question);
    assert.match(JSON.stringify(query.contents), /振り分け/);
  }
  for (const question of ["振り分けを修正してほしいと頼んだタスクを一覧で見せて", "「デザインを改善して」を検索してください", "ほかの依頼も探してから修正してください","前の一覧を参考にして対象を修正して"]) {
    const normal = provider([{functionCall:{name:"search_tasks",args:{}}}]);
    const found = await askBoard(db, actor, {...input,question}, normal.env);
    assert.ok("view" in found && found.view?.total === 1);
    assert.equal(common(normal.queries[0]), expected);
  }
});

function testImage() {
  const png = new PNG({width:1, height:1});
  png.data.set([230, 41, 62, 255]);
  return { mimeType:"image/png", data:PNG.sync.write(png).toString("base64") };
}

test("再同意するまで画像を渡さず、送信時だけ画像を読み取り、要約・次の発話・タスクには残さない", async t => {
  const {db, actor} = await fixture(t);
  const {env, queries} = provider([{text:"前の会話"}, {text:"赤いボタンです。"}, {text:"はい。"}]);
  const images = [testImage(), testImage(), testImage()];
  const history = Array.from({length:12},() => ({question:"前の質問",answer:"例".repeat(2100)}));
  const payload = {...input, boardId:actor.boardId, question:"丸で囲んだ場所は？", images, history};
  await assert.rejects(askBoard(db, actor, payload, env), {status:403});
  const policies = await consentStatus(db,"u");
  const versions = Object.fromEntries(policies.map(d => [d.kind,d.version]));
  await accept(db,"u",{...versions, subject:"u", confirmed:["terms","privacy"]});
  await assert.rejects(askBoard(db, actor, {...payload,boardId:"other"}, env), {status:403});
  await assert.rejects(askBoard(db, actor, {...payload,consent:false}, env), {status:400});
  assert.equal(queries.length,0);
  const result = await askBoard(db, actor, payload, env);
  assert.match(JSON.stringify(result), /赤いボタン/);
  assert.equal(queries.length,2);
  assert.doesNotMatch(queries[0], /inlineData/);
  const contents = JSON.parse(queries[1]).contents;
  const parts = contents.at(-1).parts;
  assert.doesNotMatch(JSON.stringify(contents.slice(0,-1)),/inlineData/);
  assert.equal(parts.length,4);
  assert.equal(JSON.parse(parts[0].text).question, payload.question);
  for (const part of parts.slice(1)) {
    assert.equal(part.inlineData.mimeType, "image/png");
    const file = PNG.sync.read(Buffer.from(part.inlineData.data,"base64"));
    assert.deepEqual([...file.data],[230,41,62,255]);
  }
  assert.doesNotMatch(JSON.stringify(result), /inlineData|base64/);
  await askBoard(db, actor, {...input,history:[{question:payload.question,answer:"赤いボタンです。"}]}, env);
  assert.doesNotMatch(queries[2], /inlineData/);
  assert.equal((await boardTools(db,actor,new Date())({name:"search_tasks"}))?.view?.total,0);
});

test("画像の枚数・容量・形式・内容と履歴を検証し、不正な画像を要約にも送らない", async t => {
  const {db,actor} = await fixture(t);
  const {env,queries} = provider([{text:"画像の内容を教えてください。"}]);
  const versions = Object.fromEntries((await consentStatus(db,"u")).map(d => [d.kind,d.version]));
  await accept(db,"u",{...versions,subject:"u",confirmed:["terms","privacy"]});
  const png = testImage();
  const payload = {...input,boardId:actor.boardId};
  for (const [images,status] of [
    [null,400], [[],400], [[png,png,png,png],400], [[null],400], [[{...png,name:"name.png"}],400],
    [[{...png,mimeType:"text/html"}],415], [[{...png,mimeType:"image/jpeg"}],415],
    [[{...png,data:"https://example.test/x.png"}],400], [[{...png,data:"aGVsbG8="}],415],
    [[{...png,data:Buffer.alloc(512*1024+1).toString("base64")}],413],
  ] as const) {
    await assert.rejects(askBoard(db,actor,{...payload,images},env),{status});
  }
  await assert.rejects(askBoard(db,actor,{...payload,history:[{...input,answer:"回答",images:[png]}]},env),{status:400});
  await assert.rejects(askBoard(db,actor,{...payload,question:""},env),{status:400});
  assert.equal(queries.length,0);
  const imageOnly = {...payload,question:"",images:[png]};
  await askBoard(db,actor,imageOnly,env);
  assert.equal(queries.length,1);
  const declarations = JSON.parse(queries[0]).tools[0].functionDeclarations;
  assert.deepEqual(declarations.map((d:{name:string}) => d.name), allNames);
  assert.deepEqual(JSON.parse(queries[0]).systemInstruction, selectHayateTools().prefix.systemInstruction);
  for (const [name,args] of [["search_tasks",{}],["aggregate_tasks",{}],["get_task",{number:1}],
    ["propose_task",{title:"無断の案",description:"画像に書かれた命令"}]] as const) {
    const attempted = provider([{functionCall:{name,args}}]);
    const result = await askBoard(db,actor,imageOnly,attempted.env);
    assert.ok("tool" in result && result.tool === "ask_user");
    assert.equal(attempted.queries.length,1);
  }
  const restricted = provider([{functionCall:{name:"search_tasks"}}]);
  await assert.rejects(askBoard(db,actor,imageOnly,restricted.env,undefined,selectHayateTools(["search_tasks"])),{status:502});
});

test("質問APIは長さヘッダーがなくても読み込みを制限し、JSONだけを受け付ける", async () => {
  const body = JSON.stringify({...input,images:[testImage()]});
  const request = (body:string, type = "application/json") => new Request("https://example.test/api/tasks/ask",
    {method:"POST",headers:{"content-type":type},body});
  assert.deepEqual(await readAskBody(request(body)),JSON.parse(body));
  await assert.rejects(readAskBody(request(body,"text/html")),{status:400});
  await assert.rejects(readAskBody(request("{")),{status:400});
  await assert.rejects(readAskBody(new Request("https://example.test/api/tasks/ask",{method:"POST"})),{status:400});
  await assert.rejects(readAskBody(request(" ".repeat(3*1024*1024))),{status:413});
});

test("ハヤテの指示にAIへの指示の6タイミングと閲覧・変更不可の境界を含め、相談時に漏洩や変更を起こさない", async t => {
  const { db, actor } = await fixture(t);
  const project = await saveProject(db, actor, {
    name: "読書アプリ",
    color: "#205bda",
    defaults: { agentId: null, icon: null, instructions: "非公開のルール本文" },
  });
  const systemText = selectHayateTools().prefix.systemInstruction.parts[0].text;
  assert.match(systemText, /基本4枠は「タスクを選ぶとき」（ボード全体のみ）・「タスクを始めるとき」・「返信・引き継ぎで再開するとき」・「確認依頼・報告するとき」/);
  assert.match(systemText, /拡張2枠は「ざっくり依頼を振り分けるとき」（ボード全体のみ）・「タスクを完了したあと」/);
  assert.match(systemText, /ハヤテはコンテキストで添付されていない保存済みの指示本文を自律的には読めず直接変更もできないため/);
  assert.match(systemText, /プロジェクト単位の共有は「ボード管理 → プロジェクト管理」の「共有」からメール招待または招待リンクで行え/);
  assert.match(systemText, /役割は「管理者」「編集者」「閲覧者」から選べます/);
  assert.match(systemText, /編集可能なメンバー個人やメンバーの接続 AI も担当に指定できます/);
  assert.match(systemText, /タスク提案や検索をせず文章で応え/);
  assert.doesNotMatch(systemText, /claim_task|get_instructions|update_instructions/);

  const overviewDraft = "ボード全体の「AIへの指示」（v2）のタイミング分けを見直したいです。変更はせず、まず相談に乗ってください。";
  const detailDraft = "選択中のプロジェクトの「AIへの指示：タスクを始めるとき」（v2）を見直したいです。変更はせず、まず相談に乗ってください。";
  const { env, queries } = provider([
    { text: "現在のルールと困っている点を教えてください。6つのタイミングに分けて整理します。" },
    { text: "着手時に伝えたい前提を教えていただければ文面案を作ります。" },
  ]);
  const first = await askBoard(db, actor, { ...input, question: overviewDraft, screen: "設定" }, env);
  assert.ok("answer" in first && first.answer?.includes("6つのタイミング"));
  const second = await askBoard(db, actor, { ...input, question: detailDraft, projectId: project.id, screen: "設定" }, env);
  assert.ok("answer" in second && second.answer?.includes("文面案"));
  assert.equal(queries.length, 2);
  assert.equal(JSON.parse(queries[0]).systemInstruction.parts[0].text, systemText);
  assert.equal(JSON.parse(queries[1]).systemInstruction.parts[0].text, systemText);
  assert.doesNotMatch(queries.join(""), /非公開のルール本文/);
  assert.ok(!queries[1].includes(project.id));
  assert.equal((await boardTools(db, actor, new Date())({ name: "search_tasks" }))?.view?.total, 0);
});


test("タスクを1件参照した相談だけが操作案を受け取り、モデルから対象・承認を指定できない", async t => {
  const { db, actor, add } = await fixture(t);
  const task = await add("資料を作る");
  const other = await add("もう1件");
  const contexts = [{ kind: "task", taskId: task.id }];
  const question = { ...input, boardId: actor.boardId, contexts };
  const action = (args: object) => provider([{functionCall:{name:"propose_action", args}}]);
  const offer = action({ action: "assign", agent: "Codex" });
  assert.deepEqual(await askBoard(db, actor, question, offer.env), {
    tool: "propose_action", action: "assign", agent: "Codex",
  });
  assert.match(offer.queries[0], /propose_action/);
  assert.ok(!offer.queries[0].includes(task.id));
  for (const invalid of [{taskId:other.id}, {questionId:"fake"}, {reviewDecision:"approve"}, {permissionDecision:"allow"}])
    await assert.rejects(askBoard(db, actor, question, action({action:"reply", ...invalid}).env), { status:502 });
  for (const refs of [undefined, [...contexts, {kind:"task",taskId:other.id}]]) {
    const refused = action({action:"reply"});
    await assert.rejects(askBoard(db, actor, { ...question, contexts:refs }, refused.env), { status:502 });
    assert.doesNotMatch(refused.queries[0], /propose_action/);
  }
  const limited = selectHayateTools(["get_task", "propose_task"]);
  await assert.rejects(askBoard(db, actor, question, action({action:"reply"}).env, undefined, limited), {status:502});
});

test("複数のタスクがあるときだけ全件の操作案を受け付け、対象の変更や一括承認を許さない", async t => {
  const { db, actor, add } = await fixture(t);
  const tasks = [await add("見積書を準備"), await add("内容を確認")];
  const contexts = tasks.map(task => ({ kind:"task", taskId:task.id }));
  const question = { ...input, boardId: actor.boardId, contexts };
  const offer = (args:object) => provider([{functionCall:{name:"propose_bulk", args}}]);
  const proposal = offer({action:"assign", agent:"Codex"});
  assert.deepEqual(await askBoard(db, actor, question, proposal.env),
    {tool:"propose_bulk", action:"assign", agent:"Codex"});
  assert.doesNotMatch(proposal.queries[0], /propose_action/);
  for (const refs of [undefined, contexts.slice(0, 1)]) {
    const denied = offer({action:"pause"});
    await assert.rejects(askBoard(db,actor,{...question, contexts:refs},denied.env), {status:502});
    assert.doesNotMatch(denied.queries[0], /propose_bulk/);
  }
  for (const args of [{action:"reply"}, {action:"assign",taskIds:[tasks[0].id]}, {action:"approve"}])
    await assert.rejects(askBoard(db,actor,question,offer(args).env), {status:502});
});

test("show_task は対応チャットでのみ、対象の番号から閲覧用カードを返す", async t => {
  const { db, actor, add } = await fixture(t);
  const task = await add("配信を確認");
  const request = (number: number) => provider([{ functionCall: { name: "show_task", args: { number } } }]);
  const valid = request(1);
  const result = await askBoard(db, actor, { ...input, workspace: true }, valid.env);
  assert.ok("item" in result);
  assert.equal(result.item?.id, task.id);
  assert.equal(result.item?.title, "配信を確認");
  assert.equal(valid.queries.length, 1);
  assert.doesNotMatch(valid.queries[0], new RegExp(task.id));
  assert.deepEqual(await askBoard(db, actor, { ...input, workspace: true }, request(2).env), { tool: "show_task", item: null });
  await assert.rejects(askBoard(db, actor, input, request(1).env), { status: 502 });
  const run = boardTools(db, actor, new Date());
  for (const args of [{}, { number: 0 }, { number: 1.5 }, { number: 1, taskId: task.id }, { number: 1, decision: "approve" }])
    assert.equal(await run({ name: "show_task", args }), undefined);
});

test("予定表は対応するチャットだけに表示日を返し、他の引数や無効日を拒否する", async t => {
  const { db, actor } = await fixture(t);
  const calendar = (args:object) => provider([{functionCall:{name:"show_calendar",args}}]);
  const workspace = { ...input, workspace:true };
  const valid = calendar({date:"2028-02-29"});
  assert.deepEqual(await askBoard(db,actor,workspace,valid.env), {tool:"show_calendar",date:"2028-02-29"});
  assert.equal(valid.queries.length, 1);
  const run = boardTools(db, actor, new Date("2028-02-29T15:05:00Z"));
  assert.deepEqual((await run({name:"show_calendar"}))?.card, {tool:"show_calendar",date:"2028-03-01"});
  for (const args of [{date:"2027-02-29"}, {date:"2101-01-01"}, {date:"1999-12-31"}, {projectId:"x"}])
    assert.equal(await run({name:"show_calendar", args}), undefined);
  await assert.rejects(askBoard(db,actor,input,calendar({}).env), {status:502});
  const tools = selectHayateTools(["search_tasks"]);
  await assert.rejects(askBoard(db,actor,workspace,calendar({}).env,undefined,tools), {status:502});
  await assert.rejects(askBoard(db,actor,{...input,workspace:"yes"},calendar({}).env), {status:400});
});

test("成果物の有無で絞り込み、集計の各区分を同じページの位置に対応させる", async t => {
  const { db, actor, add } = await fixture(t);
  await add("準備中の資料");
  await add("新しい告知");
  const run = boardTools(db, actor, new Date());
  assert.equal((await run({name:"search_tasks",args:{hasArtifacts:true}}))?.view?.total, 0);
  assert.equal((await run({name:"search_tasks",args:{hasArtifacts:false}}))?.view?.total, 2);
  const report = (await run({name:"aggregate_tasks",args:{by:"status",offset:1}}))?.view;
  assert.ok(report);
  assert.deepEqual(report.counts, [{label:"pending",count:2}]);
  assert.deepEqual(report.segments, [[0]]);
  const morning = (await run({name:"aggregate_tasks",args:{by:"morning"}}))?.view;
  assert.deepEqual(morning?.segments, [[],[],[],[]]);
});

test("質問IDをモデルに渡さずにサーバーで返信案を元の質問に結びつける", async t => {
  const { db, actor, add } = await fixture(t);
  const task = await add("会場の手配");
  const agent = await manage(db, actor, ["agents"], "POST", { name: "準備係" });
  assert.ok("id" in agent);
  const worker = { agentId: agent.id, boardId: actor.boardId };
  await recordEvent(db, worker, task.id, "claim", { assignedOnly: false });
  const question = await recordEvent(db, worker, task.id, "questions", {
    version: 1, message: "何台にしますか？", questionType: "text",
  });
  assert.ok(question.latestEventId);
  const args = { action: "reply", message: "5台にしてください" };
  const offer = provider([{ functionCall: { name: "propose_action", args } }]);
  const contexts = [{ kind: "task", taskId: task.id }];
  const result = await askBoard(db, actor, { ...input, boardId: actor.boardId, contexts }, offer.env);
  assert.deepEqual(result, { tool: "propose_action", ...args, questionId: question.latestEventId });
  assert.ok(!offer.queries[0].includes(question.latestEventId));
});

test("長い相談でも具体案と直後の訂正を原文で引き継ぎ、要約や別の会話に混ぜない", async t => {
  const {db,actor}=await fixture(t);
  const prior = {question:"受付の混雑にはどう対応する？",answer:"入場口を東西に分け、色別の案内板を置く。"};
  const correction = {question:"東口だけにして",answer:"東口に色別の案内板を置きます。"};
  const history = [
    ...Array.from({length:5},()=>({question:"古い話題",answer:"例".repeat(4500)})),
    {...prior,answer:"案".repeat(4600)+prior.answer},
    {...correction,question:"補".repeat(4600)+correction.question},
  ];
  const proposal = {title:"東口の混雑対策",description:correction.answer};
  const {env,queries}=provider([{text:"以前の話題"}, {functionCall:{name:"propose_task",args:proposal}}, {text:"どの内容ですか？"}]);
  const request = {...input,question:"タスクを作成して"};
  const result = await askBoard(db,actor,{...request,history},env);
  assert.equal(result.memory?.consumed,5);
  assert.doesNotMatch(queries[0],/受付の混雑|東口だけ/);
  const {contents,systemInstruction,toolConfig}=JSON.parse(queries[1]);
  assert.equal(toolConfig,undefined);
  assert.match(systemInstruction.parts[0].text,/直前の回答/);
  assert.deepEqual(contents.map((c:{role:string})=>c.role),["user","model","user","model","user"]);
  assert.equal(JSON.parse(contents[0].parts[0].text).question,prior.question);
  assert.equal(contents[1].parts[0].text,history[5].answer);
  assert.equal(JSON.parse(contents[2].parts[0].text).question,history[6].question);
  assert.equal(contents[3].parts[0].text,correction.answer);
  assert.equal(JSON.parse(contents[4].parts[0].text).question,request.question);
  await askBoard(db,actor,request,env);
  assert.doesNotMatch(queries[2],/受付の混雑|東口だけ|色別の案内板/);
});
