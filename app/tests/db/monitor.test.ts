import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { change, identify, recordFailure } from "../../src/server/admin/service.ts";
import { readPage } from "../../src/server/admin/read.ts";
import { resolveActor } from "../../src/server/tasks/identity.ts";
import { askBoard } from "../../src/server/tasks/ask.ts";
import { Diagnostic, diagnosticLifetime, purgeDiagnostics } from "../../src/server/diagnostics.ts";

async function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT,name TEXT,emailVerified INTEGER,createdAt TEXT); CREATE TABLE session(userId TEXT); INSERT INTO user VALUES('a','a@example.test','test',1,'2026-01-01')");
  migrateDomain(sqlite);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const admin = (await identify(db, "a", "a@example.test"))!;
  const human = await resolveActor(db, null, async () => "a");
  return { db, sqlite, admin, human };
}

test("問い合わせ番号と障害詳細の検索・監査・期限・秘密の除外", async t => {
  const { db, admin, sqlite, human } = await fixture(t);
  const trace = new Diagnostic("tasks");
  trace.operation = "tasks.ask";
  const input = {question:"秘密",consent:true};
  await assert.rejects(askBoard(db,human,input,{},trace),{status:503});
  const info = trace.finish(503, "dev");
  const id = await recordFailure(db,"tasks",503,info);
  const query = (q:string, allowed=true) => readPage(db,new URLSearchParams({ section:"logs",q }),allowed);
  assert.match(JSON.stringify(await query(id)),/tasks.503/);
  assert.match(JSON.stringify(await query("AI_NOT_CONFIGURED")),/tasks.503/);
  assert.deepEqual(await query("AI_NOT_CONFIGURED",false),[]);
  const payload = {action:"diagnose",id};
  await assert.rejects(change(db,{...admin,role:"editor"},payload),{status:403});
  const row = await change(db,admin,payload);
  assert.equal("reason" in row && row.reason,"AI_NOT_CONFIGURED");
  assert.doesNotMatch(JSON.stringify(row), /秘密/);
  assert.match(JSON.stringify(await query("diagnostic.read")),/diagnostic.read/);
  await assert.rejects(recordFailure(db,"tasks",503,{...info,elapsed:-1}));
  await purgeDiagnostics(db,info.at+diagnosticLifetime-1);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM diagnostic").get()?.n,1);
  await purgeDiagnostics(db,info.at+diagnosticLifetime);
  await assert.rejects(change(db,admin,payload),{status:404});
  assert.match(JSON.stringify(await query(id)),/tasks.503/);
});

test("上流の障害と応答の検証失敗を区別し、外部本文を保存しない", async t => {
  const { db, human } = await fixture(t);
  for (const [status,body,expected] of [
    [429,"秘密","AI_UPSTREAM_429"], [503,"秘密","AI_UPSTREAM_HTTP"],
    [200,"秘密","AI_INVALID_JSON"],[200,"x".repeat(16385),"AI_RESPONSE_TOO_LARGE"],
    [200,'{}',"AI_INCOMPLETE"],
    [200,JSON.stringify({candidates:[{finishReason:"STOP",content:{parts:[{functionCall:{name:"秘密"}}]}}]}),"AI_TOOL_REJECTED"],
  ] as const) {
    const trace=new Diagnostic("tasks");
    const env={TAKA_STAGE:"dev",GEMINI_API_KEY:"秘密",INTAKE_GATEWAY:"taka-intake-dev",
      AI_LIMIT:{limit:async()=>({success:true})},
      AI:{gateway:()=>({run:async()=>new Response(body,{status})})}};
    await assert.rejects(askBoard(db,human,{question:"秘密",consent:true},env,trace),{status:502});
    const info=trace.finish(502);
    assert.equal(info.reason,expected);
    assert.equal(info.upstream,status);
    assert.doesNotMatch(JSON.stringify(info),/秘密/);
  }
});

