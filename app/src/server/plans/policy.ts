import {
  isPlanId,
  planCatalog,
  type PlanId,
  type PlanLimits,
} from "../../shared/plans.ts";

export {
  releaseDiscount,
  releaseHalfPriceDiscount,
  discountedPriceYen,
  formatDurationSeconds,
  formatPlanPriceYen,
  hasPlanDiscount,
  isPaidPlanId,
  isPlanId,
  liveVoicePlanPolicy,
  nextUpgradePlanId,
  paidPlanIds,
  planCatalog,
  planIds,
  planList,
  planUsageStatus,
  planVisualSpec,
  resolveLiveVoicePolicy,
  resolvePlanId,
  formatStorageBytes,
  supportsInstructionLearning,
} from "../../shared/plans.ts";
export type {
  LiveVoicePlanPolicy,
  PaidPlanId,
  PlanDefinition,
  PlanDiscount,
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
    regularMonthlyPriceYen: number;
    monthlyPriceYen: number;
    discount: import("../../shared/plans.ts").PlanDiscount | null;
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
    regularMonthlyPriceYen: definition.regularMonthlyPriceYen,
    monthlyPriceYen: definition.monthlyPriceYen,
    discount: definition.discount,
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
    monthlyLiveSecondsLimit: validateLimit(
      overrides?.monthlyLiveSecondsLimit !== undefined
        ? overrides.monthlyLiveSecondsLimit
        : definition.limits.monthlyLiveSecondsLimit,
      "monthly live seconds",
    ),
    liveSessionMaxSeconds: validateLimit(
      overrides?.liveSessionMaxSeconds !== undefined
        ? overrides.liveSessionMaxSeconds
        : definition.limits.liveSessionMaxSeconds,
      "live session max seconds",
    ),
    monthlyScheduledTasksLimit: validateLimit(
      overrides?.monthlyScheduledTasksLimit !== undefined
        ? overrides.monthlyScheduledTasksLimit
        : definition.limits.monthlyScheduledTasksLimit,
      "monthly scheduled tasks",
    ),
    activeAgentLimit: validateLimit(
      overrides?.activeAgentLimit !== undefined
        ? overrides.activeAgentLimit
        : definition.limits.activeAgentLimit,
      "active agent",
    ),
    sharedProjectsLimit: validateLimit(
      overrides?.sharedProjectsLimit !== undefined
        ? overrides.sharedProjectsLimit
        : definition.limits.sharedProjectsLimit,
      "shared projects",
    ),
    projectMembersLimit: validateLimit(
      overrides?.projectMembersLimit !== undefined
        ? overrides.projectMembersLimit
        : definition.limits.projectMembersLimit,
      "project members",
    ),
  });
}

// Generic count predicate used for scheduled tasks, agents, AI calls, and attachment bytes.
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
// and reject any write that increases stored bytes above a configured limit.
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

const JST_OFFSET_MS = 9 * 3600000;

// Calendar month in Asia/Tokyo (YYYY-MM) for monthly AI and scheduled-task resets.
export function jstMonth(now = new Date()): string {
  return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 7);
}

// Exact half-open UTC epoch-ms interval [startMs, endMs) for the JST calendar month containing `now`.
export function jstMonthBounds(now = new Date()): Readonly<{
  month: string;
  startMs: number;
  endMs: number;
}> {
  const month = jstMonth(now);
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const startMs = Date.UTC(year, m - 1, 1) - JST_OFFSET_MS;
  const endMs = Date.UTC(year, m, 1) - JST_OFFSET_MS;
  return { month, startMs, endMs };
}
