"use client";
import { useEffect, useState } from "react";
import { loginId } from "@/lib/login-id";
import { signOut } from "@/lib/client";
import PwaStartup from "../pwa-startup";
import type { consentStatus, Kind } from "@/server/legal";
import { hayateChatTerms } from "@/lib/hayate-chat-terms";

const labels = { terms: "利用規約", privacy: "プライバシーポリシー" };
export default function ConsentForm({
  documents,
  email,
  subject,
  resume,
  startup = false,
}: {
  documents: Awaited<ReturnType<typeof consentStatus>>;
  email: string;
  subject: string;
  resume?: string;
  startup?: boolean;
}) {
  const [confirmed, setConfirmed] = useState<Kind[]>([]);
  const [geminiAllowed, setGeminiAllowed] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  useEffect(() => setBusy(false), []);
  const pending = documents.filter((d) => !d.acceptedAt);
  const update = pending.some((d) => d.version > 1);
  async function submit() {
    if (busy || stale || pending.length !== confirmed.length) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/legal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject,
          confirmed,
          ...(geminiAllowed ? { hayateChatVersion: hayateChatTerms.version } : {}),
          ...Object.fromEntries(documents.map((d) => [d.kind, d.version])),
        }),
      });
      if (response.ok) {
        if (resume) location.replace(resume + location.hash);
        else location.reload();
        return;
      }
      if ([401, 403, 409].includes(response.status)) {
        setStale(true);
        setError(
          "ログイン状態または文書の版が変わりました。再読み込みしてご確認ください。",
        );
      } else setError("保存できませんでした。もう一度お試しください。");
    } catch {
      setError("通信できませんでした。接続を確認して再試行してください。");
    }
    setBusy(false);
  }
  return (
    <section className="legal-form">
      {startup && <PwaStartup />}
      <div className="sky">
        <img src="/brand/mascot.svg" width="72" alt="ハヤテ" />
      </div>
      <h1>{update ? "改定内容のご確認" : "ご利用前の確認"}</h1>
      <p className="identity">{loginId(email) ?? email}</p>
      <p>
        各文書を開いて内容をご確認ください。同意するまで、ボードと接続中のAIの操作は停止します。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {documents.map((d) => (
          <div className="legal-item" key={d.kind}>
            <a
              href={`/${d.kind}?v=${d.version}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {labels[d.kind]}を読む <span aria-hidden="true">↗</span>
            </a>
            <small>
              第{d.version}版　{d.publishedOn} 公開
            </small>
            {d.acceptedAt ? (
              <p className="accepted">同意済み</p>
            ) : (
              <>
                <p>{d.summary}</p>
                <label>
                  <input
                    type="checkbox"
                    required
                    disabled={busy || stale}
                    checked={confirmed.includes(d.kind)}
                    onChange={(e) =>
                      setConfirmed(
                        e.target.checked
                          ? [...confirmed, d.kind]
                          : confirmed.filter((k) => k !== d.kind),
                      )
                    }
                  />
                  {labels[d.kind]}に同意する
                </label>
              </>
            )}
          </div>
        ))}
        {documents.every((d) => !d.acceptedAt) && <div className="legal-item">
          <a href={`/terms/hayate-chat?v=${hayateChatTerms.version}`} target="_blank" rel="noopener noreferrer">
            {hayateChatTerms.title}（任意） <span aria-hidden="true">↗</span>
          </a>
          <p>{hayateChatTerms.scope}</p>
          <p>{hayateChatTerms.choice}</p>
          <label>
            <input type="checkbox" checked={geminiAllowed} disabled={busy || stale}
              onChange={(event) => setGeminiAllowed(event.target.checked)} />
            ハヤテの自由質問にGeminiを使うことを許可する
          </label>
        </div>}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {stale ? (
          <button
            type="button"
            className="primary"
            onClick={() => location.reload()}
          >
            再読み込み
          </button>
        ) : (
          <button
            className="primary"
            disabled={busy || pending.length !== confirmed.length}
          >
            同意して続ける
          </button>
        )}
      </form>
      <button
        className="link"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const res = await signOut();
            if (!res.error) {
              location.replace(startup ? "/login?launch=home#todo" : "/login");
              return;
            }
          } catch {}
          setError("ログアウトできませんでした。再試行してください。");
          setBusy(false);
        }}
      >
        同意せずログアウト
      </button>
      <a
        className="link"
        href="https://kyosuke.dev/about#contact"
        rel="noreferrer"
      >
        お問い合わせ
      </a>
    </section>
  );
}
