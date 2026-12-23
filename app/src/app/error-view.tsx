"use client";

import { safeErrorDigest, serverErrorContent } from "@/shared/server-error";
import "./error.css";

export default function ServerErrorView({
  digest,
  pending = false,
  onRetry,
}: {
  digest?: string;
  pending?: boolean;
  onRetry: () => void;
}) {
  const reference = safeErrorDigest(digest);
  return (
    <section
      className="panel login server-error"
      aria-labelledby="server-error-title"
    >
      <div className="sky">
        <img width={86} height={86} src="/brand/mascot.svg" alt="" />
      </div>
      <span className="server-error-badge">{serverErrorContent.code}</span>
      <h1 id="server-error-title">{serverErrorContent.heading}</h1>
      <p className="intro">
        {serverErrorContent.description.split(/(?<=。)/).map((sentence) => (
          <span key={sentence} className="server-error-sentence">
            {sentence}
          </span>
        ))}
      </p>
      {reference && (
        <p className="server-error-digest" role="status">
          {serverErrorContent.referenceLabel}：{reference}
        </p>
      )}
      <button
        type="button"
        className="server-error-action"
        disabled={pending}
        onClick={onRetry}
      >
        {serverErrorContent.retryLabel}
      </button>
      <nav className="server-error-links" aria-label="関連リンク">
        {serverErrorContent.secondaryLinks.map((link) => (
          <a key={link.href} href={link.href}>
            {link.label}
          </a>
        ))}
      </nav>
    </section>
  );
}
