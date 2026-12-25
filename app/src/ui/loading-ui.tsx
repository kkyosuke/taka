"use client";

import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from "react";

export function SkeletonBar({
  width,
  height = 12,
  variant,
  className = "",
  style,
}: {
  width: string;
  height?: number;
  variant?: "strong" | "rect" | "circle" | "warm";
  className?: string;
  style?: CSSProperties;
}) {
  const variantClass = variant ? ` taka-sk--${variant}` : "";
  return (
    <span
      className={`taka-sk${variantClass}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
      style={{ inlineSize: width, blockSize: `${height}px`, ...style }}
    />
  );
}

export function PlanPaymentSkeleton({
  announcement = "お支払い方法を確認しています…",
}: {
  announcement?: string;
}) {
  return (
    <span className="taka-sk-plan-payment" aria-busy="true">
      <span className="taka-sr-only">{announcement}</span>
      <SkeletonBar width="min(260px, 78%)" height={14} />
    </span>
  );
}

export function PlanInvoicesSkeleton({
  rows = 2,
  announcement = "請求履歴を読み込んでいます…",
}: {
  rows?: number;
  announcement?: string;
}) {
  const widths = ["62%", "50%", "58%"];
  return (
    <div className="taka-sk-plan-invoices" aria-busy="true">
      <span className="taka-sr-only">{announcement}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="taka-sk-plan-invoice-row" aria-hidden="true">
          <div className="taka-sk-plan-invoice-main">
            <SkeletonBar width={widths[i % widths.length]} height={14} variant="strong" />
            <SkeletonBar width="40%" height={11} />
          </div>
          <SkeletonBar width="64px" height={14} variant="strong" />
        </div>
      ))}
    </div>
  );
}

export function BusyButton({
  busy,
  busyLabel,
  className = "",
  disabled,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  busy: boolean;
  busyLabel?: string;
  children: ReactNode;
}) {
  return (
    <button
      {...rest}
      className={`taka-busy-btn${className ? ` ${className}` : ""}`}
      disabled={disabled || busy}
      data-busy={busy ? "true" : "false"}
      aria-busy={busy || undefined}
    >
      <span className="taka-busy-label">{children}</span>
      {busy && busyLabel ? <span className="taka-sr-only">{busyLabel}</span> : null}
    </button>
  );
}
