import { and, eq, lte, sql } from "drizzle-orm";
import { taskState } from "../db/schema/task.ts";
import { HOUR } from "../schedules/clock.ts";

export const pendingProposal = sql<number>`EXISTS (SELECT 1 FROM work_proposal p WHERE p.task_id=${taskState.taskId} AND p.decision IS NULL)`.mapWith(Boolean);

// A parent task cannot finish while a direct workflow child is waiting for its
// scheduled start time, so do not flag the parent as stalled during that wait.
export function waitingScheduledChild(now: Date) {
  return sql<number>`EXISTS (
    SELECT 1 FROM task sc
    JOIN task_state scs ON scs.task_id = sc.id
    WHERE sc.parent_id = ${taskState.taskId}
      AND sc.cancelled_at IS NULL
      AND sc.owner_completed_at IS NULL
      AND scs.status = 'pending'
      AND sc.step_start_at > ${now.getTime()}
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