import { health, jobHealth, recordJob } from "../../src/server/health.ts";
test("未起動、0件成功、通知5分と添付15分の境界、遅延・失敗・復旧", async t=>{
  const {db,sqlite}=await fixture(t);
  const start=Date.parse("2026-01-01T00:00:00+09:00");
  const jobs=async(minutes:number)=> (await jobHealth(db,start+minutes*60000)).map(j=>j.status);
  assert.deepEqual(await jobs(0),["unknown","unknown","unknown","unknown"]);
  await recordJob(db,"notifications",0,0,{now:start});
  await recordJob(db,"attachments",1,0,{now:start});
  await recordJob(db,"billing",2,0,{now:start});
  assert.deepEqual(await jobs(4),["ok","ok","unknown","ok"]);
  assert.deepEqual(await jobs(5),["delayed","ok","unknown","ok"]);
  assert.deepEqual(await jobs(15),["delayed","delayed","unknown","ok"]);
  assert.equal((await jobs(119))[3],"ok");
  assert.equal((await jobs(120))[3],"delayed");
  await recordJob(db,"notifications",2,1,{now:start+900000});
  await recordJob(db,"notifications",0,0,{now:start-1});
  const [row]=await jobHealth(db,start+900000);
  assert.equal(row.status,"failed");
  assert.equal(row.success,start);
  await recordJob(db,"notifications",0,0,{now:start+960000});
  assert.equal((await jobs(16))[0],"ok");
  await assert.rejects(recordJob(db,"notifications",-1,0));
  sqlite.prepare("INSERT INTO push_subscription(endpoint,user_id,next_at) VALUES('test','a',?)").run(start);
  assert.equal((await health(db,new Date(start+300000))).push,0);
});

test("日次は中間ページの失敗を保持し、翌日の未起動を検知", async t=>{
  const {db}=await fixture(t);
  const now=Date.parse("2026-01-01T13:00:00+09:00");
  const today=async(time=now)=>(await jobHealth(db,time))[2];
  await recordJob(db,"schedules",2,1,{now,more:true});
  await recordJob(db,"schedules",3,0,{now,continuation:true});
  assert.equal((await today()).success,null);
  assert.equal((await today()).processed,5);
  assert.equal((await today()).status,"failed");
  await recordJob(db,"schedules",0,0,{now,more:true});
  await recordJob(db,"schedules",2,0,{now,continuation:true});
  assert.equal((await today()).success,now);
  assert.equal((await today(now+(11*60+15)*60000)).status,"delayed");
});

import { usageOf } from "../../src/server/ai-usage.ts";
import { metrics, purgeStats, signal, readSignal } from "../../src/server/metrics.ts";
test("改善統計は同意・形式・量を検証し、重複と少数内訳と識別子を除く",async t=>{
  const {db,sqlite}=await fixture(t);
  const now=Date.parse("2026-01-02T00:00:00+09:00");
  const sample={nonce:crypto.randomUUID(),route:"greeting",outcome:"shown",kind:"intent",consent:true};
  const send=(delta:Record<string,unknown>={})=>signal(db,"user-secret",{...sample,...delta},now);
  await assert.rejects(send({consent:false}),{status:403});
  await assert.rejects(signal(db,undefined,sample),{status:403});
  for (const extra of [{question:"非公開"},{route:"非公開"},{outcome:"unknown"},{nonce:"x"},{kind:"ask"}])
    await assert.rejects(send(extra),{status:400});
  const body=(s:string)=>readSignal(new Request("https://example.test",{method:"POST",headers:{"content-type":"application/json"},body:s}));
  await assert.rejects(body(JSON.stringify({x:"x".repeat(512)})),{status:400});
  assert.deepEqual(await body(JSON.stringify(sample)),sample);
  assert.equal(await send(),true);
  assert.equal(await send(),false);
  for (let n=1;n<4;n++) assert.ok(await send({nonce:crypto.randomUUID()}));
  assert.deepEqual(await metrics(db,now,30),[]);
  assert.equal(await send({kind:"feedback",outcome:"help"}),true);
  for (let n=5;n<60;n++) assert.ok(await send({nonce:crypto.randomUUID()}));
  assert.equal(await send({nonce:crypto.randomUUID()}),false);
  const rows=await metrics(db,now,30);
  assert.equal(rows.length,1);
  assert.equal(rows[0].n,59);
  assert.doesNotMatch(JSON.stringify(sqlite.prepare("SELECT * FROM signal_receipt").all()),/user-secret|非公開/);
  await purgeStats(db,now+3600000);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM signal_receipt").get()?.n,0);
  await purgeStats(db,now+90*86400000);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM daily_stat").get()?.n,0);
});
test("Geminiの採用ツール、拒否、トークン不明、計測失敗時の応答維持",async t=>{
  const {db,human,sqlite}=await fixture(t);
  const provider=(name:string)=>({TAKA_STAGE:"dev",GEMINI_API_KEY:"鍵",INTAKE_GATEWAY:"taka-intake-dev",
    AI_LIMIT:{limit:async()=>({success:true})},
    AI:{gateway:()=>({run:async()=>Response.json({
      usageMetadata:{promptTokenCount:12,candidatesTokenCount:3,private:"secret"},
      candidates:[{finishReason:"STOP",content:{parts:[{functionCall:{name,args:{keyword:"secret"}}}]}}]
    })})}});
  const ask=(name:string)=>askBoard(db,human,{question:"secret",consent:true},provider(name));
  assert.equal(usageOf({usageMetadata:{promptTokenCount:12}}),undefined);
  await ask("search_tasks");
  await assert.rejects(ask("secret"),{status:502});
  const rows=sqlite.prepare("SELECT * FROM daily_stat").all();
  assert.match(JSON.stringify(rows),/search_tasks\/STOP/);
  assert.match(JSON.stringify(rows),/AI_TOOL_REJECTED/);
  assert.doesNotMatch(JSON.stringify(rows),/secret|鍵/);
  assert.equal(rows[0].input,12);
  assert.equal(rows[0].output,3);
  sqlite.exec("DROP TABLE daily_stat");
  assert.match(JSON.stringify(await ask("search_tasks")), /"total":0/);
});

