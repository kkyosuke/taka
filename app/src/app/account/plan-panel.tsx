"use client";
import { useEffect, useRef, useState } from "react";
import {
  formatPlanPriceYen,
  formatStorageBytes,
  isPaidPlanId,
  nextUpgradePlanId,
  planCatalog,
  planList,
  planUsageStatus,
  supportsInstructionLearning,
  type PlanId,
  type PlanLimits,
  type PlanUsageState,
} from "@/shared/plans";

export type PlanUsageData = Readonly<{
  attachmentStorageBytes: number;
  monthlyAiCalls: number;
  monthlyAiCallsMonth: string;
  monthlyScheduledTasks: number;
  monthlyScheduledTasksMonth: string;
  activeAgents: number;
}>;

export type PlanBillingMode = "stripe" | "direct" | "unavailable";

export type PlanBillingStatus =
  | "incomplete"
  | "incomplete_expired"
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "unpaid"
  | "paused";

export type PlanBillingData = Readonly<{
  mode: PlanBillingMode;
  status: PlanBillingStatus | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  hasCustomer: boolean;
  managedByStripe: boolean;
}>;

export type PlanSummaryData = Readonly<
  {
    id: PlanId;
    name: string;
    summary: string;
    monthlyPriceYen?: number;
    usage: PlanUsageData;
    billing?: PlanBillingData;
  } & PlanLimits
>;

const defaultBilling: PlanBillingData = {
  mode: "direct",
  status: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  hasCustomer: false,
  managedByStripe: false,
};

type MetricRow = Readonly<{
  key: keyof PlanLimits;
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

function formatBillingDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
}

export function buildPlanMetrics(plan: PlanSummaryData): MetricRow[] {
  const { usage } = plan;
  const nextId = nextUpgradePlanId(plan.id);
  const nextLimits = nextId ? planCatalog[nextId].limits : null;

  const ai = planUsageStatus(usage.monthlyAiCalls, plan.monthlyAiCallsLimit);
  const agents = planUsageStatus(usage.activeAgents, plan.activeAgentLimit);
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
  const metrics = buildPlanMetrics(plan);
  if (metrics.some((m) => m.state === "over")) return `${plan.name}・上限超過中`;
  if (metrics.some((m) => m.state === "reached")) return `${plan.name}・上限到達`;
  return plan.name;
}

