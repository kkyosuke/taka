// Single source of truth for board plans and their limits across server, UI, and tests.
// Keep this module free of ORM/SDK dependencies.

export const planIds = ["free", "pro", "premium", "apex"] as const;
export type PlanId = (typeof planIds)[number];

export const paidPlanIds = ["pro", "premium", "apex"] as const;
export type PaidPlanId = (typeof paidPlanIds)[number];

export type PlanLimits = Readonly<{
  attachmentStorageLimitBytes: number | null;
  monthlyAiCallsLimit: number | null;
  monthlyScheduledTasksLimit: number | null;
  activeAgentLimit: number | null;
}>;

export type PlanDiscount = Readonly<{
  percentOff: number;
  label: string;
  shortLabel: string;
}>;

export type PlanDefinition = Readonly<{
  id: PlanId;
  name: string;
  summary: string;
  regularMonthlyPriceYen: number;
  monthlyPriceYen: number;
  discount: PlanDiscount | null;
  limits: PlanLimits;
}>;

function releaseOffer(percentOff: number): PlanDiscount {
  const shortLabel = `${percentOff}% OFF`;
  return Object.freeze({
    percentOff,
    label: `リリース記念特典（${shortLabel}）`,
    shortLabel,
  });
}

export const introMonths = 6;
export const introNoticeDays = 30;
export const releaseDiscount = releaseOffer(30);
export const releaseHalfPriceDiscount = releaseOffer(50);

function monthlyPricing(regularMonthlyPriceYen: number, discount: PlanDiscount) {
  return Object.freeze({
    regularMonthlyPriceYen,
    monthlyPriceYen: discountedPriceYen(regularMonthlyPriceYen, discount.percentOff),
    discount,
  });
}

// Active subscriptions keep these prices, even when switching paid tiers.
export const previousPlanPrices = Object.freeze({
  pro: monthlyPricing(600, releaseHalfPriceDiscount),
  premium: monthlyPricing(1000, releaseHalfPriceDiscount),
  apex: monthlyPricing(2000, releaseHalfPriceDiscount),
});

export const stripeWebhookEvents = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
] as const;

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

export const planCatalog: Readonly<Record<PlanId, PlanDefinition>> = Object.freeze({
  free: Object.freeze({
    id: "free",
    name: "無料",
    summary: "個人利用や少数の AI 連携を試すための標準プラン",
    regularMonthlyPriceYen: 0,
    monthlyPriceYen: 0,
    discount: null,
    limits: Object.freeze({
      attachmentStorageLimitBytes: 50 * MiB,
      monthlyAiCallsLimit: 30,
      monthlyScheduledTasksLimit: 10,
      activeAgentLimit: 2,
    }),
  }),
  pro: Object.freeze({
    id: "pro",
    name: "Pro",
    summary: "複数の AI や定期タスク、相棒 AI を本格的に活用するプラン",
    ...monthlyPricing(600, releaseDiscount),
    limits: Object.freeze({
      attachmentStorageLimitBytes: 1 * GiB,
      monthlyAiCallsLimit: 300,
      monthlyScheduledTasksLimit: 30,
      activeAgentLimit: 5,
    }),
  }),
  premium: Object.freeze({
    id: "premium",
    name: "Premium",
    summary: "多数の AI 連携や定期タスクの自動生成を余裕をもって活用する上位プラン",
    ...monthlyPricing(2000, releaseDiscount),
    limits: Object.freeze({
      attachmentStorageLimitBytes: 5 * GiB,
      monthlyAiCallsLimit: 1000,
      monthlyScheduledTasksLimit: null,
      activeAgentLimit: 10,
    }),
  }),
  apex: Object.freeze({
    id: "apex",
    name: "Apex",
    summary: "大人数の共有プロジェクトや長時間の音声会話、多数の AI を本格運用する最上位プラン",
    ...monthlyPricing(6000, releaseDiscount),
    limits: Object.freeze({
      attachmentStorageLimitBytes: 20 * GiB,
      monthlyAiCallsLimit: 3000,
      monthlyScheduledTasksLimit: null,
      activeAgentLimit: 25,
    }),
  }),
});

export type LiveVoicePlanPolicy = Readonly<{
  maxDurationSec: number;
  aiCallCost: number;
}>;

