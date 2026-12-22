// Single source of truth for board plans and their limits across server, UI, and tests.
// Keep this module free of ORM/SDK dependencies.

export const planIds = ["free", "pro"] as const;
export type PlanId = (typeof planIds)[number];

export type PlanLimits = Readonly<{
  attachmentStorageLimitBytes: number | null;
  monthlyAiCallsLimit: number | null;
  activeScheduleLimit: number | null;
  activeAgentLimit: number | null;
}>;

export type PlanDefinition = Readonly<{
  id: PlanId;
  name: string;
  summary: string;
  limits: PlanLimits;
}>;

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

export const planCatalog: Readonly<Record<PlanId, PlanDefinition>> = Object.freeze({
  free: Object.freeze({
    id: "free",
    name: "無料",
    summary: "個人利用や少数の AI 連携を試すための標準プラン",
    limits: Object.freeze({
      attachmentStorageLimitBytes: 50 * MiB,
      monthlyAiCallsLimit: 30,
      activeScheduleLimit: 5,
      activeAgentLimit: 3,
    }),
  }),
  pro: Object.freeze({
    id: "pro",
    name: "Pro",
    summary: "複数の AI や定期タスク、相棒 AI を本格的に活用するプラン",
    limits: Object.freeze({
      attachmentStorageLimitBytes: 5 * GiB,
      monthlyAiCallsLimit: 1000,
      activeScheduleLimit: 50,
      activeAgentLimit: 20,
    }),
  }),
});

export const planList: readonly PlanDefinition[] = Object.freeze(
  planIds.map((id) => planCatalog[id]),
);

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (planIds as readonly string[]).includes(value);
}

export function formatStorageBytes(bytes: number | null): string {
  if (bytes === null) return "未設定";
  if (bytes >= GiB && bytes % GiB === 0) return `${bytes / GiB} GB`;
  if (bytes >= MiB && bytes % MiB === 0) return `${bytes / MiB} MB`;
  if (bytes >= GiB) return `${(bytes / GiB).toFixed(1)} GB`;
  if (bytes >= MiB) return `${(bytes / MiB).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.ceil(bytes / 1024)} KB`;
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
      : Math.min(100, Math.round((used / limit) * 100));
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