export default function BoardPlanPanel({
  boardId,
  plan,
  busy = false,
  headingLevel = "h2",
  refresh,
}: {
  boardId?: string;
  plan: PlanSummaryData;
  busy?: boolean;
  headingLevel?: "h2" | "h3";
  refresh?: () => void;
}) {
  const chooser = useRef<HTMLDialogElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const [currentPlan, setCurrentPlan] = useState(plan);
  const [selectedId, setSelectedId] = useState<PlanId>(plan.id);
  const [saving, setSaving] = useState(false);
  const [portalOpening, setPortalOpening] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [planError, setPlanError] = useState("");
  const [planNotice, setPlanNotice] = useState("");

  useEffect(() => {
    setCurrentPlan(plan);
  }, [plan]);

  useEffect(() => {
    setSelectedId(plan.id);
  }, [plan.id]);

  // Display post-redirect billing status once and strip the query parameter cleanly.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("billing");
    if (!outcome) return;
    if (outcome === "success") {
      setPlanNotice(
        "お支払い手続きを受け付けました。プランの反映まで数秒かかる場合があります。",
      );
      refreshRef.current?.();
    } else if (outcome === "cancel") {
      setPlanNotice(
        "お支払い手続きをキャンセルしました。現在のプランのままご利用いただけます。",
      );
    } else if (outcome === "portal") {
      setPlanNotice(
        "契約管理ページから戻りました。変更内容の反映まで数秒かかる場合があります。",
      );
      refreshRef.current?.();
    }
    params.delete("billing");
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(window.history.state, "", nextUrl);
  }, []);

  const billing = currentPlan.billing ?? defaultBilling;
  const currentPriceYen =
    currentPlan.monthlyPriceYen ?? planCatalog[currentPlan.id].monthlyPriceYen;
  const isStripe = billing.mode === "stripe";
  const isUnavailable = billing.mode === "unavailable";
  const managedByStripe = isStripe && billing.managedByStripe;
  const isPastDue = isStripe && billing.status === "past_due";
  const periodEndLabel = formatBillingDate(billing.currentPeriodEnd);

  const usage = currentPlan.usage;
  const metrics = buildPlanMetrics(currentPlan);
  const reachedOrOver = metrics.filter(
    (m) => m.state === "reached" || m.state === "over",
  );
  const hasCurrentOverage = metrics.some((m) => m.state === "over");
  const nextPlanId = nextUpgradePlanId(currentPlan.id);
  const nextPlan = nextPlanId ? planCatalog[nextPlanId] : null;
  const showUpgradePrompt =
    Boolean(boardId) && Boolean(nextPlan) && reachedOrOver.length > 0;

  const targetLimits = planCatalog[selectedId].limits;
  const exceedsTarget =
    selectedId !== currentPlan.id &&
    (isOverLimit(
      usage.attachmentStorageBytes,
      targetLimits.attachmentStorageLimitBytes,
    ) ||
      isOverLimit(usage.monthlyAiCalls, targetLimits.monthlyAiCallsLimit) ||
      isOverLimit(
        usage.monthlyScheduledTasks,
        targetLimits.monthlyScheduledTasksLimit,
      ) ||
      isOverLimit(usage.activeAgents, targetLimits.activeAgentLimit));

  const actionBusy = busy || saving || portalOpening;

  function returnTarget(): "plan" | "account" {
    if (
      typeof window !== "undefined" &&
      window.location.pathname.startsWith("/account")
    ) {
      return "account";
    }
    return "plan";
  }

  function openChoices(target: PlanId) {
    setSelectedId(target);
    setPlanError("");
    setPlanNotice("");
    const dialog = chooser.current;
    if (!dialog) return;
    dialog.showModal();
    setDialogOpen(true);
    dialog.scrollTop = 0;
    dialog
      .querySelector<HTMLInputElement>(`input[value="${target}"]`)
      ?.focus({ preventScroll: true });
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
    setPlanError("");
    setPlanNotice("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, boardId, returnTo: returnTarget() }),
      });
      if (response.status === 401) {
        setPlanError("再ログインしてからお試しください。");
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
        setPlanError(
          payload?.error ||
            (response.status === 403
              ? "再ログインしてからお試しください。"
              : fallbackError),
        );
        return;
      }
      window.location.assign(payload.url);
    } catch {
      setPlanError(
        `${fallbackError}通信と端末の設定をご確認ください。`,
      );
    } finally {
      if (mode === "checkout") setSaving(false);
      else setPortalOpening(false);
    }
  }

  async function submitPlan(targetId: PlanId) {
    if (!boardId || actionBusy) return;
    if (isUnavailable) return;

    if (isStripe) {
      if (managedByStripe) {
        await openBillingRedirect(
          "/api/billing/portal",
          {},
          "契約管理ページを開けませんでした。",
          "portal",
        );
        return;
      }
      // Any board without an active Stripe subscription (including pre-Stripe direct-mode Pro/Premium)
      // may start Stripe Checkout for Pro or Premium.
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
    setPlanError("");
    setPlanNotice("");
    try {
      const response = await fetch("/api/account/plan", {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: targetId, boardId }),
      });
      if (response.status === 401) {
        setPlanError("再ログインしてからお試しください。");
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
        setPlanError(
          payload?.error ||
            (response.status === 403
              ? "再ログインしてからお試しください。"
              : "プランを変更できませんでした。もう一度お試しください。"),
        );
        return;
      }
      setCurrentPlan({
        ...payload.plan,
        usage: payload.usage,
        billing: payload.billing ?? billing,
      });
      setSelectedId(payload.plan.id);
      setPlanNotice(`「${payload.plan.name}」プランに変更しました。`);
      chooser.current?.close();
      refresh?.();
    } catch {
      setPlanError(
        "プランを変更できませんでした。通信と端末の設定をご確認ください。",
      );
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (chooser.current?.open) void submitPlan(selectedId);
  }

  const dialogSubmitDisabled = isStripe
    ? managedByStripe
      ? actionBusy
      : actionBusy || !isPaidPlanId(selectedId)
    : actionBusy || selectedId === currentPlan.id;

  const dialogSubmitLabel = isStripe
    ? managedByStripe
      ? portalOpening
        ? "契約管理ページを開いています…"
        : "契約管理ページへ進む"
      : saving
        ? "お支払いページを開いています…"
        : "お支払いへ進む"
    : saving
      ? "変更しています…"
      : "プランを変更";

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

  return (
    <div className="board-plan">
      <div className="plan-summary-block">
        <div className="plan-current-line">
          <p className="plan-current">
            現在のプラン：<strong>{currentPlan.name}</strong>
          </p>
          {currentPriceYen > 0 && (
            <span className="plan-price">
              {formatPlanPriceYen(currentPriceYen)}（税込）
            </span>
          )}
          {isPastDue ? (
            <span className="plan-status-tag" data-state="over">
              お支払い要確認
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
        </div>
        <p className="plan-lead">{currentPlan.summary}</p>
        {billingMetaText && (
          <p className="plan-billing-meta">{billingMetaText}</p>
        )}
        <p className="plan-reset-note">
          相棒 AI と定期タスクの自動作成数は毎月1日 0:00（日本時間）にリセットされます。
        </p>
        {isPastDue && (
          <p className="plan-billing-alert" role="alert">
            お支払いの確認が必要です。カード情報やお支払い状況を「お支払い・解約を管理」からご確認ください。
          </p>
        )}
        {planNotice && (
          <p className="notice plan-feedback" role="status">
            {planNotice}
          </p>
        )}
        {!dialogOpen && planError && (
          <p className="error plan-feedback" role="alert">
            {planError}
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
                : `このまま新規追加や自動作成、相棒 AI の利用を続けるには、${nextPlan.name} プランにアップグレードしてください。`}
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
            <button
              type="button"
              className="primary plan-upgrade-button"
              disabled={actionBusy}
              aria-haspopup="dialog"
              onClick={() => openChoices(nextPlan.id)}
            >
              {saving && selectedId === nextPlan.id
                ? isStripe
                  ? "お支払いページを開いています…"
                  : "変更しています…"
                : `${nextPlan.name} プランにアップグレード`}
            </button>
          )}
        </section>
      )}

      {boardId && (
        <>
          <section className="plan-stats-section" aria-label="利用統計">
            <Heading className="plan-subheading">利用統計</Heading>
            <ul className="plan-metrics">
              {metrics.map((row) => (
                <li
                  key={row.key}
                  className="plan-metric-row"
                  data-state={row.state}
                >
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

          {isUnavailable ? (
            <p className="plan-note plan-unavailable-note">
              有料プランのお申し込みは現在準備中です。
            </p>
          ) : managedByStripe ? (
            <div className="plan-actions">
              <button
                type="button"
                className="primary"
                disabled={actionBusy}
                onClick={() =>
                  void openBillingRedirect(
                    "/api/billing/portal",
                    {},
                    "契約管理ページを開けませんでした。",
                    "portal",
                  )
                }
              >
                {portalOpening
                  ? "契約管理ページを開いています…"
                  : "お支払い・解約を管理"}
              </button>
              <button
                type="button"
                className="plan-secondary"
                ref={chooseButton}
                aria-haspopup="dialog"
                disabled={actionBusy}
                onClick={() => openChoices(currentPlan.id)}
              >
                プランを比較
              </button>
            </div>
          ) : (
            <div className="plan-actions">
              <button
                type="button"
                className="primary"
                ref={chooseButton}
                aria-haspopup="dialog"
                disabled={actionBusy}
                onClick={() => openChoices(currentPlan.id)}
              >
                プランを選択
              </button>
              {isStripe && billing.hasCustomer && (
                <button
                  type="button"
                  className="plan-secondary"
                  disabled={actionBusy}
                  onClick={() =>
                    void openBillingRedirect(
                      "/api/billing/portal",
                      {},
                      "お支払い履歴ページを開けませんでした。",
                      "portal",
                    )
                  }
                >
                  {portalOpening
                    ? "契約管理ページを開いています…"
                    : "お支払い履歴を確認"}
                </button>
              )}
            </div>
          )}

          <dialog
            className="plan-dialog"
            ref={chooser}
            aria-labelledby="plan-choices-title"
            onCancel={(event) => {
              if (saving || portalOpening) event.preventDefault();
            }}
            onClose={() => {
              setDialogOpen(false);
              if (document.activeElement === document.body) {
                chooseButton.current?.focus();
              }
            }}
          >
            <form className="plan-form" onSubmit={handleSubmit}>
              <fieldset className="plan-choices">
                <legend id="plan-choices-title">プランを選択</legend>
                {planList.map((option) => {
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
                          setPlanError("");
                          setPlanNotice("");
                        }}
                      />
                      <span className="plan-option-body">
                        <span className="plan-option-head">
                          <strong>{option.name}</strong>
                          {active && <span className="plan-badge">利用中</span>}
                          <span className="plan-option-price">
                            {formatPlanPriceYen(option.monthlyPriceYen)}
                          </span>
                        </span>
                        <small>{option.summary}</small>
                        <ul className="plan-specs">
                          <li>
                            AI エージェント {option.limits.activeAgentLimit}体
                          </li>
                          <li>
                            定期タスク作成{" "}
                            {option.limits.monthlyScheduledTasksLimit === null
                              ? "無制限"
                              : `${option.limits.monthlyScheduledTasksLimit}件／月`}
                          </li>
                          <li>
                            相棒 AI{" "}
                            {option.limits.monthlyAiCallsLimit?.toLocaleString(
                              "ja-JP",
                            )}
                            回／月
                          </li>
                          <li>
                            保存容量{" "}
                            {formatStorageBytes(
                              option.limits.attachmentStorageLimitBytes,
                            )}
                          </li>
                          {supportsInstructionLearning(option.id) && (
                            <li>修正依頼からのAIへの指示 自動学習</li>
                          )}
                        </ul>
                      </span>
                    </label>
                  );
                })}
              </fieldset>
              <p className="plan-note">
                {isStripe
                  ? managedByStripe
                    ? "表示価格はすべて税込です。プランの変更・お支払い方法の更新・解約は Stripe の契約管理ページから行えます。"
                    : "表示価格はすべて税込です。お支払いは Stripe の決済ページで手続きします。"
                  : "表示価格はすべて税込です。"}
                {" "}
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
              <button
                type="submit"
                className="primary"
                disabled={dialogSubmitDisabled}
              >
                {dialogSubmitLabel}
              </button>
              {dialogOpen && planError && (
                <p className="error" role="alert">
                  {planError}
                </p>
              )}
            </form>
          </dialog>

          <p className="plan-legal-links">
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
    </div>
  );
}
