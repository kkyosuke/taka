// Single source of truth for board plans and their limits across server, UI, and tests.
// Keep this module free of ORM/SDK dependencies.

export const planIds = ["free", "standard", "pro", "apex"] as const;
export type PlanId = (typeof planIds)[number];

export const paidPlanIds = ["standard", "pro", "apex"] as const;
export type PaidPlanId = (typeof paidPlanIds)[number];

export type PlanLimits = Readonly<{
  attachmentStorageLimitBytes: number | null;
  monthlyAiCallsLimit: number | null;
  monthlyLiveSecondsLimit: number | null;
  liveSessionMaxSeconds: number | null;
  monthlyScheduledTasksLimit: number | null;
  activeAgentLimit: number | null;
  sharedProjectsLimit: number | null;
  projectMembersLimit: number | null;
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
  standard: monthlyPricing(600, releaseHalfPriceDiscount),
  pro: monthlyPricing(1000, releaseHalfPriceDiscount),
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
    summary: "個人利用や少数の AI 連携・相棒 AI を試すための標準プラン",
    regularMonthlyPriceYen: 0,
    monthlyPriceYen: 0,
    discount: null,
    limits: Object.freeze({
      attachmentStorageLimitBytes: 50 * MiB,
      monthlyAiCallsLimit: 30,
      monthlyLiveSecondsLimit: 180,
      liveSessionMaxSeconds: 180,
      monthlyScheduledTasksLimit: 10,
      activeAgentLimit: 2,
      sharedProjectsLimit: 1,
      projectMembersLimit: 2,
    }),
  }),
  standard: Object.freeze({
    id: "standard",
    name: "Standard",
    summary: "共有・定期タスク・複数 AI 連携をフルに使い、相棒 AI はお試し枠で使うプラン",
    ...monthlyPricing(500, releaseDiscount),
    limits: Object.freeze({
      attachmentStorageLimitBytes: 5 * GiB,
      monthlyAiCallsLimit: 30,
      monthlyLiveSecondsLimit: 180,
      liveSessionMaxSeconds: 180,
      monthlyScheduledTasksLimit: null,
      activeAgentLimit: 25,
      sharedProjectsLimit: null,
      projectMembersLimit: 50,
    }),
  }),
  pro: Object.freeze({
    id: "pro",
    name: "Pro",
    summary: "全機能に加えて相棒 AI・音声会話・指示の自動学習を日常的に活用するプラン",
    ...monthlyPricing(2000, releaseDiscount),
    limits: Object.freeze({
      attachmentStorageLimitBytes: 10 * GiB,
      monthlyAiCallsLimit: 150,
      monthlyLiveSecondsLimit: 900,
      liveSessionMaxSeconds: 300,
      monthlyScheduledTasksLimit: null,
      activeAgentLimit: 25,
      sharedProjectsLimit: null,
      projectMembersLimit: 50,
    }),
  }),
  apex: Object.freeze({
    id: "apex",
    name: "Apex",
    summary: "相棒 AI・長時間の音声会話・大容量保存を最大限に活用する最上位プラン",
    ...monthlyPricing(6000, releaseDiscount),
    limits: Object.freeze({
      attachmentStorageLimitBytes: 20 * GiB,
      monthlyAiCallsLimit: 450,
      monthlyLiveSecondsLimit: 2700,
      liveSessionMaxSeconds: 600,
      monthlyScheduledTasksLimit: null,
      activeAgentLimit: 25,
      sharedProjectsLimit: null,
      projectMembersLimit: 50,
    }),
  }),
});

export type LiveVoicePlanPolicy = Readonly<{
  maxDurationSec: number;
  monthlySecondsLimit: number | null;
}>;

// Live Voice sessions are metered by elapsed conversation seconds against each plan's
// dedicated monthly allowance and per-session duration cap (separate from chat AI calls).
export const liveVoicePlanPolicy: Readonly<Record<PlanId, LiveVoicePlanPolicy>> = Object.freeze({
  free: Object.freeze({
    maxDurationSec: planCatalog.free.limits.liveSessionMaxSeconds!,
    monthlySecondsLimit: planCatalog.free.limits.monthlyLiveSecondsLimit,
  }),
  standard: Object.freeze({
    maxDurationSec: planCatalog.standard.limits.liveSessionMaxSeconds!,
    monthlySecondsLimit: planCatalog.standard.limits.monthlyLiveSecondsLimit,
  }),
  pro: Object.freeze({
    maxDurationSec: planCatalog.pro.limits.liveSessionMaxSeconds!,
    monthlySecondsLimit: planCatalog.pro.limits.monthlyLiveSecondsLimit,
  }),
  apex: Object.freeze({
    maxDurationSec: planCatalog.apex.limits.liveSessionMaxSeconds!,
    monthlySecondsLimit: planCatalog.apex.limits.monthlyLiveSecondsLimit,
  }),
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
  return planId === "pro" || planId === "apex";
}

export function planVisualSpec(planId: PlanId): string {
  switch (planId) {
    case "standard":
      return "星バッジ・オーロラ演出";
    case "pro":
      return "王冠バッジ・豪華オーロラ演出";
    case "apex":
      return "頂点クレスト・プリズム最上位演出";
    default:
      return "標準";
  }
}

export function formatDurationSeconds(seconds: number | null): string {
  if (seconds === null) return "無制限";
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 分";
  const safe = Math.floor(seconds);
  if (safe === 0) return "0 分";
  const minutes = Math.floor(safe / 60);
  const rem = safe % 60;
  if (rem === 0) return `${minutes.toLocaleString("ja-JP")} 分`;
  if (minutes === 0) return `${rem} 秒`;
  return `${minutes.toLocaleString("ja-JP")} 分 ${rem} 秒`;
}

export function formatStorageBytes(bytes: number | null): string {
  if (bytes === null) return "未設定";
  if (bytes >= GiB && bytes % GiB === 0) return `${bytes / GiB} GB`;
  if (bytes >= GiB) return `${(Math.floor((bytes * 10) / GiB) / 10).toFixed(1)} GB`;
  if (bytes >= MiB && bytes % MiB === 0) return `${bytes / MiB} MB`;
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