// Live Voice sessions consume continuous bidirectional audio tokens, so duration
// scales by plan tier and each session consumes weighted monthly AI quota.
export const liveVoicePlanPolicy: Readonly<Record<PlanId, LiveVoicePlanPolicy>> = Object.freeze({
  free: Object.freeze({ maxDurationSec: 60, aiCallCost: 2 }),
  pro: Object.freeze({ maxDurationSec: 120, aiCallCost: 2 }),
  premium: Object.freeze({ maxDurationSec: 180, aiCallCost: 2 }),
  apex: Object.freeze({ maxDurationSec: 180, aiCallCost: 2 }),
});

export function resolveLiveVoicePolicy(planId: unknown = "free"): LiveVoicePlanPolicy {
  return liveVoicePlanPolicy[resolvePlanId(planId)];
}

export const planList: readonly PlanDefinition[] = Object.freeze(
  planIds.map((id) => planCatalog[id]),
);

export const previousPlanList: readonly PlanDefinition[] = Object.freeze(
  planList.map((plan) =>
    plan.id === "free" ? plan : Object.freeze({ ...plan, ...previousPlanPrices[plan.id] }),
  ),
);

export const regularPlanList: readonly PlanDefinition[] = Object.freeze(
  planList.map((plan) => Object.freeze({
    ...plan,
    monthlyPriceYen: plan.regularMonthlyPriceYen,
    discount: null,
  })),
);

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (planIds as readonly string[]).includes(value);
}

export function isPaidPlanId(value: unknown): value is PaidPlanId {
  return typeof value === "string" && (paidPlanIds as readonly string[]).includes(value);
}

export function resolvePlanId(
  value: unknown,
  fallback: PlanId = "free",
): PlanId {
  return isPlanId(value) ? value : fallback;
}

export function formatPlanPriceYen(yen: number): string {
  return yen <= 0 ? "無料" : `¥${yen.toLocaleString("ja-JP")}／月`;
}

export function discountedPriceYen(regularYen: number, percentOff: number): number {
  if (!Number.isFinite(regularYen) || regularYen <= 0) return 0;
  if (!Number.isFinite(percentOff) || percentOff <= 0) return Math.round(regularYen);
  if (percentOff >= 100) return 0;
  return Math.round((regularYen * (100 - percentOff)) / 100);
}

export function hasPlanDiscount(
  plan: Pick<PlanDefinition, "regularMonthlyPriceYen" | "monthlyPriceYen" | "discount">,
): boolean {
  return (
    plan.discount !== null &&
    plan.discount.percentOff > 0 &&
    plan.regularMonthlyPriceYen > plan.monthlyPriceYen
  );
}

export function nextUpgradePlanId(planId: PlanId): PlanId | null {
  const index = planIds.indexOf(planId);
  return index >= 0 && index + 1 < planIds.length ? planIds[index + 1]! : null;
}

export function supportsInstructionLearning(planId: PlanId): boolean {
  return planId === "premium" || planId === "apex";
}

export function formatStorageBytes(bytes: number | null): string {
  if (bytes === null) return "未設定";
  if (bytes >= GiB && bytes % GiB === 0) return `${bytes / GiB} GB`;
  if (bytes >= MiB && bytes % MiB === 0) return `${bytes / MiB} MB`;
  if (bytes >= GiB) return `${(Math.floor((bytes * 10) / GiB) / 10).toFixed(1)} GB`;
  if (bytes >= MiB) return `${(Math.floor((bytes * 10) / MiB) / 10).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.floor(bytes / 1024)} KB`;
  return `${bytes.toLocaleString("ja-JP")} バイト`;
}

export type PlanUsageState = "ok" | "warning" | "reached" | "over";

export type PlanUsageStatus = Readonly<{
  remaining: number | null;
  overBy: number;
  percent: number;
  state: PlanUsageState;
}>;

export function planUsageStatus(
  used: number,
  limit: number | null,
): PlanUsageStatus {
  if (limit === null) {
    return { remaining: null, overBy: 0, percent: 0, state: "ok" };
  }
  const remaining = Math.max(0, limit - used);
  const overBy = Math.max(0, used - limit);
  const percent =
    limit === 0
      ? used > 0
        ? 100
        : 0
      : used >= limit
        ? 100
        : Math.floor((used * 100) / limit);
  const state: PlanUsageState =
    overBy > 0
      ? "over"
      : remaining === 0
        ? "reached"
        : percent >= 80
          ? "warning"
          : "ok";
  return { remaining, overBy, percent, state };
}
