import { snapshotEligibility } from "../../shared/dependency-eligibility.ts";

type SnapshotTask = {
  id: string;
  boardId?: string;
  projectId?: string | null;
  status: string;
  blockedBy: string[];
  hasPrivateBlocker?: boolean;
  scheduledAt: Date | null;
  stepStartAt?: Date | null;
  startAt?: Date | null;
  intake: boolean;
  assignedAgentId: string | null;
  assignedToOwner?: boolean;
  canEdit?: boolean;
};

type SnapshotAgent = {
  id: string;
  name: string;
  boardId?: string;
  proxyProjectId?: string | null;
};

// Snapshot already excludes withdrawn pending occurrences.
// Count only individually visible pending children currently blocked by this ID,
// and evaluate active-agent availability within each task's own board/project scope.
export function readyPrerequisites(
  tasks: readonly SnapshotTask[],
  agents: readonly SnapshotAgent[],
  now: Date,
) {
  const allActive = new Map(agents.map((a) => [a.id, a.name]));
  const scopedAgents = agents.some((a) => a.boardId !== undefined);
  const counts = new Map<string, number>();
  for (const target of tasks) {
    if (target.status !== "pending") continue;
    for (const id of new Set(target.blockedBy)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return tasks.flatMap((task) => {
    const count = counts.get(task.id);
    if (!count || task.status !== "pending" || task.blockedBy.length || task.hasPrivateBlocker) return [];
    if (task.canEdit === false) return [];
    const active = scopedAgents && task.boardId !== undefined
      ? new Map(
          agents
            .filter(
              (a) =>
                a.boardId === task.boardId &&
                (!a.proxyProjectId || a.proxyProjectId === task.projectId),
            )
            .map((a) => [a.id, a.name]),
        )
      : allActive;
    const assignedAgent = task.assignedAgentId;
    const eligibility = snapshotEligibility(task, active, now);
    if (eligibility !== "available" && eligibility !== "reserved") return [];
    return [{ id: task.id, count, assignee: assignedAgent ? active.get(assignedAgent) ?? null : null }];
  }).sort((a, b) => b.count - a.count).slice(0, 3);
}
