import { and, eq, lte, sql } from "drizzle-orm";
import { taskState } from "../db/schema/task.ts";
import { HOUR } from "../schedules/clock.ts";

export const pendingProposal = sql<number>`EXISTS (SELECT 1 FROM work_proposal p WHERE p.task_id=${taskState.taskId} AND p.decision IS NULL)`.mapWith(Boolean);

// A parent task cannot finish while a direct delayed workflow child is waiting
// for its scheduled start time, inside its 1h pickup window, actively running
// on schedule, or awaiting a human reply. Once unclaimed past 1h, stalled,
// paused, or awaiting AI resume, parent stall detection resumes normally.
export function waitingScheduledChild(now: Date) {
  const nowMs = now.getTime();
  return sql<number>`EXISTS (
    SELECT 1 FROM task sc
    JOIN task_state scs ON scs.task_id = sc.id
    WHERE sc.parent_id = task_state.task_id
      AND sc.cancelled_at IS NULL
      AND sc.owner_completed_at IS NULL
      AND sc.step_start_at IS NOT NULL
      AND (
        (scs.status = 'pending' AND sc.step_start_at > ${nowMs - HOUR})
        OR (scs.status = 'in_progress' AND scs.paused = 0 AND scs.stall_at > ${nowMs})
        OR (scs.status = 'waiting_for_input' AND scs.latest_kind = 'question')
      )
  )`.mapWith(Boolean);
}

// In-progress rows always have a deadline in task_state, including handoffs.
export function stalledWork(now: Date) {
  return and(
    eq(taskState.status, "in_progress"), eq(taskState.paused, false),
    lte(taskState.stallAt, now), sql`NOT ${pendingProposal}`,
    sql`NOT ${waitingScheduledChild(now)}`,
  );
}

export function resumeOverdue(item: Parameters<typeof isStalled>[0], now: Date) {
  return item.status === "waiting_for_input" && item.latestKind === "reply" &&
      !item.pendingProposal && now.getTime() >= item.updatedAt.getTime() + HOUR;
}

export function isStalled(
  item: {
    status: string;
    latestKind: string | null;
    updatedAt: Date;
    pendingProposal?: boolean;
    paused?: boolean;
    stallAt?: Date | null;
    waitingScheduledChild?: boolean;
  },
  now: Date,
) {
  return (
    item.status === "in_progress" &&
    !item.pendingProposal && !item.paused && !item.waitingScheduledChild && now.getTime() >= (item.stallAt?.getTime() ?? item.updatedAt.getTime() + HOUR)
  );
}
