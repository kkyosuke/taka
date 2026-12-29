"use client";
import { useEffect, useState } from "react";
import { client } from "@/lib/client";
import { loginAddress } from "@/lib/login-id";
import { appPath, legacyBoardHashPattern } from "@/shared/routes";
import { showErrorToast, showSuccessToast } from "@/ui/toast-ui";
import KeyIcon from "./key-icon";
import PwaStartup from "./pwa-startup";
import type { StartupCompanion } from "./startup-companion";

export default function LoginForm({
  registering,
  oauth = false,
  switchHref,
  startup,
}: {
  registering: boolean;
  oauth?: boolean;
  switchHref?: string;
  startup?: StartupCompanion;
}) {
  // Keep pre-hydration input from being lost when React takes over the form.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [identifier, setIdentifier] = useState("");
  const [passwordStep, setPasswordStep] = useState(false);
  const [password, setPassword] = useState("");
  const useId = !registering && !identifier.includes("@");
  const [name, setName] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  function finishLogin(fallback: string) {
    if (oauth) {
      location.reload();
      return;
    }
    if (startup) {
      location.replace(appPath + startup.entry);
      return;
    }
    const hash = location.hash;
    location.replace(legacyBoardHashPattern.test(hash) ? appPath + hash : fallback);
  }

  async function submit(action: "password" | "passkey" | "send" | "verify") {
    if (busy) return;
    setBusy(true);
    try {
      if (action === "passkey") {
        if (!window.isSecureContext || !window.PublicKeyCredential) {
          showErrorToast(
            "この環境ではパスキーを使えません。メールでログインしてください。",
            { source: "login" },
          );
          return;
        }
        const result = await client.signIn.passkey();
        if (result.error || !result.data) {
          showErrorToast(
            "パスキーでログインできませんでした。もう一度試すか、メールを使ってください。",
            { source: "login" },
          );
          return;
        }
        finishLogin(appPath);
      } else if (action === "password") {
        const address = loginAddress(identifier);
        if (!address) {
          showErrorToast("メールアドレスまたはログインIDを確認してください。", {
            source: "login",
          });
          return;
        }
        // Non-email IDs always enter the password step without an account lookup.
        if (!passwordStep) {
          setPasswordStep(true);
          return;
        }
        const result = await client.signIn.email({
          email: address,
          password,
          rememberMe: false,
        });
        if (result.error || !result.data) {
          setPassword("");
          showErrorToast(
            result.error?.status === 429
              ? "時間をおいてから再度お試しください。"
              : "ログインIDまたはパスワードが違います。",
            { source: "login" },
          );
          return;
        }
        finishLogin(appPath);
      } else if (action === "send") {
        const result = await client.emailOtp.sendVerificationOtp({
          email: identifier.trim().toLowerCase(),
          type: "sign-in",
        });
        if (result.error) {
          if (result.error.code === "PASSWORD_REQUIRED") {
            if (registering) {
              showErrorToast("パスワード認証のログインIDです。ログイン画面を開いてください。", {
                source: "login",
              });
            } else {
              setPasswordStep(true);
            }
            return;
          }
          if (result.error.code === "SIGNUP_RESTRICTED") {
            showErrorToast("この環境では新規登録を制限しています。", {
              source: "login",
            });
            return;
          }
          showErrorToast(
            result.error.status === 429
              ? "時間をおいてから再送してください。"
              : "確認コードを送れませんでした。メールアドレスを確認して、もう一度お試しください。",
            { source: "login" },
          );
          return;
        }
        setOtp("");
        if (sent) {
          showSuccessToast(
            "確認コードを再送しました。最新のコードを入力してください。",
            { source: "login" },
          );
        }
        setSent(true);
      } else {
        const result = await client.signIn.emailOtp({
          email: identifier.trim().toLowerCase(),
          otp,
          name: name.trim() || undefined,
        });
        if (result.error) {
          if (result.error.code === "SIGNUP_RESTRICTED") {
            showErrorToast("この環境では新規登録を制限しています。", {
              source: "login",
            });
            return;
          }
          showErrorToast(
            result.error.status === 429
              ? "時間をおいてから再度お試しください。"
              : "確認コードが違うか、有効期限が切れています。",
            { source: "login" },
          );
          return;
        }
        finishLogin("/account");
      }
    } catch {
      showErrorToast("通信に失敗しました。もう一度お試しください。", {
        source: "login",
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel login">
      {startup && <PwaStartup companion={startup} />}
      <div className="sky">
        <img width="86" src={startup?.front ?? "/brand/mascot.svg"} alt={startup?.name ?? "ハヤテ"} />
      </div>
      <h1>
        {passwordStep
          ? "パスワードを入力"
          : sent
            ? "メールを確認"
            : registering
              ? "アカウントを作成"
              : "TAKAにログイン"}
      </h1>
      {passwordStep ? null : sent ? (
        <p className="intro">
          <strong>{identifier}</strong>{" "}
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
          <div className="divide">またはメール・IDで続ける</div>
        </>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(sent ? "verify" : passwordStep || useId ? "password" : "send");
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
              {registering
                ? "メールアドレス"
                : passwordStep
                  ? "ログインID"
                  : "メールアドレスまたはログインID"}
              <input
                disabled={!ready || busy}
                readOnly={passwordStep}
                type={registering ? "email" : "text"}
                autoCapitalize="none"
                spellCheck={false}
                autoComplete={registering ? "email" : "username"}
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder={
                  registering ? "you@example.com" : "you@example.com または ID"
                }
              />
            </label>
            {passwordStep ? (
              <label>
                パスワード
                <input
                  autoFocus
                  required
                  disabled={busy}
                  type="password"
                  autoComplete="current-password"
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            ) : (
              !registering && (
                <p className="hint">
                  登録された認証方式に応じて、確認コードまたはパスワードの入力に進みます。
                </p>
              )
            )}
          </>
        )}
        <button
          className={
            sent || passwordStep || registering ? "primary" : "secondary"
          }
          disabled={!ready || busy || (!sent && registering && !name.trim())}
        >
          {busy
            ? "処理中…"
            : sent
              ? "確認して続ける"
              : passwordStep
                ? "ログイン"
                : registering
                  ? "確認コードを送信"
                  : "次へ"}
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
          <a href="/tokushoho" target="_blank" rel="noreferrer">
            特定商取引法に基づく表記
          </a>
        </p>
      )}
      {passwordStep ? (
        <button
          className="link"
          disabled={busy}
          onClick={() => {
            setPassword("");
            setPasswordStep(false);
          }}
        >
          入力に戻る
        </button>
      ) : sent ? (
        <div className="actions">
          <button
            disabled={!ready || busy}
            onClick={() => {
              setSent(false);
            }}
          >
            入力に戻る
          </button>
          <button disabled={!ready || busy} onClick={() => submit("send")}>
            コードを再送
          </button>
        </div>
      ) : oauth && !switchHref ? null : (
        <a className="link" href={switchHref ?? ((registering ? "/login" : "/register") + (startup?.entry ?? ""))}>
          {registering ? "ログインに戻る" : "新規登録はこちら"}
        </a>
      )}
    </section>
  );
}
