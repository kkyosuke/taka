"use client";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { client, signOut } from "@/lib/client";
import { loginId } from "@/lib/login-id";
import {
  formatStorageBytes,
  planCatalog,
  planList,
  type PlanId,
} from "@/shared/plans";
import KeyIcon from "../key-icon";
import AccountHeading from "./heading";
import ProfileIcon, { IconImage, iconUrl } from "./profile-icon";
import type { accountData } from "./data";

export type AccountData = Awaited<ReturnType<typeof accountData>>;

const symbols = {
  plan: "M3 7l5 4 4-7 4 7 5-4-2 10H5zM6 20h12",
  routing:
    "M3 12h5a4 4 0 0 0 4-4V5h8m-3-3 3 3-3 3M8 12a4 4 0 0 1 4 4v3h8m-3-3 3 3-3 3",
  history: "M6 3h8l5 5v13H5V3zM14 3v6h5M8 14l3 3 5-5",
  support: "M4 13a8 8 0 1 1 4 5L3 20l1-5zM10 9a2 2 0 1 1 3 2l-1 1m0 3h.01",
  edit: "M4 20l4-1L21 6l-3-3L5 16zM15 6l3 3",
  arrow: "M9 5l7 7-7 7",
};

function SymbolIcon({ icon }: { icon: keyof typeof symbols | "key" }) {
  return icon === "key" ? (
    <KeyIcon />
  ) : (
    <svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true">
      <path d={symbols[icon]} />
    </svg>
  );
}

// First login exposes the complete forms. The board keeps each group in a single row.
function Group({
  compact,
  icon,
  title,
  value,
  children,
}: {
  compact: boolean;
  icon: "key" | "plan" | "routing" | "history";
  title: string;
  value?: string;
  children: ReactNode;
}) {
  if (compact)
    return (
      <details className="account-group">
        <summary>
          <SymbolIcon icon={icon} />
          <span>{title}</span>
          <small>{value}</small>
          <SymbolIcon icon="arrow" />
        </summary>
        <div className="account-fields">{children}</div>
      </details>
    );
  return (
    <section className="account-section" aria-label={title}>
      <h2>
        {icon === "key" && <KeyIcon />}
        {title}
      </h2>
      {children}
    </section>
  );
}

function RoutingPreference({
  boardId,
  compact,
}: {
  boardId: string;
  compact: boolean;
}) {
  const key = "taka:hayate-routing:v1:" + boardId;
  const [enabled, setEnabled] = useState<boolean>();
  const [error, setError] = useState(false);
  useEffect(() => {
    function read() {
      try {
        // The previous "gemini" mode meant both switches had been explicitly enabled.
        setEnabled(localStorage.getItem(key) === "gemini");
        setError(false);
      } catch {
        setEnabled(undefined);
        setError(true);
      }
    }
    read();
    window.addEventListener("storage", read);
    window.addEventListener("pageshow", read);
    return () => {
      window.removeEventListener("storage", read);
      window.removeEventListener("pageshow", read);
    };
  }, [key]);

  function save(value: boolean) {
    try {
      if (value) localStorage.setItem(key, "gemini");
      else localStorage.removeItem(key);
      setEnabled(value);
      setError(false);
    } catch {
      setError(true);
    }
  }

  return (
    <Group
      compact={compact}
      icon="routing"
      title="ざっくり依頼の振り分け"
      value={enabled === undefined ? "—" : enabled ? "オン" : "オフ"}
    >
      <div className="routing-preference">
        <label>
          <input
            type="checkbox"
            role="switch"
            autoComplete="off"
            aria-describedby="routing-note"
            checked={enabled === true}
            disabled={enabled === undefined}
            onChange={(event) => save(event.currentTarget.checked)}
          />
          ハヤテに自動で割り振ってもらう
        </label>
        <p id="routing-note">
          オンにすると、ハヤテが完了実績からプロジェクトと担当 AI
          を選びます。候補が絞れ、Gemini
          を利用できる場合は、分類・匿名の候補番号・実績件数のみを送ります。依頼本文や名前は送りません。オフなら自動で割り振りません。
        </p>
        <p>設定はこのブラウザのボードごとに保存します。</p>
        {error && (
          <p role="alert">
            設定を保存できません。ブラウザの保存設定を確認してください。
          </p>
        )}
      </div>
    </Group>
  );
}

function isOverLimit(used: number, limit: number | null) {
  return limit !== null && used > limit;
}

