"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

export default function SupportForm() {
  const posting = useRef(false);
  const attempt = useRef<{ id: string; subject: string; body: string } | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  useEffect(() => setReady(true), []);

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
      <label htmlFor="support-subject">件名</label>
      <input id="support-subject" required maxLength={100} value={subject} readOnly={!ready || busy}
        aria-describedby="support-subject-limit" onChange={(e) => setSubject(e.currentTarget.value)} />
      <small id="support-subject-limit">1行・100文字以内</small>
      <label htmlFor="support-body">お問い合わせ内容</label>
      <textarea id="support-body" required maxLength={3000} rows={7} value={body} readOnly={!ready || busy}
        aria-describedby="support-body-limit" onChange={(e) => setBody(e.currentTarget.value)} />
      <small id="support-body-limit">3,000文字以内・24時間に5件まで</small>
      <button className="primary" type="submit" disabled={!ready || busy}>{busy ? "送信中…" : "問い合わせを送信"}</button>
      {error && <p className="error" role="alert">{error}</p>}
      {receipt && <p role="status">お問い合わせを受け付けました。受付ID：{receipt}</p>}
    </form>
  );
}
