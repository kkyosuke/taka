import { and, desc, eq, gte, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { TaskDatabase } from "./db/queries.ts";
import { heartbeat as beats, httpMinute as http, incident } from "./db/schema/telemetry.ts";
import { formatJobHealth, limits } from "./health.ts";
import type { Diagnostic } from "./diagnostics.ts";

const minute=60000;
const day=1440*minute;
type Bucket=typeof http.$inferSelect;
type Incident=typeof incident.$inferSelect;

export async function recordHttp(db:TaskDatabase, operation:Diagnostic["operation"], status:number,
  problem?:Diagnostic["reason"]|"UNCLASSIFIED", now=Date.now()) {
  // Client errors do not denote a successful probe, nor a server outage.
  if (status>=400 && status<500) return;
  const failed=status>=500;
  const reason=failed?(problem??"UNCLASSIFIED"):null;
  const lastOk=failed?null:now;
  await db.insert(http).values({minute:Math.floor(now/minute),operation,total:1,errors:+failed,
    trailing:+failed,reason,lastOk}).onConflictDoUpdate({
    target:[http.minute,http.operation],
    set:{
      total:sql`${http.total}+1`, errors:sql`${http.errors}+${+failed}`,
      trailing:failed?sql`${http.trailing}+1`:0,
      reason:reason??http.reason,lastOk:lastOk??http.lastOk,
    },
  });
}

export function checkTraffic(rows:Bucket[]) {
  let total=0,errors=0,trailing=0,lastOk=0;
  let reason:string|null=null;
  // Newest minute first. A successful request interrupts the failure streak.
  for (const row of rows) {
    if (total===trailing) trailing+=row.trailing;
    total+=row.total;
    errors+=row.errors;
    lastOk=Math.max(lastOk,row.lastOk??0);
    reason??=row.reason;
  }
  const burst=errors>=5 && errors*10>=total;
  const consecutive=total<10 && trailing>=3;
  return {total,errors,lastOk,problem:burst || consecutive ? reason??"UNCLASSIFIED":null,
    recovering:total>0 && trailing===0};
}

type Status={ operation:string; problem:string|null; total:number|null; errors:number|null; lastOk:number };
async function transition(db:TaskDatabase, status:Status, before:Incident|undefined, now:number) {
  const {operation,problem,errors,total,lastOk}=status;
  if (problem) {
    const [row]=await db.insert(incident).values({
      operation,opened:now,changed:now,reason:problem,errors,total,
    }).onConflictDoUpdate({
      target:incident.operation,
      set:{
        opened:sql`CASE WHEN ${incident.recovered} IS NULL THEN ${incident.opened} ELSE ${now} END`,
        recovered:null,changed:now,reason:problem,errors,total,
      },
      setWhere:lt(incident.changed,now),
    }).returning();
    if (row?.opened===now) console.warn("TAKA_ALERT",operation,problem);
  } else if (before && !before.recovered && lastOk>before.opened) {
    const [row]=await db.update(incident).set({recovered:now,changed:now})
      .where(and(eq(incident.operation,operation),isNull(incident.recovered),lt(incident.changed,now)))
      .returning();
    if (row) console.info("TAKA_RECOVERY",operation);
  }
}

export async function checkAlerts(db:TaskDatabase,now=Date.now(),includeList=true) {
  const bucket=Math.floor(now/minute);
  const [rows,beatRows,old]=await db.batch([
    db.select().from(http).where(and(gte(http.minute,bucket-4),lte(http.minute,bucket))).orderBy(desc(http.minute)),
    db.select().from(beats),
    db.select().from(incident),
  ]);
  const jobs = formatJobHealth(beatRows, now);
  const started=old.find(i=>i.operation==="monitor")?.opened??now;
  if (!old.some(i=>i.operation==="monitor"))
    await db.insert(incident).values({operation:"monitor",opened:now,changed:now,reason:"STARTED",recovered:now}).onConflictDoNothing();
  const statuses:Status[]=[];
  for (const operation of new Set(rows.map(r=>r.operation))) {
    const t=checkTraffic(rows.filter(r=>r.operation===operation));
    statuses.push({operation,problem:t.problem,errors:t.errors,total:t.total,lastOk:t.recovering?t.lastOk:0});
  }
  for (const j of jobs) {
    const missing=j.status==="unknown" && now-started>=limits[j.job];
    const problem=missing || j.status==="delayed" ? "JOB_OVERDUE" : j.status==="failed"?"JOB_FAILED":null;
    statuses.push({operation:j.job,problem,total:null,errors:j.failures,lastOk:j.status==="ok"?(j.success??0):0});
  }
  for(const status of statuses)
    await transition(db,status,old.find(i=>i.operation===status.operation),now);
  if (!includeList) return { at:now, jobs, incidents:[] as Incident[] };
  const list=await db.select().from(incident)
    .where(or(isNull(incident.recovered),gte(incident.recovered,now-day)))
    .orderBy(desc(incident.changed));
  return { at:now, jobs, incidents:list.filter(i=>i.operation!=="monitor") };
}

export async function scheduledCheck(database:()=>TaskDatabase, now=Date.now()) {
  try {
    const db=database();
    await checkAlerts(db,now,false);
    await db.batch([
      db.delete(incident).where(and(sql`${incident.operation}<>'monitor'`,lte(incident.recovered,now-7*day))),
      db.delete(http).where(lte(http.minute,Math.floor(now/minute)-7*1440)),
    ]);
  } catch { console.error("TAKA_ALERT_CHECK_FAILED"); }
}
