"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatBillingCurrencyAmount,
  formatBillingDate,
  formatCardBrand,
  invoiceStatusLabel,
  type BillingInvoice,
  type BillingInvoicesResponse,
  type BillingPortalFlow,
  type BillingPaymentMethod,
  type BoardBillingSummary,
  type BoardUsage,
} from "@/shared/billing";
import {
  formatDurationSeconds,
  formatPlanPriceYen,
  formatStorageBytes,
  hasPlanDiscount,
  isPaidPlanId,
  nextUpgradePlanId,
  planCatalog,
  planList,
  previousPlanList,
  regularPlanList,
  introMonths,
  releaseDiscount,
  planUsageStatus,
  planVisualSpec,
  supportsInstructionLearning,
  type PlanDefinition,
  type PlanDiscount,
  type PlanId,
  type PlanLimits,
  type PlanUsageState,
} from "@/shared/plans";
import { REFUND_POLICY_PATH } from "@/shared/tokushoho";
import {
  BusyButton,
  PlanInvoicesSkeleton,
  PlanPaymentSkeleton,
} from "@/ui/loading-ui";
import { showErrorToast, showInfoToast, showSuccessToast } from "@/ui/toast-ui";

export type PlanUsageData = Readonly<
  Omit<BoardUsage, "monthlyLiveSeconds" | "monthlyLiveSecondsMonth" | "sharedProjects"> & {
    monthlyLiveSeconds?: number;
    monthlyLiveSecondsMonth?: string;
    sharedProjects?: number;
  }
>;

export type PlanBillingData = Readonly<
  Omit<BoardBillingSummary, "usesPreviousPricing" | "offer" | "introEndsAt"> & {
    usesPreviousPricing?: boolean;
    offer?: BoardBillingSummary["offer"];
    introEndsAt?: string | null;
  }
>;

export type PlanSummaryData = Readonly<
  {
    id: PlanId;
    name: string;
    summary: string;
    regularMonthlyPriceYen?: number;
    monthlyPriceYen?: number;
    discount?: PlanDiscount | null;
    usage: PlanUsageData;
    billing?: PlanBillingData;
  } & PlanLimits
>;

export type BoardPlanSectionMode = "all" | "plan" | "usage";

const defaultBilling: PlanBillingData = {
  mode: "direct",
  status: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  hasCustomer: false,
  managedByStripe: false,
};

const usageSymbols = {
  monthlyAiCallsLimit: "M14 9a1 1 0 0 0-1-1H6l-3 3V4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v5Zm-5 3h11a1 1 0 0 1 1 1v8l-4-3H9a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Z",
  monthlyLiveSecondsLimit: "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6",
  activeAgentLimit: "M12 3v4M10 3h4M7 7h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3ZM2 12v3m20-3v3M9 12v2m6-2v2M10 17h4",
  sharedProjectsLimit: "M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 20v-1a7 5 0 0 1 14 0v1M16 4a4 4 0 0 1 0 8m2 3q4 1 4 5",
  monthlyScheduledTasksLimit: "M4 6h16v15H4zM4 10h16M8 3v5M16 3v5M8 14h2M14 14h2",
  attachmentStorageLimitBytes: "M20 6a8 3 0 1 1-16 0 8 3 0 1 1 16 0ZM4 6v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0",
} satisfies Partial<Record<keyof PlanLimits, string>>;

type MetricRow = Readonly<{
  key: keyof typeof usageSymbols;
  label: string;
  shortLabel: string;
  usedText: string;
  limitText: string;
  nextLimitText: string | null;
  remainingText: string;
  percent: number;
  unlimited: boolean;
  state: PlanUsageState;
}>;

function isOverLimit(used: number, limit: number | null) {
  return limit !== null && used > limit;
}

function formatCountLimit(limit: number | null, unit: string): string {
  return limit === null
    ? "無制限"
    : `${limit.toLocaleString("ja-JP")} ${unit}`;
}

function PlanComparison({ plan, previous }: { plan: PlanDefinition; previous?: PlanDefinition }) {
  const summary: Record<PlanId, string> = {
    free: plan.summary,
    standard: "無料より共有・定期・AI エージェントをフル解放（相棒 AI はお試し枠）",
    pro: "Standard ＋ 相棒 AI・音声会話の拡張と指示の自動学習",
    apex: "Pro ＋ 相棒 AI・音声会話・保存容量をさらに拡張",
  };
  const learning = supportsInstructionLearning(plan.id);
  function row(label: string, value: string, gain = false) {
    return (
      <li>
        <span>{label}</span>
        {gain ? (
          <strong className="plan-gain">
            <span aria-hidden="true">↑ </span>
            <span className="plan-gain-label">{previous?.name} より拡大 </span>
            {value}
          </strong>
        ) : <span>{value}</span>}
      </li>
    );
  }
  function limit(label: string, key: keyof PlanLimits, format: (n: number) => string) {
    const value = plan.limits[key];
    const prior = previous?.limits[key];
    const gain = prior != null && (value === null || value > prior);
    return row(label, value === null ? "無制限" : format(value), gain);
  }
  return (
    <>
      <small>{summary[plan.id]}</small>
      <ul className="plan-specs">
        {limit("AI エージェント", "activeAgentLimit", n => formatCountLimit(n, "体"))}
        {limit("相棒 AI／月", "monthlyAiCallsLimit", n => formatCountLimit(n, "回"))}
        {limit("音声会話／月", "monthlyLiveSecondsLimit", formatDurationSeconds)}
        {limit("音声上限／回", "liveSessionMaxSeconds", formatDurationSeconds)}
        {limit("保存容量", "attachmentStorageLimitBytes", formatStorageBytes)}
        {limit("定期タスク作成", "monthlyScheduledTasksLimit", n => formatCountLimit(n, "件／月"))}
        {limit("共有プロジェクト", "sharedProjectsLimit", n => formatCountLimit(n, "件"))}
        {limit("共有メンバー／件", "projectMembersLimit", n => formatCountLimit(n, "名"))}
        {row("修正依頼からの自動学習", learning ? "対応" : "対象外",
          learning && previous !== undefined && !supportsInstructionLearning(previous.id))}
        {row("プラン演出", planVisualSpec(plan.id))}
      </ul>
    </>
  );
}

function formatPeriodRange(start: string | null, end: string | null): string | null {
  const s = formatBillingDate(start);
  const e = formatBillingDate(end);
  if (s && e) return `${s} 〜 ${e}`;
  return s ?? e;
}

