"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { BusyButton } from "@/ui/loading-ui";

export default function SupportForm() {
  return (
    <>
      <p id="support-privacy">
        鷹のサポート担当者がアカウント情報と一緒に確認します。ボードや担当AIには共有しません。
        パスワードや認証コードなどは書かないでください。
      </p>
      <InquiryForm />
      <p>返信は <a href="/account/support/history">問い合わせ・返信履歴を見る</a> から確認できます。添付ファイルやメール送信には対応していません。</p>
    </>
  );
}

function InquiryForm() {
  const posting = useRef(false);
  const attempt = useRef<{ id: string; subject: string; body: string } | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const feedback = useRef<HTMLParagraphElement>(null);
  useEffect(() => setReady(true), []);
  useEffect(() => {
    feedback.current?.scrollIntoView({ block: "nearest" });
  }, [error, receipt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (posting.current) return;
    const title = subject.trim(), text = body.trim();
    setError("");
    setReceipt("");
    if (!title || !text) {
      setError("件名とお問い合わせ内容を入力してください。");
      return;
    }
    posting.current = true;
    setBusy(true);
    try {
      if (attempt.current?.subject !== title || attempt.current?.body !== text)
        attempt.current = { id: crypto.randomUUID(), subject: title, body: text };
      const response = await fetch("/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(attempt.current),
      });
      const result = await response.json();
      if (!response.ok || result.id !== attempt.current.id) {
        setError(typeof result.error === "string" ? result.error : "送信を確認できませんでした。もう一度お試しください。");
        return;
      }
      setReceipt(result.id);
      attempt.current = undefined;
      setSubject("");
      setBody("");
    } catch {
      setError("送信を確認できませんでした。内容は消えていません。そのまま再送できます。");
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }

  return (
    <form className="support-form" aria-label="サポート問い合わせフォーム" aria-describedby="support-privacy" onSubmit={submit}>
      <div className="support-label">
        <label htmlFor="support-subject">件名</label>
        <small id="support-subject-limit">1行・100文字以内</small>
      </div>
      <input id="support-subject" required maxLength={100} value={subject} readOnly={!ready || busy}
        aria-describedby="support-subject-limit" onChange={(e) => setSubject(e.currentTarget.value)} />
      <div className="support-label">
        <label htmlFor="support-body">お問い合わせ内容</label>
        <small id="support-body-limit">3,000文字以内・24時間に5件まで</small>
      </div>
      <textarea id="support-body" required maxLength={3000} rows={7} value={body} readOnly={!ready || busy}
        aria-describedby="support-body-limit" onChange={(e) => setBody(e.currentTarget.value)} />
      <BusyButton className="primary" type="submit" disabled={!ready} busy={busy} busyLabel="送信中…">
        問い合わせを送信
      </BusyButton>
      <div className="support-feedback">
        {error && <p ref={feedback} className="error" role="alert">{error}</p>}
        {receipt && <p ref={feedback} role="status">お問い合わせを受け付けました。受付ID：{receipt}</p>}
      </div>
    </form>
  );
}