import { sampleServer, performanceSummary } from "../../src/server/metrics.ts";
import { workerAdvisor } from "../../src/server/intake-runner/gemini-gateway.ts";
test("速度の区間、トークン取得の母数、JSTの集計期間と振り分けの分離",async t=>{
  const {db}=await fixture(t);
  const now=Date.parse("2026-01-07T00:00:00+09:00");
  const usage={input:50,output:10};
  for(const elapsed of [100,100,100,250,501]) await sampleServer(db,{channel:"ask",result:"text/STOP",elapsed,usage},now);
  await sampleServer(db,{channel:"ask",result:"AI_UPSTREAM_429/OTHER",elapsed:200},now);
  await sampleServer(db,{channel:"ask",result:"text/STOP",elapsed:10000,usage},now-6*86400000-1);
  const [ask]=await performanceSummary(db,now,7);
  assert.equal(ask.n,6);
  assert.equal(ask.p50,100);
  assert.equal(ask.p95,1000);
  assert.deepEqual(ask.usage,{input:250,output:50,measured:5});
  assert.equal((await performanceSummary(db,now,30))[0].p95,12000);
  const advisor=workerAdvisor({TAKA_STAGE:"dev",INTAKE_GATEWAY:"taka-intake-dev",GEMINI_API_KEY:"a".repeat(24),
    AI_LIMIT:{limit:async()=>({success:true})},
    AI:{gateway:()=>({run:async()=>Response.json({
      usageMetadata:{promptTokenCount:5,candidatesTokenCount:2},
      candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({candidate:"c1",reason:"related_completions"})}]}}]
    })})}},sample=>sampleServer(db,{channel:"intake",...sample},now),{userId:"a"});
  for(let i=0;i<5;i++) await advisor!({topics:["interface"],candidates:[{alias:"c1",relatedCompletions:2}]});
  const rows=await performanceSummary(db,now,7);
  assert.equal(rows.find(r=>r.channel==="intake")?.usage?.input,25);
  assert.equal((await metrics(db,now,7)).find(r=>r.channel==="intake")?.result,"recommend/STOP");
});
test("単独評価は自動収集と分離し、同じ回答での二重投票と未知の評価を拒む",async t=>{
  const {db,sqlite}=await fixture(t);
  const sample={kind:"feedback",route:"ask",outcome:"positive",nonce:crypto.randomUUID(),consent:true};
  await assert.rejects(signal(db,"a",{...sample,consent:false}),{status:403});
  await assert.rejects(signal(db,"a",{...sample,outcome:"unknown"}),{status:400});
  assert.equal(await signal(db,"a",sample),true);
  assert.equal(await signal(db,"a",{...sample,outcome:"negative"}),false);
  assert.equal(await signal(db,"a",{...sample,outcome:"negative",nonce:crypto.randomUUID()}),true);
  const rows=sqlite.prepare("SELECT channel,result FROM daily_stat ORDER BY result").all();
  assert.deepEqual(rows.map(row=>[row.channel,row.result]),[["feedback","ask/negative"],["feedback","ask/positive"]]);
});

test("作成案の再送を除き、編集と登録成功を同じ案で別々に計測",async t=>{
  const {db}=await fixture(t);
  const create={consent:true,kind:"create",nonce:crypto.randomUUID(),route:"create",outcome:"save"};
  await assert.rejects(signal(db,"a",{...create,route:"search"}),{status:400});
  await assert.rejects(signal(db,"a",{...create,device:"private"}),{status:400});
  assert.equal(await signal(db,"a",create),true);
  assert.equal(await signal(db,"a",create),false);
  assert.equal(await signal(db,"a",{...create,outcome:"edit"}),true);
  const decline = {...create,route:"ai_create",nonce:crypto.randomUUID(),outcome:"cancel"};
  assert.equal(await signal(db,"a",decline),true);
  assert.equal(await signal(db,"a",decline),false);
});

