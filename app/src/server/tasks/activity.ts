import { sql } from "drizzle-orm";
import { taskState } from "../db/schema/task.ts";
import { HOUR } from "../schedules/clock.ts";

export const pendingProposal = sql<number>`EXISTS (SELECT 1 FROM work_proposal p WHERE p.task_id=${taskState.taskId} AND p.decision IS NULL)`.mapWith(Boolean);

export function resumeOverdue(item: Parameters<typeof isStalled>[0], now: Date) {
  return item.status === "waiting_for_input" && item.latestKind === "reply" &&
      !item.pendingProposal && now.getTime() >= item.updatedAt.getTime() + HOUR;
}

export function isStalled(
  item: { status: string; latestKind: string | null; updatedAt: Date; pendingProposal?: boolean; paused?: boolean; stallAt?: Date | null },
  now: Date,
) {
  return (
    item.status === "in_progress" &&
    !item.pendingProposal && !item.paused && now.getTime() >= (item.stallAt?.getTime() ?? item.updatedAt.getTime() + HOUR)
  );
}
