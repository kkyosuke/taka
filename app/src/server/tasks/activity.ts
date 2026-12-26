import { and, eq, lte, sql } from "drizzle-orm";
import { taskState } from "../db/schema/task.ts";
import { HOUR } from "../schedules/clock.ts";

export const pendingProposal = sql<number>`EXISTS (SELECT 1 FROM work_proposal p WHERE p.task_id=${taskState.taskId} AND p.decision IS NULL)`.mapWith(Boolean);

// A parent task in a delayed workflow cannot finish while its delayed chain has
// a healthy step (waiting, inside its 1h pickup window from max(assigned/created, step_start_at),
// actively running or awaiting a work_proposal, awaiting a human question, or within 1h wrap-up
// after completion) AND no open direct child is stalled, paused, awaiting AI resume, or overdue.
// Purely immediate workflows (no child with step_start_at) keep normal parent stall detection.
export function waitingScheduledChild(now: Date) {
  const nowMs = now.getTime();
  return sql<number>`(
    EXISTS (
      SELECT 1 FROM task sc
      JOIN task_state scs ON scs.task_id = sc.id
      WHERE sc.parent_id = task_state.task_id
        AND sc.cancelled_at IS NULL
        AND sc.owner_completed_at IS NULL
        AND (
          sc.step_start_at IS NOT NULL
          OR (sc.flow_step IS NOT NULL AND EXISTS (
            SELECT 1 FROM task prev WHERE prev.parent_id = sc.parent_id AND prev.step_start_at IS NOT NULL
          ))
        )
        AND (
          (scs.status = 'pending' AND max(coalesce(sc.assigned_at, sc.created_at), coalesce(sc.step_start_at, 0)) > ${nowMs - HOUR})
          OR (scs.status = 'in_progress' AND scs.paused = 0 AND (
            scs.stall_at > ${nowMs}
            OR EXISTS (SELECT 1 FROM work_proposal wp WHERE wp.task_id = sc.id AND wp.decision IS NULL)
          ))
          OR (scs.status = 'waiting_for_input' AND scs.latest_kind = 'question')
          OR (scs.status = 'completed' AND scs.updated_at > ${nowMs - HOUR})
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM task sc2
      JOIN task_state sc2s ON sc2s.task_id = sc2.id
      WHERE sc2.parent_id = task_state.task_id
        AND sc2.cancelled_at IS NULL
        AND sc2.owner_completed_at IS NULL
        AND sc2s.status <> 'completed'
        AND (
          (sc2s.status = 'in_progress' AND (
            sc2s.paused = 1
            OR (sc2s.stall_at <= ${nowMs} AND NOT EXISTS (
              SELECT 1 FROM work_proposal wp2 WHERE wp2.task_id = sc2.id AND wp2.decision IS NULL
            ))
          ))
          OR (sc2s.status = 'waiting_for_input' AND sc2s.latest_kind = 'reply')
          OR (sc2s.status = 'pending' AND max(coalesce(sc2.assigned_at, sc2.created_at), coalesce(sc2.step_start_at, 0)) <= ${nowMs - HOUR})
        )
    )
  )`.mapWith(Boolean);
}

// Effective stall timestamp for Todo notices: when a parent had a delayed workflow
// child (day_offset up to 30d), advance the stall time to the latest elapsed child
// deadline (capped to <= now) so 7-day notice expiry does not drop genuine stalls.
export function effectiveStallAt(now: Date) {
  const nowMs = now.getTime();
  return sql<Date>`max(
    task_state.stall_at,
    coalesce((
      SELECT max(
        CASE
          WHEN sc.cancelled_at IS NOT NULL AND sc.cancelled_at <= ${nowMs} THEN sc.cancelled_at
          WHEN scs.status = 'pending'
            AND max(coalesce(sc.assigned_at, sc.created_at), coalesce(sc.step_start_at, 0)) + ${HOUR} <= ${nowMs}
            THEN max(coalesce(sc.assigned_at, sc.created_at), coalesce(sc.step_start_at, 0)) + ${HOUR}
          WHEN scs.status = 'completed'
            AND scs.updated_at + ${HOUR} <= ${nowMs}
            THEN scs.updated_at + ${HOUR}
          WHEN scs.status = 'in_progress' AND scs.paused = 1 AND scs.updated_at <= ${nowMs}
            THEN scs.updated_at
          WHEN scs.status = 'in_progress'
            AND coalesce(scs.stall_at, scs.updated_at + ${HOUR}) <= ${nowMs}
            THEN coalesce(scs.stall_at, scs.updated_at + ${HOUR})
          WHEN scs.status = 'waiting_for_input' AND scs.latest_kind = 'reply' AND scs.updated_at <= ${nowMs}
            THEN scs.updated_at
          ELSE 0
        END
      )
      FROM task sc
      JOIN task_state scs ON scs.task_id = sc.id
      WHERE sc.parent_id = task_state.task_id
        AND (
          sc.step_start_at IS NOT NULL
          OR (sc.flow_step IS NOT NULL AND EXISTS (
            SELECT 1 FROM task prev WHERE prev.parent_id = sc.parent_id AND prev.step_start_at IS NOT NULL
          ))
        )
    ), 0)
  )`.mapWith(taskState.stallAt);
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
