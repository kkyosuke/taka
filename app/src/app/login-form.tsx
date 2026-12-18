"use client";
import { useEffect, useState } from "react";
import { client } from "@/lib/client";
import KeyIcon from "./key-icon";

export default function LoginForm({
  registering,
  oauth = false,
}: {
  registering: boolean;
  oauth?: boolean;
}) {
  // Keep pre-hydration input from being lost when React takes over the form.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function finishLogin(fallback: string) {
    if (oauth) {
      location.reload();
      return;
    }
    const hash = location.hash;
    const notification = /^#(notifications|tasks\/[a-zA-Z0-9_-]+)$/.test(hash);
    location.replace(notification ? "/" + hash : fallback);
  }

  async function submit(action: "passkey" | "send" | "verify") {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "passkey") {
        if (!window.isSecureContext || !window.PublicKeyCredential) {
          setError(
            "この環境ではパスキーを使えません。メールでログインしてください。",
          );
          return;
        }
        const result = await client.signIn.passkey();
        if (result.error || !result.data) {
          setError(
            "パスキーでログインできませんでした。もう一度試すか、メールを使ってください。",
          );
          return;
        }
        finishLogin("/");
      } else if (action === "send") {
        const result = await client.emailOtp.sendVerificationOtp({
          email: email.trim(),
          type: "sign-in",
        });
        if (result.error) {
          if (result.error.code === "SIGNUP_RESTRICTED") {
            setError("この環境では新規登録を制限しています。");
            return;
          }
          setError(
            result.error.status === 429
              ? "時間をおいてから再送してください。"
              : "確認コードを送れませんでした。メールアドレスを確認して、もう一度お試しください。",
          );
          return;
        }
        setOtp("");
        if (sent)
          setNotice(
            "確認コードを再送しました。最新のコードを入力してください。",
          );
        setSent(true);
      } else {
        const result = await client.signIn.emailOtp({
          email: email.trim(),
          otp,
          name: name.trim() || undefined,
        });
        if (result.error) {
          if (result.error.code === "SIGNUP_RESTRICTED") {
            setError("この環境では新規登録を制限しています。");
            return;
          }
          setError(
            result.error.status === 429
              ? "時間をおいてから再度お試しください。"
              : "確認コードが違うか、有効期限が切れています。",
          );
          return;
        }
        finishLogin("/account");
      }
    } catch {
      setError("通信に失敗しました。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel login">
      <div className="sky">
        <img width="86" src="/brand/mascot.svg" alt="ハヤテ" />
      </div>
      <h1>
        {sent
          ? "メールを確認"
          : registering
            ? "アカウントを作成"
            : "TAKAにログイン"}
      </h1>
      {sent ? (
        <p className="intro">
          <strong>{email}</strong>{" "}
          に送った6桁の確認コードを5分以内に入力してください。
        </p>
      ) : registering ? (
        <p className="intro">
          メールで本人確認をした後、この端末にパスキーを登録できます。
        </p>
      ) : (
        <>
          <p className="intro">Face ID・指紋・端末のPINなどを使えます。</p>
          <button
            className="primary"
            disabled={!ready || busy}
            onClick={() => submit("passkey")}
          >
            <KeyIcon />
            パスキーでログイン
          </button>
          <div className="divide">またはメールで続ける</div>
        </>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(sent ? "verify" : "send");
        }}
      >
        {sent ? (
          <label>
            確認コード
            <input
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              pattern="[0-9]{6}"
              maxLength={6}
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
              placeholder="6桁の数字"
            />
          </label>
        ) : (
          <>
            {registering && (
              <label>
                名前
                <input
                  required
                  disabled={!ready}
                  autoComplete="name"
                  maxLength={64}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="表示名"
                />
              </label>
            )}
            <label>
              メールアドレス
              <input
                disabled={!ready}
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </label>
            {!registering && (
              <p className="hint">
                初めての方は確認後にアカウントが作成されます。
              </p>
            )}
          </>
        )}
        <button
          className={sent || registering ? "primary" : "secondary"}
          disabled={!ready || busy || (!sent && registering && !name.trim())}
        >
          {busy ? "処理中…" : sent ? "確認して続ける" : "確認コードを送信"}
        </button>
      </form>
      {!sent && (
        <p className="legal-links">
          <a href="/terms" target="_blank" rel="noreferrer">
            利用規約
          </a>
          <a href="/privacy" target="_blank" rel="noreferrer">
            プライバシーポリシー
          </a>
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {sent ? (
        <div className="actions">
          <button
            disabled={!ready || busy}
            onClick={() => {
              setSent(false);
              setError("");
              setNotice("");
            }}
          >
            入力に戻る
          </button>
          <button disabled={!ready || busy} onClick={() => submit("send")}>
            コードを再送
          </button>
        </div>
      ) : oauth ? null : (
        <a className="link" href={registering ? "/login" : "/register"}>
          {registering ? "ログインに戻る" : "新規登録はこちら"}
        </a>
      )}
    </section>
  );
}
