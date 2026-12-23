"use client";

import { serverErrorTitle } from "@/shared/server-error";
import ServerErrorView from "./error-view";
import "./style.css";

// Root fallback when layout.tsx itself throws. Self-contained shell with noindex and no dynamic IO.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset?: () => void;
}) {
  function retry() {
    if (typeof reset === "function") reset();
    else location.reload();
  }

  return (
    <html lang="ja">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, nofollow" />
        <title>{serverErrorTitle}</title>
        <link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48" />
        <link rel="icon" href="/brand/icon.svg" type="image/svg+xml" sizes="any" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180" />
      </head>
      <body>
        <header className="account-shell-header">
          <a href="/" aria-label="taka ホーム">
            <img width="34" src="/brand/icon.svg" alt="" />
            <img width="76" src="/brand/wordmark.svg" alt="taka" />
          </a>
        </header>
        <main>
          <ServerErrorView digest={error?.digest} onRetry={retry} />
        </main>
      </body>
    </html>
  );
}
