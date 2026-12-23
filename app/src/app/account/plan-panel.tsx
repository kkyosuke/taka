"use client";
import { useEffect, useRef, useState } from "react";
import {
  formatStorageBytes,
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

export type PlanSummaryData = Readonly<
  {
    id: PlanId;
    name: string;
    summary: string;
    usage: PlanUsageData;
  } & PlanLimits
>;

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
  const [currentPlan, setCurrentPlan] = useState(plan);
  const [selectedId, setSelectedId] = useState<PlanId>(plan.id);
  const [saving, setSaving] = useState(false);
  const [planError, setPlanError] = useState("");
  const [planNotice, setPlanNotice] = useState("");

  useEffect(() => {
    setCurrentPlan(plan);
  }, [plan]);

  useEffect(() => {
    setSelectedId(plan.id);
  }, [plan.id]);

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

  function openChoices(target: PlanId) {
    setSelectedId(target);
    setPlanError("");
    setPlanNotice("");
    const dialog = chooser.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.scrollTop = 0;
    dialog.querySelector<HTMLInputElement>(`input[value="${target}"]`)?.focus({ preventScroll:true });
  }

  async function submitPlan(targetId: PlanId) {
    if (!boardId || busy || saving || targetId === currentPlan.id) return;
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
            plan?: Omit<PlanSummaryData, "usage">;
            usage?: PlanUsageData;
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
      setCurrentPlan({ ...payload.plan, usage: payload.usage });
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

  const Heading = headingLevel;

  return (
    <div className="board-plan">
      <div className="plan-summary-block">
        <div className="plan-current-line">
          <p className="plan-current">
            現在のプラン：<strong>{currentPlan.name}</strong>
          </p>
          {hasCurrentOverage ? (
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
        <p className="plan-reset-note">
          相棒 AI と定期タスクの自動作成数は毎月1日 0:00（日本時間）にリセットされます。
        </p>
        {planNotice && (
          <p className="notice plan-feedback" role="status">
            {planNotice}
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
            {hasCurrentOverage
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
          <button
            type="button"
            className="primary plan-upgrade-button"
            disabled={busy || saving}
            aria-haspopup="dialog"
            onClick={() => openChoices(nextPlan.id)}
          >
            {saving && selectedId === nextPlan.id
              ? "変更しています…"
              : `${nextPlan.name} プランにアップグレード`}
          </button>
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

          <button type="button" className="primary" ref={chooseButton}
            aria-haspopup="dialog" disabled={busy || saving}
            onClick={() => openChoices(currentPlan.id)}>プランを選択</button>
          <dialog className="plan-dialog" ref={chooser} aria-labelledby="plan-choices-title"
            onCancel={event => { if (saving) event.preventDefault(); }}
            onClose={() => {
              if (document.activeElement === document.body) chooseButton.current?.focus();
            }}>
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
                        disabled={busy || saving}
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
              {exceedsTarget && (
                <p className="plan-note">
                  選択したプランの上限を超えている項目も既存データは削除されませんが、上限未満になるまで新規追加できなくなります。
                </p>
              )}
              <button type="button" className="plan-cancel" disabled={saving}
                onClick={() => chooser.current?.close()}>キャンセル</button>
              <button
                type="submit"
                className="primary"
                disabled={busy || saving || selectedId === currentPlan.id}
              >
                {saving ? "変更しています…" : "プランを変更"}
              </button>
              {planError && (
                <p className="error" role="alert">
                  {planError}
                </p>
              )}
            </form>
          </dialog>
        </>
      )}
    </div>
  );
}
