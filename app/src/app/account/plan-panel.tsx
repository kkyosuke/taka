"use client";
import { useEffect, useRef, useState } from "react";
import {
  formatStorageBytes,
  planCatalog,
  planList,
  planUsageStatus,
  type PlanId,
  type PlanLimits,
  type PlanUsageState,
} from "@/shared/plans";

export type PlanUsageData = Readonly<{
  attachmentStorageBytes: number;
  monthlyAiCalls: number;
  monthlyAiCallsMonth: string;
  activeSchedules: number;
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
  proLimitText: string;
  remainingText: string;
  percent: number;
  state: PlanUsageState;
}>;

function isOverLimit(used: number, limit: number | null) {
  return limit !== null && used > limit;
}

export function buildPlanMetrics(plan: PlanSummaryData): MetricRow[] {
  const { usage } = plan;
  const proLimits = planCatalog.pro.limits;

  const ai = planUsageStatus(usage.monthlyAiCalls, plan.monthlyAiCallsLimit);
  const agents = planUsageStatus(usage.activeAgents, plan.activeAgentLimit);
  const schedules = planUsageStatus(
    usage.activeSchedules,
    plan.activeScheduleLimit,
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
      limitText:
        plan.monthlyAiCallsLimit === null
          ? "無制限"
          : `${plan.monthlyAiCallsLimit.toLocaleString("ja-JP")} 回`,
      proLimitText: `${proLimits.monthlyAiCallsLimit?.toLocaleString("ja-JP")} 回／月`,
      remainingText: countRemaining(ai, "回"),
      percent: ai.percent,
      state: ai.state,
    },
    {
      key: "activeAgentLimit",
      label: "有効な AI エージェント",
      shortLabel: "AI エージェント",
      usedText: `${usage.activeAgents.toLocaleString("ja-JP")} 体`,
      limitText:
        plan.activeAgentLimit === null
          ? "無制限"
          : `${plan.activeAgentLimit.toLocaleString("ja-JP")} 体`,
      proLimitText: `${proLimits.activeAgentLimit} 体`,
      remainingText: countRemaining(agents, "体"),
      percent: agents.percent,
      state: agents.state,
    },
    {
      key: "activeScheduleLimit",
      label: "有効な定期タスク",
      shortLabel: "定期タスク",
      usedText: `${usage.activeSchedules.toLocaleString("ja-JP")} 件`,
      limitText:
        plan.activeScheduleLimit === null
          ? "無制限"
          : `${plan.activeScheduleLimit.toLocaleString("ja-JP")} 件`,
      proLimitText: `${proLimits.activeScheduleLimit} 件`,
      remainingText: countRemaining(schedules, "件"),
      percent: schedules.percent,
      state: schedules.state,
    },
    {
      key: "attachmentStorageLimitBytes",
      label: "添付ファイル保存容量",
      shortLabel: "添付保存容量",
      usedText: formatStorageBytes(usage.attachmentStorageBytes),
      limitText: formatStorageBytes(plan.attachmentStorageLimitBytes),
      proLimitText: formatStorageBytes(proLimits.attachmentStorageLimitBytes),
      remainingText: storageRemaining(storage),
      percent: storage.percent,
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
  const showUpgradePrompt =
    Boolean(boardId) && currentPlan.id === "free" && reachedOrOver.length > 0;

  const targetLimits = planCatalog[selectedId].limits;
  const exceedsTarget =
    selectedId !== currentPlan.id &&
    (isOverLimit(
      usage.attachmentStorageBytes,
      targetLimits.attachmentStorageLimitBytes,
    ) ||
      isOverLimit(usage.monthlyAiCalls, targetLimits.monthlyAiCallsLimit) ||
      isOverLimit(usage.activeSchedules, targetLimits.activeScheduleLimit) ||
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
          相棒 AI の回数は毎月1日 0:00（日本時間）にリセットされます。
        </p>
      </div>

      {showUpgradePrompt && (
        <section
          className="plan-upgrade-callout"
          aria-labelledby="plan-upgrade-heading"
        >
          <Heading id="plan-upgrade-heading" className="plan-subheading">
            {hasCurrentOverage
              ? "無料プランの上限を超えている項目があります"
              : "無料プランの上限に達した項目があります"}
          </Heading>
          <p className="plan-lead">
            {hasCurrentOverage
              ? "既存データは引き続き閲覧・削除できますが、上限未満になるまで新規追加できません。Pro プランにアップグレードすると上限を拡張できます。"
              : "このまま新規追加や相棒 AI の利用を続けるには、Pro プランにアップグレードしてください。"}
          </p>
          <ul className="plan-upgrade-items">
            {reachedOrOver.map((item) => (
              <li key={item.key}>
                <span>{item.shortLabel}</span>
                <span>
                  {item.limitText} → <strong>{item.proLimitText}</strong>
                </span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="primary plan-upgrade-button"
            disabled={busy || saving}
            aria-haspopup="dialog"
            onClick={() => openChoices("pro")}
          >
            {saving && selectedId === "pro"
              ? "変更しています…"
              : "Pro プランにアップグレード"}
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
                    <span className="plan-metric-percent">
                      {row.percent}% 使用
                    </span>
                  </div>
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
                            保存容量{" "}
                            {formatStorageBytes(
                              option.limits.attachmentStorageLimitBytes,
                            )}
                          </li>
                          <li>
                            相棒 AI{" "}
                            {option.limits.monthlyAiCallsLimit?.toLocaleString(
                              "ja-JP",
                            )}
                            回／月
                          </li>
                          <li>
                            定期タスク {option.limits.activeScheduleLimit}件
                          </li>
                          <li>
                            AI エージェント {option.limits.activeAgentLimit}体
                          </li>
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
            {planNotice && (
              <p className="notice" role="status">
                {planNotice}
              </p>
            )}
        </>
      )}
    </div>
  );
}