function BoardPlanSection({
  boardId,
  compact,
  busy,
  plan,
  refresh,
}: {
  boardId?: string;
  compact: boolean;
  busy: boolean;
  plan: AccountData["plan"];
  refresh: () => void;
}) {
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
  const targetLimits = planCatalog[selectedId].limits;
  const exceedsTarget =
    selectedId !== currentPlan.id &&
    (isOverLimit(usage.attachmentStorageBytes, targetLimits.attachmentStorageLimitBytes) ||
      isOverLimit(usage.monthlyAiCalls, targetLimits.monthlyAiCallsLimit) ||
      isOverLimit(usage.activeSchedules, targetLimits.activeScheduleLimit) ||
      isOverLimit(usage.activeAgents, targetLimits.activeAgentLimit));

  const usageRows = [
    {
      label: "添付ファイル保存容量",
      value: `${formatStorageBytes(usage.attachmentStorageBytes)} / ${formatStorageBytes(currentPlan.attachmentStorageLimitBytes)}`,
      over: isOverLimit(
        usage.attachmentStorageBytes,
        currentPlan.attachmentStorageLimitBytes,
      ),
    },
    {
      label: `相棒 AI（${usage.monthlyAiCallsMonth}）`,
      value: `${usage.monthlyAiCalls.toLocaleString("ja-JP")} / ${currentPlan.monthlyAiCallsLimit === null ? "無制限" : currentPlan.monthlyAiCallsLimit.toLocaleString("ja-JP")} 回`,
      over: isOverLimit(usage.monthlyAiCalls, currentPlan.monthlyAiCallsLimit),
    },
    {
      label: "有効な定期タスク",
      value: `${usage.activeSchedules.toLocaleString("ja-JP")} / ${currentPlan.activeScheduleLimit === null ? "無制限" : currentPlan.activeScheduleLimit.toLocaleString("ja-JP")} 件`,
      over: isOverLimit(usage.activeSchedules, currentPlan.activeScheduleLimit),
    },
    {
      label: "有効な AI エージェント",
      value: `${usage.activeAgents.toLocaleString("ja-JP")} / ${currentPlan.activeAgentLimit === null ? "無制限" : currentPlan.activeAgentLimit.toLocaleString("ja-JP")} 体`,
      over: isOverLimit(usage.activeAgents, currentPlan.activeAgentLimit),
    },
  ];
  const hasCurrentOverage = usageRows.some((row) => row.over);

  async function savePlan(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!boardId || busy || saving || selectedId === currentPlan.id) return;
    setSaving(true);
    setPlanError("");
    setPlanNotice("");
    try {
      const response = await fetch("/api/account/plan", {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: selectedId, boardId }),
      });
      if (response.status === 401) {
        setPlanError("再ログインしてからお試しください。");
        return;
      }
      const payload = (await response.json().catch(() => null)) as
        | {
            plan?: Omit<AccountData["plan"], "usage">;
            usage?: AccountData["plan"]["usage"];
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
      refresh();
    } catch {
      setPlanError(
        "プランを変更できませんでした。通信と端末の設定をご確認ください。",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Group
      compact={compact}
      icon="plan"
      title="ボードのプラン"
      value={currentPlan.name}
    >
      <div className="board-plan">
        <p className="plan-current">
          現在のプラン：<strong>{currentPlan.name}</strong>
        </p>
        <p className="plan-lead">{currentPlan.summary}</p>
        {boardId && (
          <>
            <dl className="plan-usage" aria-label="現在の利用状況">
              {usageRows.map((row) => (
                <div key={row.label} className="plan-usage-row">
                  <dt>{row.label}</dt>
                  <dd>
                    <span>{row.value}</span>
                    {row.over && <span className="plan-over">上限超過中</span>}
                  </dd>
                </div>
              ))}
            </dl>
            {hasCurrentOverage && (
              <p className="plan-note">
                上限を超えている項目も既存データは閲覧・削除できます。上限未満になるまで新規追加できません。
              </p>
            )}
            <form className="plan-form" onSubmit={savePlan}>
              <fieldset className="plan-choices">
                <legend>プランを選択</legend>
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
              {planNotice && (
                <p className="notice" role="status">
                  {planNotice}
                </p>
              )}
            </form>
          </>
        )}
      </div>
    </Group>
  );
}