export function buildPlanMetrics(plan: PlanSummaryData): MetricRow[] {
  const { usage } = plan;
  const nextId = nextUpgradePlanId(plan.id);
  const nextLimits = nextId ? planCatalog[nextId].limits : null;
  const fallbackLimits = planCatalog[plan.id].limits;

  const liveSecondsUsed = usage.monthlyLiveSeconds ?? 0;
  const liveSecondsMonth = usage.monthlyLiveSecondsMonth ?? usage.monthlyAiCallsMonth;
  const liveSecondsLimit =
    plan.monthlyLiveSecondsLimit !== undefined
      ? plan.monthlyLiveSecondsLimit
      : fallbackLimits.monthlyLiveSecondsLimit;
  const sharedProjectsUsed = usage.sharedProjects ?? 0;
  const sharedProjectsLimit =
    plan.sharedProjectsLimit !== undefined
      ? plan.sharedProjectsLimit
      : fallbackLimits.sharedProjectsLimit;

  const ai = planUsageStatus(usage.monthlyAiCalls, plan.monthlyAiCallsLimit);
  const live = planUsageStatus(liveSecondsUsed, liveSecondsLimit);
  const agents = planUsageStatus(usage.activeAgents, plan.activeAgentLimit);
  const shared = planUsageStatus(sharedProjectsUsed, sharedProjectsLimit);
  const scheduled = planUsageStatus(
    usage.monthlyScheduledTasks,
    plan.monthlyScheduledTasksLimit,
  );
  const storage = planUsageStatus(
    usage.attachmentStorageBytes,
    plan.attachmentStorageLimitBytes,
  );

  function countRemaining(
    status: ReturnType<typeof planUsageStatus>,
    unit: string,
  ): string {
    if (status.remaining === null) return "上限なし";
    if (status.overBy > 0) {
      return `${status.overBy.toLocaleString("ja-JP")} ${unit}超過中`;
    }
    if (status.remaining === 0) return `上限到達（残り 0 ${unit}）`;
    return `上限まであと ${status.remaining.toLocaleString("ja-JP")} ${unit}`;
  }

  function durationRemaining(
    status: ReturnType<typeof planUsageStatus>,
  ): string {
    if (status.remaining === null) return "上限なし";
    if (status.overBy > 0) {
      return `${formatDurationSeconds(status.overBy)}超過中`;
    }
    if (status.remaining === 0) return "上限到達（残り 0 秒）";
    return `上限まで残り ${formatDurationSeconds(status.remaining)}`;
  }

  function storageRemaining(
    status: ReturnType<typeof planUsageStatus>,
  ): string {
    if (status.remaining === null) return "上限なし";
    if (status.overBy > 0) {
      return `${formatStorageBytes(status.overBy)} 超過中`;
    }
    if (status.remaining === 0) return "上限到達（残り 0 バイト）";
    return `上限まで残り ${formatStorageBytes(status.remaining)}`;
  }

  return [
    {
      key: "monthlyAiCallsLimit",
      label: `相棒 AI（${usage.monthlyAiCallsMonth}）`,
      shortLabel: "相棒 AI",
      usedText: `${usage.monthlyAiCalls.toLocaleString("ja-JP")} 回`,
      limitText: formatCountLimit(plan.monthlyAiCallsLimit, "回"),
      nextLimitText: nextLimits
        ? formatCountLimit(nextLimits.monthlyAiCallsLimit, "回")
        : null,
      remainingText: countRemaining(ai, "回"),
      percent: ai.percent,
      unlimited: plan.monthlyAiCallsLimit === null,
      state: ai.state,
    },
    {
      key: "monthlyLiveSecondsLimit",
      label: `リアルタイム音声会話（${liveSecondsMonth}）`,
      shortLabel: "リアルタイム音声会話",
      usedText: formatDurationSeconds(liveSecondsUsed),
      limitText: formatDurationSeconds(liveSecondsLimit),
      nextLimitText: nextLimits
        ? formatDurationSeconds(nextLimits.monthlyLiveSecondsLimit)
        : null,
      remainingText: durationRemaining(live),
      percent: live.percent,
      unlimited: liveSecondsLimit === null,
      state: live.state,
    },
    {
      key: "activeAgentLimit",
      label: "有効な AI エージェント",
      shortLabel: "AI エージェント",
      usedText: `${usage.activeAgents.toLocaleString("ja-JP")} 体`,
      limitText: formatCountLimit(plan.activeAgentLimit, "体"),
      nextLimitText: nextLimits
        ? formatCountLimit(nextLimits.activeAgentLimit, "体")
        : null,
      remainingText: countRemaining(agents, "体"),
      percent: agents.percent,
      unlimited: plan.activeAgentLimit === null,
      state: agents.state,
    },
    {
      key: "sharedProjectsLimit",
      label: "共有中のプロジェクト",
      shortLabel: "共有プロジェクト",
      usedText: `${sharedProjectsUsed.toLocaleString("ja-JP")} 件`,
      limitText: formatCountLimit(sharedProjectsLimit, "件"),
      nextLimitText: nextLimits
        ? formatCountLimit(nextLimits.sharedProjectsLimit, "件")
        : null,
      remainingText: countRemaining(shared, "件"),
      percent: shared.percent,
      unlimited: sharedProjectsLimit === null,
      state: shared.state,
    },
    {
      key: "monthlyScheduledTasksLimit",
      label: `定期タスクの自動作成（${usage.monthlyScheduledTasksMonth}）`,
      shortLabel: "定期タスク自動作成",
      usedText: `${usage.monthlyScheduledTasks.toLocaleString("ja-JP")} 件`,
      limitText: formatCountLimit(plan.monthlyScheduledTasksLimit, "件"),
      nextLimitText: nextLimits
        ? formatCountLimit(nextLimits.monthlyScheduledTasksLimit, "件")
        : null,
      remainingText: countRemaining(scheduled, "件"),
      percent: scheduled.percent,
      unlimited: plan.monthlyScheduledTasksLimit === null,
      state: scheduled.state,
    },
    {
      key: "attachmentStorageLimitBytes",
      label: "添付ファイル保存容量",
      shortLabel: "添付保存容量",
      usedText: formatStorageBytes(usage.attachmentStorageBytes),
      limitText: formatStorageBytes(plan.attachmentStorageLimitBytes),
      nextLimitText: nextLimits
        ? formatStorageBytes(nextLimits.attachmentStorageLimitBytes)
        : null,
      remainingText: storageRemaining(storage),
      percent: storage.percent,
      unlimited: plan.attachmentStorageLimitBytes === null,
      state: storage.state,
    },
  ];
}

export function planMenuValue(plan: PlanSummaryData): string {
  if (plan.billing?.status === "past_due") return `${plan.name}・お支払い要確認`;
  if (plan.billing?.managedByStripe && plan.billing.cancelAtPeriodEnd) {
    return `${plan.name}・解約予約中`;
  }
  const metrics = buildPlanMetrics(plan);
  if (metrics.some((m) => m.state === "over")) return `${plan.name}・上限超過中`;
  if (metrics.some((m) => m.state === "reached")) return `${plan.name}・上限到達`;
  return plan.name;
}

function PlanDialogHeader({ id, title, disabled, close }: {
  id: string;
  title: string;
  disabled?: boolean;
  close: () => void;
}) {
  return (
    <div className="plan-dialog-head">
      <h3 id={id} className="plan-dialog-title">{title}</h3>
      <button type="button" className="dialog-dismiss" aria-label="閉じる"
        disabled={disabled} onClick={close}>×</button>
    </div>
  );
}

