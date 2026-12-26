import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type { TaskDatabase } from "./db/queries.ts";
import { board } from "./db/schema/board.ts";
import { notificationDelivery as mail, pushSubscription as push, schedulePush, userRestriction } from "./db/schema/operations.ts";
import { scheduleEmail } from "./db/schema/schedule-email.ts";
import { eventPush } from "./db/schema/event-push.ts";
import { heartbeat as beats } from "./db/schema/telemetry.ts";
import { taskState as state } from "./db/schema/task.ts";
import { DAY, HOUR } from "./schedules/clock.ts";
import { isStalled, pendingProposal, resumeOverdue, waitingScheduledChild } from "./tasks/activity.ts";

type Job = typeof beats.$inferSelect["job"];
const minute = 60000;
export const limits = { notifications: 5 * minute, attachments: 15 * minute, schedules: DAY + 15 * minute, billing: 2 * HOUR };
const midnight = (now:number) => Math.floor((now + 9 * HOUR) / DAY) * DAY - 9 * HOUR;

export async function recordJob(db:TaskDatabase, job:Job, processed:number, failures:number,
  { more=false, continuation=false, now=Date.now() }={}) {
  // Only a complete, uninterrupted sweep may advance the success timestamp.
  const success = !more && !failures && !continuation ? now : null;
  const continuing = sql`${beats.pending} AND ${beats.seen}>=${midnight(now)}`;
  const errors = continuation
    ? sql`${failures} + CASE WHEN ${continuing} THEN ${beats.failures} ELSE 1 END`
    : sql`${failures}`;
  await db.insert(beats).values({ job, seen:now, success, processed,
    failures: failures + Number(continuation), pending:more })
    .onConflictDoUpdate({
      target:beats.job,
      set: {
        seen:now, pending:more, failures:errors,
        processed:continuation ? sql`${processed} + CASE WHEN ${continuing} THEN ${beats.processed} ELSE 0 END` : processed,
        success:more ? beats.success : sql`CASE WHEN ${errors}=0 THEN ${now} ELSE ${beats.success} END`,
      },
      setWhere:lte(beats.seen,now),
    });
}

export async function observeJob(database:()=>TaskDatabase, job:Job, processed:number, failures:number,
  pages?: { more:boolean; continuation:boolean }) {
  try { await recordJob(database(),job,processed,failures,pages); }
  catch { console.error("Job observation failed",job); }
}

export function formatJobHealth(rows: (typeof beats.$inferSelect)[], now = Date.now()) {
  return (Object.keys(limits) as Job[]).map(job=>{
    const row=rows.find(r=>r.job===job);
    if (!row) return {job,status:"unknown" as const,success:null,seen:null,processed:null,failures:null};
    // A late run yesterday must not mask a missed JST midnight.
    const limit = limits[job];
    const delayed = job==="schedules" ?
      now >= midnight(now)+15*minute && (row.seen < midnight(now) || row.pending) :
      now - row.seen >= limit;
    const status = delayed ? "delayed" : row.failures ? "failed" : row.pending ? "running" : "ok";
    return {...row,status};
  });
}

export async function jobHealth(db:TaskDatabase, now=Date.now()) {
  const rows = await db.select().from(beats);
  return formatJobHealth(rows, now);
}

export function healthQueries(db:TaskDatabase, now=new Date()) {
  const cutoff = now.getTime()-limits.notifications;
  const n = sql<number>`count(*)`.as("n");
  return {
    beats: db.select().from(beats),
    active: db.select({
      status:state.status, updatedAt:state.updatedAt, latestKind:state.latestKind,
      paused:state.paused, stallAt:state.stallAt,
      pendingProposal: sql<boolean>`${pendingProposal}`.mapWith(Boolean).as("pending_proposal"),
      waitingScheduledChild: sql<boolean>`CASE WHEN ${state.status} = 'in_progress' AND ${state.paused} = 0 AND coalesce(${state.stallAt}, ${state.updatedAt} + ${HOUR}) <= ${now.getTime()} THEN ${waitingScheduledChild(now)} ELSE 0 END`
        .mapWith(Boolean)
        .as("waiting_scheduled_child"),
    }).from(state)
      .innerJoin(board, eq(board.id, state.boardId))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .where(and(
        isNull(userRestriction.userId),
        sql`EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${state.taskId})`,
        sql`NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${state.taskId} AND e.kind = 'complete')`,
        inArray(state.status,["in_progress","waiting_for_input"]),
      )),
    emails: db.select({n}).from(mail).where(and(eq(mail.status,"pending"),lte(mail.nextAttemptAt,new Date(cutoff)))),
    web: db.select({n}).from(push).where(and(sql`${push.eventId} IS NOT NULL`,lte(push.nextAt,cutoff))),
    reminders: db.select({n}).from(schedulePush).where(lte(schedulePush.nextAt, cutoff)),
    overdueEmails: db.select({n}).from(scheduleEmail).where(and(eq(scheduleEmail.status,"pending"),lte(scheduleEmail.nextAttemptAt,new Date(cutoff)))),
    events: db.select({n}).from(eventPush).where(lte(eventPush.nextAt, cutoff)),
  };
}

export function formatHealth(
  beatRows: (typeof beats.$inferSelect)[],
  active: { status: string; updatedAt: Date; latestKind: string | null; paused: boolean; stallAt: Date | null; pendingProposal: boolean; waitingScheduledChild?: boolean }[],
  emails: { n: number },
  web: { n: number },
  reminders: { n: number },
  overdueEmails: { n: number },
  events: { n: number },
  now = new Date(),
) {
  const jobs = formatJobHealth(beatRows, now.getTime());
  let waiting=0, stalled=0, longestMs=0;
  for (const item of active) {
    if (isStalled(item,now)) stalled++;
    if (resumeOverdue(item,now)) {
      waiting++;
      longestMs=Math.max(longestMs,now.getTime()-item.updatedAt.getTime());
    }
  }
  return {jobs,waiting,stalled,longestMs,mail:emails.n+overdueEmails.n,push:web.n+reminders.n+events.n};
}

export async function health(db:TaskDatabase, now=new Date()) {
  const q = healthQueries(db, now);
  const [beatRows,active,[emails],[web],[reminders],[overdueEmails],[events]] = await db.batch([
    q.beats, q.active, q.emails, q.web, q.reminders, q.overdueEmails, q.events,
  ]);
  return formatHealth(beatRows, active, emails, web, reminders, overdueEmails, events, now);
}