export default function AccountContent({
  email,
  name,
  keys,
  history,
  plan,
  boardId,
  compact = false,
  refresh,
  iconRevision,
  onIconSaved,
}: AccountData & { compact?: boolean; refresh: () => void; onIconSaved?: (revision: string | null) => void }) {
  const id = loginId(email);
  // Avoid offering actions before the form has hydrated.
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    setBusy(false);
  }, []);
  const [displayName, setDisplayName] = useState(name);
  const [iconOverride, setIconOverride] = useState<string | null>();
  const revision = iconOverride === undefined ? iconRevision : iconOverride;

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editingProfile, setEditingProfile] = useState(false);
  const feedback = error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : notice ? (
    <p className="notice" role="status">
      {notice}
    </p>
  ) : null;

  async function run(
    operation: () => Promise<{ error: { status?: number } | null }>,
    success: string,
    profileChange = false,
  ) {
    if (busy) return;
    setEditingProfile(profileChange);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await operation();
      if (result.error) {
        setError(
          result.error.status === 401 || result.error.status === 403
            ? "再ログインしてからお試しください。"
            : "操作を完了できませんでした。もう一度お試しください。",
        );
        return;
      }
      if (!success) {
        location.replace("/login");
        return;
      }
      setNotice(success);
      refresh();
    } catch {
      setError(
        "操作を完了できませんでした。通信と端末の設定をご確認ください。",
      );
    } finally {
      setBusy(false);
    }
  }
  const identifier = id ? "ログインID　" + id : email;
  const initials = Array.from(name || identifier).slice(0, 2).join("").toUpperCase();
  const iconEditor = <ProfileIcon revision={revision} initials={initials} onSaved={(value) => {
    setIconOverride(value);
    onIconSaved?.(value);
  }} />;
  const profile = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          () => client.updateUser({ name: displayName.trim() }),
          "名前を保存しました。",
          true,
        );
      }}
    >
      <label>
        名前
        <input
          value={displayName}
          onChange={(e) => {
            setDisplayName(e.target.value);
            if (editingProfile) {
              setNotice("");
              setError("");
            }
          }}
          autoComplete="name"
          required
          maxLength={64}
        />
      </label>
      <button
        className="secondary"
        disabled={busy || !displayName.trim() || displayName.trim() === name}
      >
        名前を保存
      </button>
    </form>
  );
  return (
    <>
      {compact ? (
        <details className="account-group profile-editor">
          <summary aria-label="プロフィールを編集">
            <span className="account-avatar" aria-hidden="true">
              {initials}
              {revision && <IconImage key={revision} src={iconUrl(revision)} />}
            </span>
            <span>
              <strong>{name || "プロフィール"}</strong>
              <small>{identifier}</small>
            </span>
            <SymbolIcon icon="edit" />
          </summary>
          <div className="account-fields">
            {iconEditor}
            {profile}
            {editingProfile && feedback}
          </div>
        </details>
      ) : (
        <>
          <AccountHeading href="/" back="Todo を開く" title="アカウント設定" />
          <section
            className="account-section"
            aria-labelledby="account-support-heading"
          >
            <h2 id="account-support-heading">サポート</h2>
            <a href="/account/support">サポートに問い合わせ →</a>
          </section>
        </>
      )}
      <BoardPlanSection
        boardId={boardId}
        compact={compact}
        busy={busy}
        plan={plan}
        refresh={refresh}
      />
      {!id && (
        <Group
          compact={compact}
          icon="key"
          title="パスキー"
          value={keys.length + "件"}
        >
          <p>
            Face
            ID、指紋、端末のPINなどでログインできます。生体情報は鷹に送られません。
          </p>
          {keys.length > 0 ? (
            <ul>
              {keys.map((key) => (
                <li key={key.id} className="row">
                  <div>
                    <strong>{key.name}</strong>
                    <small>{key.date} 登録</small>
                  </div>
                  <button
                    className="remove"
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          `「${key.name}」を鷹から削除しますか？メールの確認コードでもログインできます。`,
                        )
                      )
                        void run(
                          () => client.passkey.deletePasskey({ id: key.id }),
                          "パスキーを削除しました。",
                        );
                    }}
                  >
                    削除
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">パスキーはまだ登録されていません。</p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!window.isSecureContext || !window.PublicKeyCredential) {
                setEditingProfile(false);
                setError(
                  "この環境ではパスキーを登録できません。対応ブラウザでお試しください。",
                );
                return;
              }
              const form = e.currentTarget;
              const label = String(new FormData(form).get("label") ?? "");
              void run(async () => {
                const result = await client.passkey.addPasskey({
                  name: label.trim() || undefined,
                });
                if (!result.error) form.reset();
                return result;
              }, "パスキーを登録しました。");
            }}
          >
            <label>
              パスキーの名前（任意）
              <input
                maxLength={64}
                name="label"
                placeholder="例　自分のスマホ"
              />
            </label>
            <button disabled={busy} className="primary">
              <KeyIcon />
              パスキーを{keys.length ? "追加" : "登録"}
            </button>
          </form>
          {compact && !editingProfile && feedback}
        </Group>
      )}
      {boardId && (
        <RoutingPreference key={boardId} boardId={boardId} compact={compact} />
      )}
      {!compact && feedback}
      {!compact && (
        <section className="account-section">
          <h2>プロフィール</h2>
          <p>{identifier}</p>
          {iconEditor}
          {profile}
        </section>
      )}
      <Group compact={compact} icon="history" title="同意履歴">
        <p>同意日時は日本時間です。</p>
        <ul className="account-history">
          {history.map((d) => (
            <li key={d.kind + d.version}>
              <a href={`/${d.kind}?v=${d.version}`}>
                <span>
                  {d.kind === "terms" ? "利用規約" : "プライバシーポリシー"} 第
                  {d.version}版
                </span>
                <small>{d.acceptedAt}</small>
              </a>
            </li>
          ))}
        </ul>
      </Group>
      {compact ? (
        <>
          <a className="account-support" href="#support">
            <SymbolIcon icon="support" />
            サポートに問い合わせ
            <SymbolIcon icon="arrow" />
          </a>
          <button className="account-exit" data-action="logout">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M10 4H4v16h6M9 12h12m-5-5 5 5-5 5" />
            </svg>
            ログアウト
          </button>
        </>
      ) : (
        <button
          className="link"
          disabled={busy}
          onClick={() => run(signOut, "")}
        >
          ログアウト
        </button>
      )}
    </>
  );
}
