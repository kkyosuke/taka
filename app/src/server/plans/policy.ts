import {
  isPlanId,
  planCatalog,
  type PlanId,
  type PlanLimits,
} from "../../shared/plans.ts";

export {
  isPlanId,
  planCatalog,
  planIds,
  planList,
  planUsageStatus,
  formatStorageBytes,
} from "../../shared/plans.ts";
export type {
  PlanDefinition,
  PlanId,
  PlanLimits,
  PlanUsageState,
  PlanUsageStatus,
} from "../../shared/plans.ts";

// Capacity and resource limits are aggregated per board, not per project, task, or uploader.
export type BoardPlan = Readonly<
  {
    id: PlanId;
    name: string;
    summary: string;
  } & PlanLimits
>;

function validateLimit(value: number | null, label: string): number | null {
  if (
    value !== null &&
    (!Number.isSafeInteger(value) || value < 0)
  )
    throw new RangeError(`Invalid ${label} limit`);
  return value;
}

export function resolveBoardPlan(
  planId: PlanId = "free",
  overrides?: Partial<PlanLimits>,
): BoardPlan {
  if (!isPlanId(planId)) throw new RangeError("Invalid board plan id");
  const definition = planCatalog[planId];
  return Object.freeze({
    id: definition.id,
    name: definition.name,
    summary: definition.summary,
    attachmentStorageLimitBytes: validateLimit(
      overrides?.attachmentStorageLimitBytes !== undefined
        ? overrides.attachmentStorageLimitBytes
        : definition.limits.attachmentStorageLimitBytes,
      "attachment storage",
    ),
    monthlyAiCallsLimit: validateLimit(
      overrides?.monthlyAiCallsLimit !== undefined
        ? overrides.monthlyAiCallsLimit
        : definition.limits.monthlyAiCallsLimit,
      "monthly AI calls",
    ),
    activeScheduleLimit: validateLimit(
      overrides?.activeScheduleLimit !== undefined
        ? overrides.activeScheduleLimit
        : definition.limits.activeScheduleLimit,
      "active schedule",
    ),
    activeAgentLimit: validateLimit(
      overrides?.activeAgentLimit !== undefined
        ? overrides.activeAgentLimit
        : definition.limits.activeAgentLimit,
      "active agent",
    ),
  });
}

// Generic count predicate used for schedules, agents, AI calls, and attachment bytes.
// Zero (read/no growth) and negative (release) never consume capacity.
export function allowsCountAddition(
  limit: number | null,
  currentCount: number,
  delta = 1,
): boolean {
  if (
    !Number.isSafeInteger(currentCount) ||
    currentCount < 0 ||
    !Number.isSafeInteger(delta)
  )
    throw new RangeError("Invalid plan usage accounting");
  return delta <= 0 || limit === null || delta <= limit - currentCount;
}

// A future attachment writer must call this using trusted board-wide usage
// and the net byte change at commit time, atomically with its reservation.
// Zero (read/no growth) and negative (release) never consume capacity.
export function allowsAttachmentStorageChange(
  plan: BoardPlan,
  usedBytes: number,
  changeBytes: number,
): boolean {
  return allowsCountAddition(
    plan.attachmentStorageLimitBytes,
    usedBytes,
    changeBytes,
  );
}

// Calendar month in Asia/Tokyo (YYYY-MM) for monthly AI usage resets.
export function jstMonth(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 7);
}
