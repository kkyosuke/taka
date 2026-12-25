import { createHash } from "node:crypto";
import { and, gte, lt, lte, sql } from "drizzle-orm";
import type { TaskDatabase } from "./db/queries.ts";
import { daily, signalReceipt } from "./db/schema/telemetry.ts";
import { bad, fields, forbidden, type Input } from "./tasks/validation.ts";
import { statsDay } from "./stats-day.ts";

import { gatewayModel, liveGatewayModel } from "./ai-usage.ts";
const versions = {
  intake:gatewayModel+" / prompt 1 / schema 1", mcp:"tools 1", create:"rules 1", device:"rules 1",
  ask:gatewayModel+" / prompt 6 / tools 5", intent:"AI 2", feedback:"votes 2",
  instruction_learning:gatewayModel+" / prompt 1 / schema 1",
  live:liveGatewayModel+" / prompt 1 / tools 5"};
type Channel = keyof typeof versions;
type Usage = { input:number; output:number };
type Sample = { channel:Channel; result:string; elapsed?:number; usage?:Usage };

function increment(db:TaskDatabase, sample:Sample, now:number) {
  const { channel, result, elapsed, usage } = sample;
  const band = elapsed === undefined ? 0 : [100,250,500,1000,2000,4000,8000,12000].find(n=>n>=elapsed) ?? 60000;
  return db.insert(daily).values({
    day:statsDay(now),channel,version:versions[channel],result,band,n:1,
    measured:Number(!!usage),input:usage?.input??0,output:usage?.output??0,
  }).onConflictDoUpdate({
    target:[daily.day,daily.channel,daily.version,daily.result,daily.band],
    set:{ n:sql`${daily.n}+1`, measured:sql`${daily.measured}+excluded.measured`,
      input:sql`${daily.input}+excluded.input`, output:sql`${daily.output}+excluded.output` },
  });
}

export async function sampleServer(db:TaskDatabase, sample:Sample, now=Date.now()) {
  try { await increment(db,sample,now); }
  catch { console.error("Aggregate write failed",sample.channel); }
}

const routes = ["greeting","help","summary","create","ask","search","keyword","ai_search","ai_summary","ai_create"];
const feedbackValues = ["positive","negative","greeting","help","summary","create","ask","search"];
const digest = (key:string)=>createHash("sha256").update(key).digest("hex");

export async function signal(db:TaskDatabase,user:string|undefined,body:Input,now=Date.now()) {
  if (!user || body.consent!==true) forbidden();
  fields(body,"consent","nonce","route","outcome","kind","device");
  const {nonce,route,outcome,kind}=body;
  if (typeof nonce!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(nonce) ||
      typeof route!=="string" || !routes.includes(route) || typeof outcome!=="string") bad();
  if (kind==="intent") {
    const search=["keyword","search","ai_search"].includes(route);
    if (search ? !["zero","some"].includes(outcome) : outcome!=="shown") bad();
    if (body.device!==undefined && (typeof body.device!=="string" || !/^(small|large)_(voice|text)$/.test(body.device))) bad();
  } else if (kind==="create") {
    if (!["create","ai_create"].includes(route) || !["edit","switch","cancel","save","error"].includes(outcome)) bad();
  } else if (kind==="feedback") {
    if (!feedbackValues.includes(outcome)) bad();
  } else bad();

  if (kind!=="intent" && body.device!==undefined) bad();
  const window=digest(user+"-"+Math.floor(now/60000));
  // D1 batches are atomic. A repeated nonce or a full quota rolls back the counter too.
  try {
    await db.batch([
      db.insert(signalReceipt).values({
        digest:digest(kind+"-"+(kind==="create"?outcome:"")+"-"+nonce), window, expires:now+3600000,
        ordinal:sql`(SELECT count(*)+1 FROM signal_receipt WHERE "window"=${window})`,
      }),
      increment(db,{channel:kind,result:route+"/"+outcome},now),
      ...(typeof body.device==="string" ? [increment(db,{channel:"device",result:body.device},now)] : []),
    ]);
    return true;
  } catch (error) {
    if (!/signal_rate|UNIQUE constraint failed: signal_receipt/.test(String((error as Error)?.cause??error)))
      console.error("Signal write failed");
    return false;
  }
}

export function purgeStatsQueries(db:TaskDatabase,now=Date.now()) {
  return [
    db.delete(signalReceipt).where(lte(signalReceipt.expires,now)),
    db.delete(daily).where(lt(daily.day,statsDay(now)-89)),
  ] as const;
}

export async function purgeStats(db:TaskDatabase,now=Date.now()) {
  await db.batch(purgeStatsQueries(db, now));
}

export function metricsQuery(db:TaskDatabase, now:number, period:number) {
  const day=statsDay(now);
  const n=sql<number>`sum(${daily.n})`;
  return db.select({channel:daily.channel,version:daily.version,result:daily.result,n:n.as("n")})
    .from(daily).where(and(gte(daily.day,day-period+1),lte(daily.day,day)))
    .groupBy(daily.channel,daily.version,daily.result).having(sql`${n}>=5`);
}

export async function metrics(db:TaskDatabase, now:number, period:number) {
  return metricsQuery(db, now, period);
}

export async function readSignal(request:Request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type")??"")) bad();
  const reader=request.body?.getReader();
  if (!reader) bad();
  const bytes=new Uint8Array(512);
  let used=0;
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      if (used+value.length>bytes.length) bad();
      bytes.set(value,used);
      used+=value.length;
    }
    const body=JSON.parse(new TextDecoder().decode(bytes.subarray(0,used)));
    if (!body || typeof body!=="object" || Array.isArray(body)) bad();
    return body as Input;
  } catch { bad(); }
  finally { void reader.cancel().catch(()=>undefined); }
}

export function performanceSummaryQuery(db:TaskDatabase, now:number, period:number) {
  const day=statsDay(now);
  return db.select({
    channel:daily.channel,version:daily.version,band:daily.band,
    n:sql<number>`sum(${daily.n})`.as("n"),
    measured:sql<number>`sum(${daily.measured})`.as("measured"),
    input:sql<number>`sum(${daily.input})`.as("input"),
    output:sql<number>`sum(${daily.output})`.as("output"),
  }).from(daily).where(and(gte(daily.day,day-period+1),lte(daily.day,day),sql`${daily.band}>0`))
    .groupBy(daily.channel,daily.version,daily.band).orderBy(daily.band);
}

// Reduce the histogram before returning it. Never publish small per-band cells.
export function formatPerformanceSummary(rows: Awaited<ReturnType<typeof performanceSummaryQuery>>) {
  const groups=new Map<string,typeof rows>();
  for(const row of rows){
    const key=row.channel+" "+row.version;
    const group=groups.get(key)??[];
    group.push(row);
    groups.set(key,group);
  }
  return [...groups.values()].flatMap(group=>{
    const sum=(key:"n"|"input"|"output"|"measured")=>group.reduce((s,r)=>s+r[key],0);
    const n=sum("n");
    if (n<5) return [];
    function percentile(p:number){
      let target=Math.ceil(n*p);
      for (const row of group) if ((target-=row.n)<=0) return row.band;
    }
    const measured=sum("measured");
    const usage=measured>=5 ? {measured,input:sum("input"),output:sum("output")} : null;
    return [{channel:group[0].channel,version:group[0].version,n,p50:percentile(.5),p95:percentile(.95),usage}];
  });
}

export async function performanceSummary(db:TaskDatabase, now:number, period:number) {
  return formatPerformanceSummary(await performanceSummaryQuery(db, now, period));
}
