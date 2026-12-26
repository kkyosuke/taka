export default {
  files: {
    "activity": "src/server/tasks/activity.ts",
    "assignmentClock": "drizzle/0042_assignment_clock.sql",
    "inbox": "src/server/tasks/inbox.ts",
  },
  cases: [
    ["inbox", "${task.scheduledAt} <= ${cutoff}", "${task.scheduledAt} < ${cutoff}"],
    ["inbox", "${assignedAt} <= ${cutoff}", "${assignedAt} < ${cutoff}"],
    ["inbox", "${task.scheduledAt} IS NULL AND", ""],
    ["inbox", "readyCandidate(now, reservation)", "readyCandidate(now)"],
    ["inbox", "n.pending_reply || n.handoff || n.restarted || n.stalled || ready", "n.pending_reply || n.handoff || n.restarted || ready"],
    ["inbox", "n.pending_reply || n.handoff || n.restarted || n.stalled || ready", "n.pending_reply || n.restarted || n.stalled || ready"],
    ["inbox", "n.pending_reply || n.handoff || n.restarted || n.stalled || ready", "n.pending_reply || n.handoff || n.stalled || ready"],
    ["inbox", "WHEN ${taskState.status} = 'in_progress' AND ${taskState.controlKind} = 'handoff' AND NOT ${pendingProposal} THEN 'handoff'", "WHEN ${taskState.status} = 'in_progress' AND ${taskState.controlKind} = 'handoff' THEN 'handoff'"],
    ["inbox", "WHEN ${taskState.status} = 'in_progress' AND ${taskState.controlKind} = 'restart' AND NOT ${pendingProposal} THEN 'restarted'", "WHEN ${taskState.status} = 'in_progress' AND ${taskState.controlKind} = 'restart' THEN 'restarted'"],
    ["inbox", "(n.in_progress ?? 0) + (n.stalled ?? 0) + (n.handoff ?? 0) + (n.restarted ?? 0)", "(n.in_progress ?? 0) + (n.stalled ?? 0)"],
    ["inbox", "order, sql`${work.rank}`", "sql`${work.rank}`, order"],
    ["inbox", "rows.length > limit", "rows.length >= limit"],
    ["activity", "lte(taskState.stallAt, now)", "lte(taskState.stallAt, new Date(now.getTime() - 1))"],
    ["activity", "sql`NOT ${pendingProposal}`", "undefined"],
    ["assignmentClock", "NEW.assigned_agent_id IS NOT OLD.assigned_agent_id", "1"],
  ],
};