export default function BoardPlanPanel({
  boardId,
  plan,
  busy = false,
  headingLevel = "h2",
  section = "all",
  refresh,
}: {
  boardId?: string;
  plan: PlanSummaryData;
  busy?: boolean;
  headingLevel?: "h2" | "h3";
  section?: BoardPlanSectionMode;
  refresh?: () => void;
}) {
  const chooser = useRef<HTMLDialogElement>(null);
  const cancelDialog = useRef<HTMLDialogElement>(null);
  const invoiceDialog = useRef<HTMLDialogElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const lastOpener = useRef<HTMLElement | null>(null);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const [currentPlan, setCurrentPlan] = useState(plan);
  const [selectedId, setSelectedId] = useState<PlanId>(plan.id);
  const [saving, setSaving] = useState(false);
  const [portalOpening, setPortalOpening] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [activeInvoice, setActiveInvoice] = useState<BillingInvoice | null>(null);
  const autoSyncedKey = useRef<string | null>(null);

  const initialBilling = plan.billing ?? defaultBilling;
  const initialShowBillingDetails =
    section !== "usage" &&
    Boolean(boardId) &&
    initialBilling.mode === "stripe" &&
    (initialBilling.hasCustomer || initialBilling.managedByStripe);
  const [invoicesState, setInvoicesState] = useState<
    "idle" | "loading" | "loaded" | "error"
  >(() => (initialShowBillingDetails ? "loading" : "idle"));
  const [invoices, setInvoices] = useState<readonly BillingInvoice[]>([]);
  const [paymentMethod, setPaymentMethod] =
    useState<BillingPaymentMethod | null>(null);
  const [invoicesError, setInvoicesError] = useState("");

  useEffect(() => {
    setCurrentPlan(plan);
  }, [plan]);

  useEffect(() => {
    if (
      typeof document !== "undefined" &&
      document.body.hasAttribute("data-authenticated")
    ) {
      document.body.dataset.plan = currentPlan.id;
    }
  }, [currentPlan.id]);

  useEffect(() => {
    setSelectedId(plan.id);
  }, [plan.id]);

  const billing = currentPlan.billing ?? defaultBilling;
  const availablePlans = billing.usesPreviousPricing ? previousPlanList
    : billing.offer === "regular" ? regularPlanList : planList;
  const introEnd = billing.offer === "intro" ? formatBillingDate(billing.introEndsAt ?? null) : null;
  const currentCatalog = availablePlans.find(({ id }) => id === currentPlan.id)!;
  const currentPriceYen =
    currentPlan.monthlyPriceYen ?? currentCatalog.monthlyPriceYen;
  const currentRegularPriceYen =
    currentPlan.regularMonthlyPriceYen ?? currentCatalog.regularMonthlyPriceYen;
  const currentDiscount =
    currentPlan.discount !== undefined
      ? currentPlan.discount
      : currentCatalog.discount;
  const currentHasDiscount = hasPlanDiscount({
    regularMonthlyPriceYen: currentRegularPriceYen,
    monthlyPriceYen: currentPriceYen,
    discount: currentDiscount,
  });
  const isStripe = billing.mode === "stripe";
  const isUnavailable = billing.mode === "unavailable";
  const managedByStripe = isStripe && billing.managedByStripe;
  const isPastDue = isStripe && billing.status === "past_due";
  const periodEndLabel = formatBillingDate(billing.currentPeriodEnd);

  const showPlanControls = section !== "usage";
  const showUsageStats = section !== "plan";
  const showBillingDetails =
    showPlanControls &&
    Boolean(boardId) &&
    isStripe &&
    (billing.hasCustomer || managedByStripe);

  const invoicesAbortRef = useRef<AbortController | null>(null);
  const invoicesSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      invoicesAbortRef.current?.abort();
    };
  }, []);

  const loadInvoices = useCallback(async (signal?: AbortSignal) => {
    invoicesAbortRef.current?.abort();
    const controller = new AbortController();
    invoicesAbortRef.current = controller;
    const seq = ++invoicesSeqRef.current;
    const abortFromParent = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        controller.abort();
        return;
      }
      signal.addEventListener("abort", abortFromParent, { once: true });
    }
    setInvoicesState("loading");
    setInvoicesError("");
    try {
      const response = await fetch("/api/billing/invoices", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (controller.signal.aborted || seq !== invoicesSeqRef.current) return;
      if (response.status === 401) {
        setInvoicesState("error");
        setInvoicesError("再ログインしてからお試しください。");
        return;
      }
      const payload = (await response.json().catch(() => null)) as
        | (BillingInvoicesResponse & { error?: string; code?: string })
        | null;
      if (controller.signal.aborted || seq !== invoicesSeqRef.current) return;
      if (payload?.code === "CONSENT_REQUIRED") {
        location.replace("/consent" + location.hash);
        return;
      }
      if (!response.ok || !payload || !Array.isArray(payload.invoices)) {
        setInvoicesState("error");
        setInvoicesError(
          payload?.error || "請求履歴を取得できませんでした。",
        );
        return;
      }
      setPaymentMethod(payload.paymentMethod ?? null);
      setInvoices(payload.invoices);
      setInvoicesState("loaded");
    } catch {
      if (controller.signal.aborted || seq !== invoicesSeqRef.current) return;
      setInvoicesState("error");
      setInvoicesError("請求履歴を取得できませんでした。通信状況をご確認ください。");
    } finally {
      signal?.removeEventListener("abort", abortFromParent);
      if (invoicesAbortRef.current === controller) {
        invoicesAbortRef.current = null;
      }
    }
  }, []);

  const syncBillingState = useCallback(
    async ({
      mode,
      signal,
    }: {
      mode: "manual" | "return_success" | "return_portal" | "overdue";
      signal?: AbortSignal;
    }) => {
      if (!boardId) return;
      if (mode === "manual") {
        setSyncing(true);
      }
      try {
        const response = await fetch("/api/billing/sync", {
          method: "POST",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ boardId }),
          signal,
        });
        if (signal?.aborted) return;
        if (response.status === 401) {
          if (mode === "manual") {
            showErrorToast("再ログインしてからお試しください。", { source: "plan" });
          }
          return;
        }
        const payload = (await response.json().catch(() => null)) as
          | {
              plan?: Omit<PlanSummaryData, "usage" | "billing">;
              usage?: PlanUsageData;
              billing?: PlanBillingData;
              synced?: boolean;
              changed?: boolean;
              error?: string;
              code?: string;
            }
          | null;
        if (signal?.aborted) return;
        if (payload?.code === "CONSENT_REQUIRED") {
          location.replace("/consent" + location.hash);
          return;
        }
        if (!response.ok || !payload?.plan || !payload.usage) {
          if (mode === "manual") {
            showErrorToast(
              payload?.error ||
                (response.status === 403
                  ? "再ログインしてからお試しください。"
                  : "契約状態を同期できませんでした。もう一度お試しください。"),
              { source: "plan" },
            );
          } else if (mode === "return_success") {
            showInfoToast(
              "お支払い手続きを受け付けました。プランの反映まで数秒かかる場合があります。",
              { source: "plan" },
            );
            refreshRef.current?.();
          } else if (mode === "return_portal") {
            showInfoToast(
              "お支払い設定から戻りました。変更内容の反映まで数秒かかる場合があります。",
              { source: "plan" },
            );
            refreshRef.current?.();
          }
          return;
        }
        setCurrentPlan((prev) => ({
          ...payload.plan!,
          usage: payload.usage!,
          billing: payload.billing ?? prev.billing,
        }));
        setSelectedId(payload.plan.id);
        if (mode === "manual") {
          showSuccessToast(
            payload.changed
              ? "Stripe の最新の契約状態を反映しました。"
              : "契約状態は最新です。",
            { source: "plan" },
          );
        } else if (mode === "return_success") {
          showSuccessToast(
            payload.changed
              ? "お支払い手続きが完了し、最新のプランを反映しました。"
              : "お支払い手続きを受け付けました。プランの反映まで数秒かかる場合があります。",
            { source: "plan" },
          );
        } else if (mode === "return_portal") {
          showSuccessToast(
            payload.changed
              ? "お支払い設定の変更を反映しました。"
              : "お支払い設定から戻りました。変更内容の反映まで数秒かかる場合があります。",
            { source: "plan" },
          );
        } else if (payload.changed) {
          showSuccessToast("最新の契約状態を反映しました。", { source: "plan" });
        }
        refreshRef.current?.();
        if (
          payload.billing?.mode === "stripe" &&
          (payload.billing.hasCustomer || payload.billing.managedByStripe)
        ) {
          void loadInvoices();
        }
      } catch {
        if (signal?.aborted) return;
        if (mode === "manual") {
          showErrorToast(
            "契約状態を同期できませんでした。通信と端末の設定をご確認ください。",
            { source: "plan" },
          );
        } else if (mode === "return_success") {
          showInfoToast(
            "お支払い手続きを受け付けました。プランの反映まで数秒かかる場合があります。",
            { source: "plan" },
          );
          refreshRef.current?.();
        } else if (mode === "return_portal") {
          showInfoToast(
            "お支払い設定から戻りました。変更内容の反映まで数秒かかる場合があります。",
            { source: "plan" },
          );
          refreshRef.current?.();
        }
      } finally {
        if (mode === "manual") setSyncing(false);
      }
    },
    [boardId, loadInvoices],
  );

  useEffect(() => {
    if (!showBillingDetails) {
      setInvoicesState("idle");
      setInvoices([]);
      setPaymentMethod(null);
      setInvoicesError("");
      return;
    }
    const controller = new AbortController();
    void loadInvoices(controller.signal);
    return () => controller.abort();
  }, [showBillingDetails, loadInvoices, billing.status, billing.cancelAtPeriodEnd, currentPlan.id]);

  // Display post-redirect billing status once, strip the query parameter cleanly,
  // and immediately reconcile with Stripe so Checkout/Portal changes never stall on a missed webhook.
  useEffect(() => {
    if (typeof window === "undefined" || section === "usage") return;
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("billing");
    if (!outcome) return;
    params.delete("billing");
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(window.history.state, "", nextUrl);
    if (outcome === "success") {
      if (isStripe && boardId) {
        showInfoToast(
          "お支払い手続きを受け付けました。最新の契約状態を確認しています…",
          { source: "plan" },
        );
        void syncBillingState({ mode: "return_success" });
      } else {
        showInfoToast(
          "お支払い手続きを受け付けました。プランの反映まで数秒かかる場合があります。",
          { source: "plan" },
        );
        refreshRef.current?.();
      }
    } else if (outcome === "cancel") {
      showInfoToast(
        "お支払い手続きをキャンセルしました。現在のプランのままご利用いただけます。",
        { source: "plan" },
      );
    } else if (outcome === "portal") {
      if (isStripe && boardId) {
        showInfoToast(
          "お支払い設定から戻りました。最新の契約状態を確認しています…",
          { source: "plan" },
        );
        void syncBillingState({ mode: "return_portal" });
      } else {
        showInfoToast(
          "お支払い設定から戻りました。変更内容の反映まで数秒かかる場合があります。",
          { source: "plan" },
        );
        refreshRef.current?.();
      }
    }
  }, [section, isStripe, boardId, syncBillingState]);

  // Auto-reconcile once if a managed subscription's currentPeriodEnd is already in the past.
  useEffect(() => {
    if (
      !showPlanControls ||
      !isStripe ||
      !boardId ||
      !managedByStripe ||
      !billing.currentPeriodEnd
    ) {
      return;
    }
    const endMs = Date.parse(billing.currentPeriodEnd);
    if (!Number.isFinite(endMs) || endMs >= Date.now() - 60_000) return;
    const key = `${boardId}:${billing.currentPeriodEnd}:${billing.status}:${billing.cancelAtPeriodEnd}`;
    if (autoSyncedKey.current === key) return;
    autoSyncedKey.current = key;
    let settled = false;
    const controller = new AbortController();
    void syncBillingState({ mode: "overdue", signal: controller.signal }).finally(
      () => {
        settled = true;
      },
    );
    return () => {
      controller.abort();
      if (!settled && autoSyncedKey.current === key) {
        autoSyncedKey.current = null;
      }
    };
  }, [
    showPlanControls,
    isStripe,
    boardId,
    managedByStripe,
    billing.currentPeriodEnd,
    billing.status,
    billing.cancelAtPeriodEnd,
    syncBillingState,
  ]);

  const usage = currentPlan.usage;
  const metrics = buildPlanMetrics(currentPlan);
  const reachedOrOver = metrics.filter(
    (m) => m.state === "reached" || m.state === "over",
  );
  const hasCurrentOverage = metrics.some((m) => m.state === "over");
  const nextPlanId = nextUpgradePlanId(currentPlan.id);
  const nextPlan = availablePlans.find(({ id }) => id === nextPlanId);
  const showUpgradePrompt =
    showUsageStats &&
    Boolean(boardId) &&
    Boolean(nextPlan) &&
    reachedOrOver.length > 0;

  const targetLimits = planCatalog[selectedId].limits;
  const exceedsTarget =
    selectedId !== currentPlan.id &&
    (isOverLimit(
      usage.attachmentStorageBytes,
      targetLimits.attachmentStorageLimitBytes,
    ) ||
      isOverLimit(usage.monthlyAiCalls, targetLimits.monthlyAiCallsLimit) ||
      isOverLimit(
        usage.monthlyLiveSeconds ?? 0,
        targetLimits.monthlyLiveSecondsLimit,
      ) ||
      isOverLimit(
        usage.monthlyScheduledTasks,
        targetLimits.monthlyScheduledTasksLimit,
      ) ||
      isOverLimit(usage.activeAgents, targetLimits.activeAgentLimit) ||
      isOverLimit(usage.sharedProjects ?? 0, targetLimits.sharedProjectsLimit));

  const freeLimits = planCatalog.free.limits;
  const exceedsFreeLimits =
    isOverLimit(
      usage.attachmentStorageBytes,
      freeLimits.attachmentStorageLimitBytes,
    ) ||
    isOverLimit(usage.monthlyAiCalls, freeLimits.monthlyAiCallsLimit) ||
    isOverLimit(
      usage.monthlyLiveSeconds ?? 0,
      freeLimits.monthlyLiveSecondsLimit,
    ) ||
    isOverLimit(
      usage.monthlyScheduledTasks,
      freeLimits.monthlyScheduledTasksLimit,
    ) ||
    isOverLimit(usage.activeAgents, freeLimits.activeAgentLimit) ||
    isOverLimit(usage.sharedProjects ?? 0, freeLimits.sharedProjectsLimit);

  const actionBusy = busy || saving || portalOpening || syncing;

  function returnTarget(): "plan" | "account" {
    if (
      typeof window !== "undefined" &&
      window.location.pathname.startsWith("/account")
    ) {
      return "account";
    }
    return "plan";
  }

  function openChoices(target: PlanId, opener?: HTMLElement | null) {
    lastOpener.current = opener ?? chooseButton.current;
    setSelectedId(target);
    const dialog = chooser.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.scrollTop = 0;
    dialog
      .querySelector<HTMLInputElement>(`input[value="${target}"]`)
      ?.focus({ preventScroll: true });
  }

  function openCancelConfirm(opener?: HTMLElement | null) {
    lastOpener.current = opener ?? cancelButton.current;
    const dialog = cancelDialog.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  function openInvoiceDetail(
    invoice: BillingInvoice,
    opener?: HTMLElement | null,
  ) {
    lastOpener.current = opener ?? null;
    setActiveInvoice(invoice);
    requestAnimationFrame(() => {
      const dialog = invoiceDialog.current;
      if (dialog && !dialog.open) {
        dialog.showModal();
        dialog.scrollTop = 0;
      }
    });
  }

  async function openBillingRedirect(
    endpoint: "/api/billing/checkout" | "/api/billing/portal",
    body: Record<string, unknown>,
    fallbackError: string,
    mode: "checkout" | "portal",
  ) {
    if (!boardId || actionBusy) return;
    if (mode === "checkout") setSaving(true);
    else setPortalOpening(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, boardId, returnTo: returnTarget() }),
      });
      if (response.status === 401) {
        showErrorToast("再ログインしてからお試しください。", { source: "plan" });
        return;
      }
      const payload = (await response.json().catch(() => null)) as
        | { url?: string; error?: string; code?: string }
        | null;
      if (payload?.code === "CONSENT_REQUIRED") {
        location.replace("/consent" + location.hash);
        return;
      }
      if (!response.ok || !payload?.url) {
        showErrorToast(
          payload?.error ||
            (response.status === 403
              ? "再ログインしてからお試しください。"
              : fallbackError),
          { source: "plan" },
        );
        return;
      }
      window.location.assign(payload.url);
    } catch {
      showErrorToast(`${fallbackError}通信と端末の設定をご確認ください。`, {
        source: "plan",
      });
    } finally {
      if (mode === "checkout") setSaving(false);
      else setPortalOpening(false);
    }
  }

  async function submitSubscriptionAction(
    action: "cancel" | "resume" | "change_plan",
    targetPlanId?: PlanId,
  ) {
    if (!boardId || actionBusy) return;
    setSaving(true);
    try {
      const response = await fetch("/api/billing/subscription", {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          boardId,
          ...(action === "change_plan" && targetPlanId
            ? { planId: targetPlanId }
            : {}),
        }),
      });
      if (response.status === 401) {
        showErrorToast("再ログインしてからお試しください。", { source: "plan" });
        return;
      }
      const payload = (await response.json().catch(() => null)) as
        | {
            plan?: Omit<PlanSummaryData, "usage" | "billing">;
            usage?: PlanUsageData;
            billing?: PlanBillingData;
            error?: string;
            code?: string;
          }
        | null;
      if (payload?.code === "CONSENT_REQUIRED") {
        location.replace("/consent" + location.hash);
        return;
      }
      if (!response.ok || !payload?.plan || !payload.usage) {
        showErrorToast(
          payload?.error ||
            (response.status === 403
              ? "再ログインしてからお試しください。"
              : "契約内容を更新できませんでした。もう一度お試しください。"),
          { source: "plan" },
        );
        return;
      }
      const nextBilling = payload.billing ?? billing;
      setCurrentPlan({
        ...payload.plan,
        usage: payload.usage,
        billing: nextBilling,
      });
      setSelectedId(payload.plan.id);
      const nextPeriodEnd = formatBillingDate(nextBilling.currentPeriodEnd);
      chooser.current?.close();
      cancelDialog.current?.close();
      if (action === "cancel") {
        showSuccessToast(
          nextPeriodEnd
            ? `${nextPeriodEnd}での解約を予約しました。期間終了前であればいつでも取り消せます。`
            : "期間終了時の解約を予約しました。期間終了前であればいつでも取り消せます。",
          { source: "plan" },
        );
      } else if (action === "resume") {
        showSuccessToast(
          "解約予約を取り消しました。引き続き自動更新でご利用いただけます。",
          { source: "plan" },
        );
      } else {
        showSuccessToast(
          `「${payload.plan.name}」プランに変更しました。差額は日割り計算され、次回請求で精算されます。`,
          { source: "plan" },
        );
      }
      refresh?.();
      if (showBillingDetails) {
        void loadInvoices();
      }
    } catch {
      showErrorToast(
        "契約内容を更新できませんでした。通信と端末の設定をご確認ください。",
        { source: "plan" },
      );
    } finally {
      setSaving(false);
    }
  }

  async function submitPlan(targetId: PlanId) {
    if (!boardId || actionBusy) return;
    if (isUnavailable) return;

    if (isStripe) {
      if (managedByStripe) {
        if (targetId === "free") {
          if (billing.cancelAtPeriodEnd) return;
          await submitSubscriptionAction("cancel");
          return;
        }
        if (targetId === currentPlan.id) {
          if (billing.cancelAtPeriodEnd) {
            await submitSubscriptionAction("resume");
          }
          return;
        }
        if (isPastDue) return;
        await submitSubscriptionAction("change_plan", targetId);
        return;
      }
      // Any board without an active Stripe subscription (including pre-Stripe direct-mode paid plans)
      // may start Stripe Checkout for Standard, Pro, or Apex.
      if (!isPaidPlanId(targetId)) return;
      await openBillingRedirect(
        "/api/billing/checkout",
        { planId: targetId },
        "お支払いページを開けませんでした。",
        "checkout",
      );
      return;
    }

    if (targetId === currentPlan.id) return;
    setSelectedId(targetId);
    setSaving(true);
    try {
      const response = await fetch("/api/account/plan", {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: targetId, boardId }),
      });
      if (response.status === 401) {
        showErrorToast("再ログインしてからお試しください。", { source: "plan" });
        return;
      }
      const payload = (await response.json().catch(() => null)) as
        | {
            plan?: Omit<PlanSummaryData, "usage" | "billing">;
            usage?: PlanUsageData;
            billing?: PlanBillingData;
            error?: string;
            code?: string;
          }
        | null;
      if (payload?.code === "CONSENT_REQUIRED") {
        location.replace("/consent" + location.hash);
        return;
      }
      if (!response.ok || !payload?.plan || !payload.usage) {
        showErrorToast(
          payload?.error ||
            (response.status === 403
              ? "再ログインしてからお試しください。"
              : "プランを変更できませんでした。もう一度お試しください。"),
          { source: "plan" },
        );
        return;
      }
      setCurrentPlan({
        ...payload.plan,
        usage: payload.usage,
        billing: payload.billing ?? billing,
      });
      setSelectedId(payload.plan.id);
      chooser.current?.close();
      showSuccessToast(`「${payload.plan.name}」プランに変更しました。`, {
        source: "plan",
      });
      refresh?.();
    } catch {
      showErrorToast(
        "プランを変更できませんでした。通信と端末の設定をご確認ください。",
        { source: "plan" },
      );
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (chooser.current?.open) void submitPlan(selectedId);
  }

  function openPaymentMethodUpdate() {
    const body: { flow?: BillingPortalFlow } = {
      flow: "payment_method_update",
    };
    void openBillingRedirect(
      "/api/billing/portal",
      body,
      "カード変更ページを開けませんでした。",
      "portal",
    );
  }

  const dialogSubmitDisabled = isStripe
    ? managedByStripe
      ? actionBusy ||
        (selectedId === "free" && billing.cancelAtPeriodEnd) ||
        (selectedId === currentPlan.id && !billing.cancelAtPeriodEnd) ||
        (selectedId !== "free" && selectedId !== currentPlan.id && isPastDue)
      : actionBusy || !isPaidPlanId(selectedId)
    : actionBusy || selectedId === currentPlan.id;

  const dialogSubmitLabel = isStripe
    ? managedByStripe
      ? selectedId === "free"
        ? "期間終了時に解約する"
        : selectedId === currentPlan.id && billing.cancelAtPeriodEnd
          ? "解約を取り消す"
          : selectedId !== currentPlan.id
            ? `${planCatalog[selectedId].name} へ変更する`
            : "プランを変更"
      : "お支払いへ進む"
    : "プランを変更";

  const dialogSubmitBusyLabel = isStripe
    ? managedByStripe
      ? "更新しています…"
      : "お支払いページを開いています…"
    : "変更しています…";

  const dialogNoteText = isStripe
    ? managedByStripe
      ? selectedId === "free"
        ? billing.cancelAtPeriodEnd
          ? "すでに期間終了時の解約が予約されています。"
          : periodEndLabel
            ? `表示価格はすべて税込です。無料プランへの変更は ${periodEndLabel} での解約予約として画面内で完了し、期間終了後に無料プランへ自動移行します（決済済み期間分の日割りを含む返金は原則行いません）。`
            : "表示価格はすべて税込です。無料プランへの変更は現在の契約期間終了時の解約予約として画面内で完了します（決済済み期間分の日割りを含む返金は原則行いません）。"
        : selectedId === currentPlan.id
          ? billing.cancelAtPeriodEnd
            ? "解約予約を取り消し、現在のプランを自動更新で継続します。"
            : "表示価格はすべて税込です。別のプランを選ぶと画面内で変更・解約予約ができます。"
          : isPastDue
            ? "お支払いの確認が必要なため、先に「カードを変更」からお支払い方法をご確認ください。"
            : `表示価格はすべて税込です。${planCatalog[selectedId].name} プランへ画面内でそのまま切り替えます（差額は日割り計算され、次回請求で精算されます）。`
      : "表示価格はすべて税込です。お支払いは Stripe の決済ページで手続きします。デジタルサービスの性質上、決済完了後のキャンセルおよび日割りを含む返金は原則行いません。"
    : "表示価格はすべて税込です。";

  const offerNote = !isStripe ? "" : introEnd
    ? `初回割引は${introEnd}に終了します。プラン変更後も終了日は同じです。`
    : billing.usesPreviousPricing || billing.offer === "continuing"
      ? "有料プラン間の変更後も従来の料金表と割引が続きます。解約成立後の再申込は通常料金です。"
      : billing.offer === "regular"
        ? "初回割引の対象外です。通常料金が適用されます。"
        : `初回${introMonths}か月は${releaseDiscount.shortLabel}。${introMonths + 1}か月目から通常料金で自動更新されます。`;
  const billingMetaText = isUnavailable
    ? "有料プランのお申し込みは現在準備中です。"
    : isStripe
      ? managedByStripe
        ? billing.cancelAtPeriodEnd && periodEndLabel
          ? `解約予約中（${periodEndLabel} まで ${currentPlan.name} を利用できます）`
          : periodEndLabel
            ? `次回更新日：${periodEndLabel}`
            : "定期課金を契約中です。"
        : billing.status === "canceled" || billing.status === "unpaid"
          ? "有料プランは解約済みです。現在は無料プランをご利用中です。"
          : null
      : null;

  const Heading = headingLevel;
  const openInvoice = invoices.find((inv) => inv.status === "open");

  return (
    <div className="board-plan">
      <div className="plan-summary-block">
        <div className="plan-current-line">
          <p className="plan-current">
            現在のプラン：<strong>{currentPlan.name}</strong>
          </p>
          {isPastDue ? (
            <span className="plan-status-tag" data-state="over">
              お支払い要確認
            </span>
          ) : managedByStripe && billing.cancelAtPeriodEnd ? (
            <span className="plan-status-tag" data-state="warning">
              解約予約中
            </span>
          ) : hasCurrentOverage ? (
            <span className="plan-status-tag" data-state="over">
              上限超過中
            </span>
          ) : reachedOrOver.length > 0 ? (
            <span className="plan-status-tag" data-state="reached">
              上限到達
            </span>
          ) : (
            <span className="plan-status-tag" data-state="ok">
              利用中
            </span>
          )}
          {section === "usage" ? (
            <a className="plan-nav-link plan-inline-link" href="#plan">
              プラン・お支払いを見る
            </a>
          ) : (
            showBillingDetails && (
              <BusyButton
                type="button"
                className="plan-sync-button"
                disabled={actionBusy && !syncing}
                busy={syncing}
                busyLabel="同期しています…"
                onClick={() => void syncBillingState({ mode: "manual" })}
              >
                最新の状態に同期
              </BusyButton>
            )
          )}
        </div>
        {showPlanControls && currentPriceYen > 0 && (
          <div className="plan-price">
            {currentHasDiscount && currentDiscount && (
              <div className="plan-price-discount">
                <span className="plan-discount-pill">
                  {currentDiscount.shortLabel}
                </span>
                <s className="plan-price-regular">
                  通常 {formatPlanPriceYen(currentRegularPriceYen)}
                </s>
              </div>
            )}
            <strong className="plan-price-amount">
              {formatPlanPriceYen(currentPriceYen)}（税込）
            </strong>
          </div>
        )}
        {showPlanControls && introEnd && (
          <p className="plan-billing-meta">
            初回割引は{introEnd}に終了します。以降の更新は通常 {formatPlanPriceYen(currentRegularPriceYen)}（税込）です。
          </p>
        )}
        {showPlanControls && <p className="plan-lead">{currentPlan.summary}</p>}
        {showPlanControls && billingMetaText && (
          <p className="plan-billing-meta">{billingMetaText}</p>
        )}
        {showUsageStats && (
          <p className="plan-reset-note">
            相棒 AI・リアルタイム音声会話・定期タスクの自動作成数は毎月1日 0:00（日本時間）にリセットされます。
          </p>
        )}
        {isPastDue && (
          <p className="plan-billing-alert" role="alert">
            お支払いの確認が必要です。カード情報を更新するか、未払いの請求書からお支払いください。
            {openInvoice?.hostedInvoiceUrl && (
              <>
                {" "}
                <a
                  className="plan-legal-link"
                  href={openInvoice.hostedInvoiceUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  未払い請求書を支払う
                </a>
              </>
            )}
          </p>
        )}
      </div>

      {showUpgradePrompt && nextPlan && (
        <section
          className="plan-upgrade-callout"
          aria-labelledby="plan-upgrade-heading"
        >
          <Heading id="plan-upgrade-heading" className="plan-subheading">
            {hasCurrentOverage
              ? `${currentPlan.name}プランの上限を超えている項目があります`
              : `${currentPlan.name}プランの上限に達した項目があります`}
          </Heading>
          <p className="plan-lead">
            {isUnavailable
              ? hasCurrentOverage
                ? "既存データは引き続き閲覧・削除できますが、上限未満になるまで新規追加できません。有料プランのお申し込みは現在準備中です。"
                : "新規追加を行うには不要な項目を整理してください。有料プランのお申し込みは現在準備中です。"
              : hasCurrentOverage
                ? `既存データは引き続き閲覧・削除できますが、上限未満になるまで新規追加できません。${nextPlan.name} プランにアップグレードすると上限を拡張できます。`
                : `このまま新規追加や自動作成、相棒 AI・音声会話の利用を続けるには、${nextPlan.name} プランにアップグレードしてください。`}
          </p>
          <ul className="plan-upgrade-items">
            {reachedOrOver.map((item) => (
              <li key={item.key}>
                <span>{item.shortLabel}</span>
                <span>
                  {item.limitText} → <strong>{item.nextLimitText}</strong>
                </span>
              </li>
            ))}
          </ul>
          {!isUnavailable && (
            <BusyButton
              type="button"
              className="primary plan-upgrade-button"
              disabled={actionBusy && !(saving && selectedId === nextPlan.id)}
              busy={saving && selectedId === nextPlan.id}
              busyLabel={
                isStripe && !managedByStripe
                  ? "お支払いページを開いています…"
                  : "変更しています…"
              }
              aria-haspopup="dialog"
              onClick={(event) => openChoices(nextPlan.id, event.currentTarget)}
            >
              {`${nextPlan.name} プランにアップグレード`}
            </BusyButton>
          )}
        </section>
      )}

      {boardId && (
        <>
          {showUsageStats && (
            <section className="plan-stats-section" aria-label="利用統計">
              <Heading className="plan-subheading">利用統計</Heading>
              <ul className="plan-metrics">
                {metrics.map((row) => (
                  <li
                    key={row.key}
                    className="plan-metric-row"
                    data-state={row.state}
                  >
                    {section === "usage" && (
                      <svg
                        className="usage-symbol"
                        width="32"
                        height="32"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        focusable="false"
                      >
                        <path d={usageSymbols[row.key]} />
                      </svg>
                    )}
                    <div className="plan-metric-head">
                      <span className="plan-metric-label">{row.label}</span>
                      <span className="plan-remaining" data-state={row.state}>
                        {row.remainingText}
                      </span>
                    </div>
                    <div className="plan-metric-counts">
                      <span className="plan-metric-value">
                        <strong>{row.usedText}</strong> / {row.limitText}
                      </span>
                      {!row.unlimited && (
                        <span className="plan-metric-percent">
                          {row.percent}% 使用
                        </span>
                      )}
                    </div>
                    {!row.unlimited && (
                      <div
                        className="plan-meter"
                        role="progressbar"
                        aria-valuenow={row.percent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`${row.label}の使用率`}
                      >
                        <span
                          className="plan-meter-fill"
                          data-state={row.state}
                          style={{ width: `${row.percent}%` }}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {hasCurrentOverage && !showUpgradePrompt && (
                <p className="plan-note">
                  上限を超えている項目も既存データは閲覧・削除できます。上限未満になるまで新規追加できません。
                </p>
              )}
            </section>
          )}

          {showPlanControls && (
            <>
              {isUnavailable ? (
                <p className="plan-note plan-unavailable-note">
                  有料プランのお申し込みは現在準備中です。
                </p>
              ) : managedByStripe ? (
                <div className="plan-actions">
                  <button
                    type="button"
                    className="primary"
                    ref={chooseButton}
                    aria-haspopup="dialog"
                    disabled={actionBusy}
                    onClick={(event) =>
                      openChoices(currentPlan.id, event.currentTarget)
                    }
                  >
                    プランを変更
                  </button>
                  {billing.cancelAtPeriodEnd ? (
                    <BusyButton
                      type="button"
                      className="plan-secondary"
                      disabled={actionBusy && !saving}
                      busy={saving}
                      busyLabel="更新しています…"
                      onClick={() => void submitSubscriptionAction("resume")}
                    >
                      解約を取り消す
                    </BusyButton>
                  ) : (
                    <button
                      type="button"
                      className="plan-secondary plan-danger"
                      ref={cancelButton}
                      aria-haspopup="dialog"
                      disabled={actionBusy}
                      onClick={(event) =>
                        openCancelConfirm(event.currentTarget)
                      }
                    >
                      プランを解約
                    </button>
                  )}
                </div>
              ) : (
                <div className="plan-actions">
                  <button
                    type="button"
                    className="primary"
                    ref={chooseButton}
                    aria-haspopup="dialog"
                    disabled={actionBusy}
                    onClick={(event) =>
                      openChoices(currentPlan.id, event.currentTarget)
                    }
                  >
                    プランを選択
                  </button>
                </div>
              )}

              {section === "plan" && (
                <div className="plan-usage-shortcut-row">
                  <a className="plan-usage-shortcut plan-nav-link" href="#usage">
                    <div className="plan-usage-shortcut-body">
                      <span>今月の使用量</span>
                      <small>
                        {hasCurrentOverage
                          ? "上限超過中の項目があります"
                          : reachedOrOver.length > 0
                            ? "上限到達の項目があります"
                            : "相棒 AI・音声会話・エージェント・共有・容量を確認"}
                      </small>
                    </div>
                    <svg
                      className="plan-usage-shortcut-chevron"
                      viewBox="0 0 24 24"
                      width="18"
                      height="18"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M9 5l7 7-7 7" />
                    </svg>
                  </a>
                </div>
              )}

              {showBillingDetails && (
                <>
                  <section
                    className="plan-payment-section"
                    aria-label="お支払い方法"
                  >
                    <div className="plan-payment-row">
                      <div className="plan-payment-info">
                        <Heading className="plan-subheading">
                          お支払い方法
                        </Heading>
                        <p className="plan-lead">
                          {invoicesState === "loading" && !paymentMethod ? (
                            <PlanPaymentSkeleton />
                          ) : paymentMethod ? (
                            `${formatCardBrand(paymentMethod.brand)} •••• ${paymentMethod.last4}（有効期限 ${String(paymentMethod.expMonth).padStart(2, "0")}/${paymentMethod.expYear}）`
                          ) : (
                            "登録済みのお支払い方法はありません。"
                          )}
                        </p>
                      </div>
                      <BusyButton
                        type="button"
                        className="plan-secondary plan-compact-button"
                        disabled={actionBusy && !portalOpening}
                        busy={portalOpening}
                        busyLabel="カード変更ページを開いています…"
                        onClick={openPaymentMethodUpdate}
                      >
                        カードを変更
                      </BusyButton>
                    </div>
                  </section>

                  <section
                    className="plan-invoices-section"
                    aria-label="請求書・お支払い履歴"
                    aria-busy={invoicesState === "loading"}
                  >
                    <div className="plan-section-head">
                      <Heading className="plan-subheading">
                        請求書・お支払い履歴
                      </Heading>
                      {invoicesState === "loaded" && invoices.length > 0 && (
                        <span className="plan-count-meta">
                          {invoices.length} 件
                        </span>
                      )}
                    </div>
                    {invoicesState === "loading" && invoices.length === 0 ? (
                      <PlanInvoicesSkeleton rows={2} />
                    ) : invoicesState === "error" ? (
                      <div className="plan-invoices-error">
                        <p className="error" role="alert">
                          {invoicesError}
                        </p>
                        <button
                          type="button"
                          className="plan-secondary plan-compact-button"
                          onClick={() => void loadInvoices()}
                        >
                          再読み込み
                        </button>
                      </div>
                    ) : invoices.length === 0 ? (
                      <p className="plan-note">まだ請求書はありません。</p>
                    ) : (
                      <ul className="plan-invoice-list">
                        {invoices.map((invoice) => {
                          const dateText =
                            formatBillingDate(invoice.createdAt) ?? "—";
                          const periodText = formatPeriodRange(
                            invoice.periodStart,
                            invoice.periodEnd,
                          );
                          const primaryDesc =
                            invoice.lines[0]?.description ||
                            "TAKA プラン利用料";
                          return (
                            <li key={invoice.id} className="plan-invoice-row">
                              <div className="plan-invoice-main">
                                <span className="plan-invoice-title">
                                  {dateText} ・ {primaryDesc}
                                </span>
                                <span className="plan-invoice-sub">
                                  {invoice.number ? `${invoice.number}` : invoice.id}
                                  {periodText ? ` ・ 対象期間 ${periodText}` : ""}
                                </span>
                              </div>
                              <div className="plan-invoice-aside">
                                <span className="plan-invoice-amount">
                                  {formatBillingCurrencyAmount(
                                    invoice.total,
                                    invoice.currency,
                                  )}
                                </span>
                                <span
                                  className="plan-invoice-status"
                                  data-status={invoice.status}
                                >
                                  {invoiceStatusLabel(invoice.status)}
                                </span>
                                <button
                                  type="button"
                                  className="plan-invoice-detail-btn"
                                  aria-haspopup="dialog"
                                  aria-label={`${dateText}の請求書を見る`}
                                  onClick={(event) =>
                                    openInvoiceDetail(
                                      invoice,
                                      event.currentTarget,
                                    )
                                  }
                                >
                                  請求書を見る
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                </>
              )}

              <p className="plan-legal-links">
                <a href={REFUND_POLICY_PATH} target="_blank" rel="noreferrer">
                  返金ポリシー
                </a>
                <a href="/tokushoho" target="_blank" rel="noreferrer">
                  特定商取引法に基づく表記
                </a>
                <a href="/terms" target="_blank" rel="noreferrer">
                  利用規約
                </a>
                <a href="/privacy" target="_blank" rel="noreferrer">
                  プライバシーポリシー
                </a>
              </p>
            </>
          )}

          {/* Plan Selection / In-app Plan Change Dialog */}
          <dialog
            className="plan-dialog"
            ref={chooser}
            aria-labelledby="plan-choices-title"
            onCancel={(event) => {
              if (saving || portalOpening) event.preventDefault();
            }}
            onClose={() => {
              if (document.activeElement === document.body) {
                (lastOpener.current ?? chooseButton.current)?.focus();
              }
            }}
          >
            <PlanDialogHeader id="plan-choices-title" title="プランを選択"
              disabled={saving || portalOpening} close={() => chooser.current?.close()} />
            <form className="plan-form" onSubmit={handleSubmit}>
              <fieldset className="plan-choices" aria-labelledby="plan-choices-title">
                {offerNote && <p className="plan-note">{offerNote}</p>}
                {availablePlans.map((option, index) => {
                  const active = option.id === currentPlan.id;
                  const chosen = option.id === selectedId;
                  return (
                    <label
                      key={option.id}
                      className={`plan-option${chosen ? " selected" : ""}`}
                    >
                      <input
                        type="radio"
                        name="boardPlan"
                        value={option.id}
                        checked={chosen}
                        disabled={actionBusy}
                        onChange={() => {
                          setSelectedId(option.id);
                        }}
                      />
                      <span className="plan-option-body">
                        <span className="plan-option-head">
                          <strong>{option.name}</strong>
                          {active && <span className="plan-badge">利用中</span>}
                          <span className="plan-option-price">
                            {hasPlanDiscount(option) && option.discount && (
                              <>
                                <s className="plan-price-regular">
                                  {formatPlanPriceYen(option.regularMonthlyPriceYen)}
                                </s>
                                <span className="plan-discount-pill">
                                  {option.discount.shortLabel}
                                </span>
                              </>
                            )}
                            <span>{formatPlanPriceYen(option.monthlyPriceYen)}</span>
                          </span>
                        </span>
                        <PlanComparison plan={option} previous={availablePlans[index - 1]} />
                      </span>
                    </label>
                  );
                })}
              </fieldset>
              <p className="plan-note">
                {dialogNoteText}{" "}
                <a
                  className="plan-legal-link"
                  href={REFUND_POLICY_PATH}
                  target="_blank"
                  rel="noreferrer"
                >
                  返金ポリシー
                </a>
                {" ・ "}
                <a
                  className="plan-legal-link"
                  href="/tokushoho"
                  target="_blank"
                  rel="noreferrer"
                >
                  特定商取引法に基づく表記
                </a>
              </p>
              {exceedsTarget && (
                <p className="plan-note">
                  選択したプランの上限を超えている項目も既存データは削除されませんが、上限未満になるまで新規追加できなくなります。
                </p>
              )}
              <button
                type="button"
                className="plan-cancel"
                disabled={saving || portalOpening}
                onClick={() => chooser.current?.close()}
              >
                キャンセル
              </button>
              <BusyButton
                type="submit"
                className="primary"
                disabled={dialogSubmitDisabled && !saving}
                busy={saving}
                busyLabel={dialogSubmitBusyLabel}
              >
                {dialogSubmitLabel}
              </BusyButton>
            </form>
          </dialog>

          {/* In-app Cancellation Confirmation Dialog */}
          <dialog
            className="plan-dialog"
            ref={cancelDialog}
            aria-labelledby="plan-cancel-title"
            onCancel={(event) => {
              if (saving) event.preventDefault();
            }}
            onClose={() => {
              if (document.activeElement === document.body) {
                (lastOpener.current ?? cancelButton.current)?.focus();
              }
            }}
          >
            <PlanDialogHeader id="plan-cancel-title" title="有料プランを解約する"
              disabled={saving} close={() => cancelDialog.current?.close()} />
            <div className="plan-form">
              <p className="plan-note">
                {periodEndLabel
                  ? `解約手続きを行っても、現在の契約期間終了日（${periodEndLabel}）までは引き続き ${currentPlan.name} プランをご利用いただけます。`
                  : `解約手続きを行っても、現在の契約期間終了日までは引き続き ${currentPlan.name} プランをご利用いただけます。`}
              </p>
              <p className="plan-note">
                期間終了後は自動的に無料プランへ移行し、次回以降の請求は発生しません。期間終了前であれば、この画面からいつでも解約を取り消せます。
              </p>
              <p className="plan-note">
                デジタルサービスの性質上、すでに決済済みの請求期間分について、日割りを含む返金は原則行いません（法令により必要な場合を除きます）。{" "}
                <a
                  className="plan-legal-link"
                  href={REFUND_POLICY_PATH}
                  target="_blank"
                  rel="noreferrer"
                >
                  返金ポリシーを確認
                </a>
              </p>
              {exceedsFreeLimits && (
                <p className="plan-note">
                  無料プランの上限を超えている項目も既存データは削除されませんが、上限未満になるまで新規追加できなくなります。
                </p>
              )}
              <button
                type="button"
                className="plan-cancel"
                disabled={saving}
                onClick={() => cancelDialog.current?.close()}
              >
                やめる
              </button>
              <BusyButton
                type="button"
                className="plan-danger-solid"
                busy={saving}
                busyLabel="解約しています…"
                onClick={() => void submitSubscriptionAction("cancel")}
              >
                期間終了時に解約する
              </BusyButton>
            </div>
          </dialog>

          {/* In-app Invoice Detail Dialog */}
          <dialog
            className="plan-dialog plan-invoice-dialog"
            ref={invoiceDialog}
            aria-labelledby="plan-invoice-title"
            onClose={() => {
              setActiveInvoice(null);
              if (document.activeElement === document.body) {
                lastOpener.current?.focus();
              }
            }}
          >
            <PlanDialogHeader id="plan-invoice-title" title="請求書詳細"
              close={() => invoiceDialog.current?.close()} />
            {activeInvoice && (
              <div className="plan-form">
                <div className="plan-invoice-dialog-head">
                  <div>
                    <p className="plan-invoice-number">
                      {activeInvoice.number ?? activeInvoice.id}
                    </p>
                  </div>
                  <span
                    className="plan-invoice-status"
                    data-status={activeInvoice.status}
                  >
                    {invoiceStatusLabel(activeInvoice.status)}
                  </span>
                </div>

                <dl className="plan-invoice-meta">
                  <div>
                    <dt>発行日</dt>
                    <dd>{formatBillingDate(activeInvoice.createdAt) ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>対象期間</dt>
                    <dd>
                      {formatPeriodRange(
                        activeInvoice.periodStart,
                        activeInvoice.periodEnd,
                      ) ?? "—"}
                    </dd>
                  </div>
                  {paymentMethod && (
                    <div>
                      <dt>お支払い方法</dt>
                      <dd>
                        {formatCardBrand(paymentMethod.brand)} ••••{" "}
                        {paymentMethod.last4}
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="plan-invoice-lines-block">
                  <p className="plan-invoice-lines-heading">明細</p>
                  <ul className="plan-invoice-lines">
                    {activeInvoice.lines.length > 0 ? (
                      activeInvoice.lines.map((line, idx) => {
                        const linePeriod = formatPeriodRange(
                          line.periodStart,
                          line.periodEnd,
                        );
                        return (
                          <li key={idx} className="plan-invoice-line-item">
                            <div>
                              <span>{line.description}</span>
                              {linePeriod && <small>{linePeriod}</small>}
                            </div>
                            <strong className="plan-invoice-amount">
                              {formatBillingCurrencyAmount(
                                line.amount,
                                line.currency,
                              )}
                            </strong>
                          </li>
                        );
                      })
                    ) : (
                      <li className="plan-invoice-line-item">
                        <div>
                          <span>TAKA プラン利用料</span>
                        </div>
                        <strong className="plan-invoice-amount">
                          {formatBillingCurrencyAmount(
                            activeInvoice.total,
                            activeInvoice.currency,
                          )}
                        </strong>
                      </li>
                    )}
                  </ul>
                </div>

                <div className="plan-invoice-totals">
                  {activeInvoice.subtotal !== activeInvoice.total && (
                    <div className="plan-invoice-total-row">
                      <span>小計</span>
                      <span>
                        {formatBillingCurrencyAmount(
                          activeInvoice.subtotal,
                          activeInvoice.currency,
                        )}
                      </span>
                    </div>
                  )}
                  {activeInvoice.discountAmount != null &&
                    activeInvoice.discountAmount > 0 && (
                      <div className="plan-invoice-total-row plan-invoice-discount-row">
                        <span>割引</span>
                        <span>
                          -
                          {formatBillingCurrencyAmount(
                            activeInvoice.discountAmount,
                            activeInvoice.currency,
                          )}
                        </span>
                      </div>
                    )}
                  {activeInvoice.tax !== null && activeInvoice.tax > 0 && (
                    <div className="plan-invoice-total-row">
                      <span>消費税</span>
                      <span>
                        {formatBillingCurrencyAmount(
                          activeInvoice.tax,
                          activeInvoice.currency,
                        )}
                      </span>
                    </div>
                  )}
                  <div className="plan-invoice-total-row plan-invoice-grand-total">
                    <span>
                      ご請求合計
                      {activeInvoice.currency.toLowerCase() === "jpy"
                        ? "（税込）"
                        : ""}
                    </span>
                    <strong>
                      {formatBillingCurrencyAmount(
                        activeInvoice.total,
                        activeInvoice.currency,
                      )}
                    </strong>
                  </div>
                </div>

                {(activeInvoice.invoicePdf || activeInvoice.hostedInvoiceUrl) && (
                  <div className="plan-invoice-links">
                    {activeInvoice.status === "open" &&
                      activeInvoice.hostedInvoiceUrl && (
                        <a
                          className="plan-legal-link"
                          href={activeInvoice.hostedInvoiceUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          今すぐ支払う
                        </a>
                      )}
                    {activeInvoice.invoicePdf && (
                      <a
                        className="plan-legal-link"
                        href={activeInvoice.invoicePdf}
                        target="_blank"
                        rel="noreferrer"
                      >
                        PDF をダウンロード
                      </a>
                    )}
                    {activeInvoice.status !== "open" &&
                      activeInvoice.hostedInvoiceUrl && (
                        <a
                          className="plan-legal-link"
                          href={activeInvoice.hostedInvoiceUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Stripe 領収書ページを開く
                        </a>
                      )}
                  </div>
                )}

              </div>
            )}
          </dialog>
        </>
      )}
    </div>
  );
}
