import { createHash } from "node:crypto";
import { and, gte, lt, lte, sql } from "drizzle-orm";
import type { TaskDatabase } from "./db/queries.ts";
import { daily, signalReceipt } from "./db/schema/telemetry.ts";
import { bad, fields, forbidden, type Input } from "./tasks/validation.ts";
import { statsDay } from "./stats-day.ts";

export const gatewayModel = "gemini-flash-lite-latest";
const versions = {ask:gatewayModel+" / prompt 1 / tools 1", intent:"rules 1", feedback:"rules 1"};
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

// Extract only two bounded numeric fields and an allowlisted finish code.
export function usageOf(raw:unknown) {
  const data = (raw as {usageMetadata?:Record<string,unknown>})?.usageMetadata;
  const tokens = (v:unknown):v is number=>typeof v==="number" && Number.isSafeInteger(v) && v>=0 && v<=10000000;
  const input=data?.promptTokenCount, output=data?.candidatesTokenCount;
  return tokens(input) && tokens(output) ? {input,output} : undefined;
}
export function finishOf(raw:unknown) {
  return raw==="STOP" || raw==="MAX_TOKENS" || raw==="SAFETY" ? raw : "OTHER";
}

const routes = ["greeting","help","summary","create","ask","search","keyword","ai_search","ai_summary","ai_create"];
const intents = ["greeting","help","summary","create","ask","search"];
const digest = (key:string)=>createHash("sha256").update(key).digest("hex");

export async function signal(db:TaskDatabase,user:string|undefined,body:Input,now=Date.now()) {
  if (!user || body.consent!==true) forbidden();
  fields(body,"consent","nonce","route","outcome","kind");
  const {nonce,route,outcome,kind}=body;
  if (typeof nonce!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(nonce) ||
      typeof route!=="string" || !routes.includes(route) || typeof outcome!=="string") bad();
  if (kind==="intent") {
    const search=["keyword","search","ai_search"].includes(route);
    if (search ? !["zero","some"].includes(outcome) : outcome!=="shown") bad();
  } else if (kind==="feedback") {
    if (!intents.includes(outcome)) bad();
  } else bad();

  const window=digest(user+"-"+Math.floor(now/60000));
  // D1 batches are atomic. A repeated nonce or a full quota rolls back the counter too.
  try {
    await db.batch([
      db.insert(signalReceipt).values({
        digest:digest(kind+"-"+nonce), window, expires:now+3600000,
        ordinal:sql`(SELECT count(*)+1 FROM signal_receipt WHERE "window"=${window})`,
      }),
      increment(db,{channel:kind,result:route+"/"+outcome},now),
    ]);
    return true;
  } catch (error) {
    if (!/signal_rate|UNIQUE constraint failed: signal_receipt/.test(String((error as Error)?.cause??error)))
      console.error("Signal write failed");
    return false;
  }
}

export async function purgeStats(db:TaskDatabase,now=Date.now()) {
  await db.batch([
    db.delete(signalReceipt).where(lte(signalReceipt.expires,now)),
    db.delete(daily).where(lt(daily.day,statsDay(now)-89)),
  ]);
}

export async function metrics(db:TaskDatabase, now:number, period:number) {
  const day=statsDay(now);
  const n=sql<number>`sum(${daily.n})`;
  return db.select({channel:daily.channel,version:daily.version,result:daily.result,n})
    .from(daily).where(and(gte(daily.day,day-period+1),lte(daily.day,day)))
    .groupBy(daily.channel,daily.version,daily.result).having(sql`${n}>=5`);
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
