// Shared by owner-facing dependency notices and the dependency graph. This is
// a read-only view of assignment rules, not permission to claim as the owner.
export function dependencyEligibility(input: {
  candidate: unknown;
  scheduledAt: Date | null;
  stepStartAt?: Date | null;
  startAt?: Date | null;
  intake: boolean;
  assignedAgentId: string | null;
  assignedToOwner?: boolean;
  activeReservation: unknown;
  hasAgent: unknown;
}, now: Date) {
  if (
    (input.scheduledAt && input.scheduledAt > now) || (input.stepStartAt && input.stepStartAt > now) ||
    (input.startAt && input.startAt > now)
  )
    return "scheduled";
  if (input.assignedToOwner) return input.candidate ? "owner" : "unavailable";
  if (input.intake && !input.assignedAgentId) return "intake";
  if (!input.candidate || (input.assignedAgentId ? !input.activeReservation : !input.hasAgent))
    return "unavailable";
  return input.activeReservation ? "reserved" : "available";
}

// Apply the same non-dependency conditions to a board snapshot and its browser preview.
export function snapshotEligibility(
  task: {
    scheduledAt: Date | string | null;
    stepStartAt?: Date | string | null;
    startAt?: Date | string | null;
    intake: boolean;
    assignedAgentId: string | null;
    assignedToOwner?: boolean;
  },
  active: ReadonlyMap<string, unknown>,
  now: Date,
) {
  return dependencyEligibility({
    scheduledAt: typeof task.scheduledAt === "string" ? new Date(task.scheduledAt) : task.scheduledAt,
    stepStartAt: typeof task.stepStartAt === "string" ? new Date(task.stepStartAt) : (task.stepStartAt ?? null),
    startAt: typeof task.startAt === "string" ? new Date(task.startAt) : (task.startAt ?? null),
    intake: task.intake,
    assignedAgentId: task.assignedAgentId,
    assignedToOwner: task.assignedToOwner,
    candidate: true,
    activeReservation: task.assignedAgentId && active.has(task.assignedAgentId),
    hasAgent: active.size > 0,
  }, now);
}
