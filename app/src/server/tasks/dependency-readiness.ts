// Shared by owner-facing dependency notices and the dependency graph. This is
// a read-only view of assignment rules, not permission to claim as the owner.
export function dependencyEligibility(input: {
  candidate: unknown;
  scheduledAt: Date | null;
  intake: boolean;
  assignedAgentId: string | null;
  activeReservation: unknown;
  hasAgent: unknown;
}, now: Date) {
  if (input.scheduledAt && input.scheduledAt > now) return "scheduled";
  if (input.intake && !input.assignedAgentId) return "intake";
  if (!input.candidate || (input.assignedAgentId ? !input.activeReservation : !input.hasAgent))
    return "unavailable";
  return input.activeReservation ? "reserved" : "available";
}

type SnapshotTask = {
  id: string;
  status: string;
  blockedBy: string[];
  scheduledAt: Date | null;
  intake: boolean;
  assignedAgentId: string | null;
};

// Snapshot already excludes withdrawn pending occurrences and is board-scoped.
// Count only individually visible pending children currently blocked by this ID.
export function readyPrerequisites(
  tasks: readonly SnapshotTask[],
  agents: readonly { id: string; name: string }[],
  now: Date,
) {
  const active = new Map(agents.map((a) => [a.id, a.name]));
  const counts = new Map<string, number>();
  for (const target of tasks) {
    if (target.status !== "pending") continue;
    for (const id of new Set(target.blockedBy)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return tasks.flatMap((task) => {
    const count = counts.get(task.id);
    if (!count || task.status !== "pending" || task.blockedBy.length) return [];
    const assignedAgent = task.assignedAgentId;
    const eligibility = dependencyEligibility({
      ...task,
      candidate: true,
      activeReservation: assignedAgent && active.has(assignedAgent),
      hasAgent: active.size > 0,
    }, now);
    if (eligibility !== "available" && eligibility !== "reserved") return [];
    return [{ id: task.id, count, assignee: assignedAgent ? active.get(assignedAgent) ?? null : null }];
  }).sort((a, b) => b.count - a.count).slice(0, 3);
}
