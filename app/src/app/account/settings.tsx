"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { client } from "@/lib/client";
import { loginId } from "@/lib/login-id";
import KeyIcon from "../key-icon";
import type { BoardPlan } from "@/server/plans/policy";

type Props = {
  boardId?: string;
  history: { kind: string; version: number; acceptedAt: string }[];
  email: string;
  name: string;
  plan: BoardPlan;
  keys: { id: string; name: string; date: string }[];
};

function RoutingPreference({ boardId }: { boardId: string }) {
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
    <section className="account-section routing-preference" aria-labelledby="routing-heading">
      <h2 id="routing-heading">ざっくり依頼の振り分け</h2>
      <label>
        <input type="checkbox" role="switch" autoComplete="off" aria-describedby="routing-note"
          checked={enabled === true} disabled={enabled === undefined}
          onChange={(event) => save(event.currentTarget.checked)} />
        ハヤテに自動で割り振ってもらう
      </label>
      <p id="routing-note">オンにすると、ハヤテが完了実績からプロジェクトと担当 AI を選びます。候補が絞れ、Gemini を利用できる場合は、分類・匿名の候補番号・実績件数のみを送ります。依頼本文や名前は送りません。オフなら自動で割り振りません。</p>
      <p>設定はこのブラウザのボードごとに保存します。</p>
      {error && <p role="alert">設定を保存できません。ブラウザの保存設定を確認してください。</p>}
    </section>
  );
}

export default function Settings({ email, name, keys, history, plan, boardId }: Props) {
  const id = loginId(email);
  const router = useRouter();
  // Avoid offering actions before the form has hydrated.
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    setBusy(false);
  }, []);
  const [displayName, setDisplayName] = useState(name);

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function run(
    operation: () => Promise<{ error: { status?: number } | null }>,
    success: string,
  ) {
    if (busy) return;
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
      router.refresh();
    } catch {
      setError(
        "操作を完了できませんでした。通信と端末の設定をご確認ください。",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="row account-heading">
        <a href="/" title="Todo を開く" aria-label="Todo を開く">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 12H5m6-6-6 6 6 6" />
          </svg>
        </a>
        <h1>アカウント設定</h1>
      </div>
      <section className="account-section" aria-labelledby="account-support-heading">
        <h2 id="account-support-heading">サポート</h2>
        <a href="/account/support">サポートに問い合わせ →</a>
      </section>
      <section className="account-section" aria-labelledby="board-plan-heading">
        <h2 id="board-plan-heading">ボードのプラン</h2>
        <p>現在のプラン：無料</p>
        <p>すべての機能を無料で利用できます。プランで異なるのはボード全体の添付ファイル保存容量だけです。</p>
        <p>
          保存容量の上限：
          {plan.attachmentStorageLimitBytes === null
            ? "未設定"
            : plan.attachmentStorageLimitBytes.toLocaleString("ja-JP") + " バイト"}
        </p>
      </section>
      {boardId && <RoutingPreference key={boardId} boardId={boardId} />}
      {!id && <section className="account-section">
        <h2>
          <KeyIcon />
          パスキー
        </h2>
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
            <input maxLength={64} name="label" placeholder="例　自分のスマホ" />
          </label>
          <button disabled={busy} className="primary">
            <KeyIcon />
            パスキーを{keys.length ? "追加" : "登録"}
          </button>
        </form>
      </section>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <section className="account-section">
        <h2>プロフィール</h2>
        <p>{id ? "ログインID　" + id : email}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              () => client.updateUser({ name: displayName.trim() }),
              "名前を保存しました。",
            );
          }}
        >
          <label>
            名前
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              autoComplete="name"
              required
              maxLength={64}
            />
          </label>
          <button
            className="secondary"
            disabled={
              busy || !displayName.trim() || displayName.trim() === name
            }
          >
            名前を保存
          </button>
        </form>
      </section>
      <section className="account-section">
        <h2>同意履歴</h2>
        <p>同意日時は日本時間です。</p>
        <ul className="account-history">
          {history.map((d) => (
            <li key={d.kind + d.version}>
              <a href={`/${d.kind}?v=${d.version}`}>
                <span>{d.kind === "terms" ? "利用規約" : "プライバシーポリシー"} 第{d.version}版</span>
                <small>{d.acceptedAt}</small>
              </a>
            </li>
          ))}
        </ul>
      </section>
      <button
        className="link"
        disabled={busy}
        onClick={() => run(() => client.signOut(), "")}
      >
        ログアウト
      </button>
    </>
  );
}