import { checkAlerts, checkTraffic, recordHttp, scheduledCheck } from "../../src/server/alerts.ts";
test("5分の集計は処理別。5件かつ10%と少数時の3連続の境界",async t=>{
  const {db}=await fixture(t);
  const bucket=(total:number,errors:number,trailing=0)=>({
    minute:1,operation:"tasks",total,errors,trailing,lastOk:null,reason:"UNCLASSIFIED",
  });
  assert.equal(checkTraffic([bucket(50,5)]).problem,"UNCLASSIFIED");
  assert.equal(checkTraffic([bucket(51,5)]).problem,null);
  assert.equal(checkTraffic([bucket(40,4)]).problem,null);
  assert.equal(checkTraffic([bucket(1,1,1),bucket(4,2,2)]).problem,"UNCLASSIFIED");
  assert.equal(checkTraffic([bucket(2,1,1),bucket(4,2,2)]).problem,null);
  assert.equal(checkTraffic([bucket(2,2,2)]).problem,null);
  const now=1800000000000;
  await recordHttp(db,"tasks.ask",502,"AI_TRANSPORT",now-300000);
  await recordHttp(db,"tasks.ask",502,"AI_TRANSPORT",now-60000);
  await recordHttp(db,"tasks.ask",502,"AI_TRANSPORT",now);
  await recordHttp(db,"tasks.board",500,"BOARD_READ_FAILED",now);
  for (const status of [401,403,409]) await recordHttp(db,"tasks.ask",status,undefined,now);
  assert.deepEqual((await checkAlerts(db,now)).incidents,[]);
  await recordHttp(db,"tasks.ask",502,"AI_DEADLINE_EXCEEDED",now+1);
  const [alert]=(await checkAlerts(db,now+2)).incidents;
  assert.equal(alert.total,3);
  assert.equal(alert.reason,"AI_DEADLINE_EXCEEDED");
  assert.equal(alert.recovered,null);
  const same=await checkAlerts(db,now+3);
  assert.equal(same.incidents.length,1);
  assert.equal(same.incidents[0].opened,now+2);
  await recordHttp(db,"tasks.ask",200,undefined,now+4);
  const [recovery]=(await checkAlerts(db,now+5)).incidents;
  assert.equal(recovery.recovered,now+5);
  assert.equal((await checkAlerts(db,now+6)).incidents[0].recovered,now+5);
});

test("通知ジョブが未起動でも別経路で警告し、0件成功で復旧。無通信ではHTTP障害を解除しない",async t=>{
  const {db,sqlite}=await fixture(t);
  const now=1800000000000;
  for (let i=0;i<3;i++) await recordHttp(db,"tasks",503,undefined,now);
  await checkAlerts(db,now);
  const incidents=(await checkAlerts(db,now+300000)).incidents;
  assert.equal(incidents.find(i=>i.operation==="tasks")?.recovered,null);
  assert.equal(incidents.find(i=>i.operation==="notifications")?.reason,"JOB_OVERDUE");
  await recordJob(db,"notifications",0,0,{now:now+300001});
  const after=await checkAlerts(db,now+300002);
  assert.equal(after.incidents.find(i=>i.operation==="notifications")?.recovered,now+300002);
  await scheduledCheck(()=>db,now+7*86400000);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM http_minute").get()?.n,0);
});

test("checkAlerts(includeList=false) はインシデント一覧取得を省略しつつ状態遷移を維持し、保持削除を 1 バッチで実行できる", async (t) => {
  const { purgeStatsQueries } = await import("../../src/server/metrics.ts");
  const { db, sqlite } = await fixture(t);
  const now = 1800000000000;
  for (let i = 0; i < 3; i++) await recordHttp(db, "tasks", 503, undefined, now);
  const withoutList = await checkAlerts(db, now + 1, false);
  assert.deepEqual(withoutList.incidents, []);
  const withList = await checkAlerts(db, now + 2, true);
  assert.equal(withList.incidents.length, 1);
  assert.equal(withList.incidents[0].operation, "tasks");

  // Verify batched purgeStatsQueries + purgeDiagnostics cleans all 3 telemetry tables together.
  const diag = new Diagnostic("tasks");
  await recordFailure(db, "tasks", 503, diag.finish(503, "dev", now));
  await signal(db, "a", { nonce: crypto.randomUUID(), route: "greeting", outcome: "shown", kind: "intent", consent: true }, now);
  const future = now + 90 * 86400000;
  await db.batch([...purgeStatsQueries(db, future), purgeDiagnostics(db, future)]);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM signal_receipt").get()?.n, 0);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM daily_stat").get()?.n, 0);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM diagnostic").get()?.n, 0);
});
