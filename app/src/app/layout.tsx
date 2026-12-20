import type { ReactNode } from "react";
import "./style.css";

export const metadata = {
  title: "taka | アカウント",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
      { url: "/brand/icon.svg", type: "image/svg+xml", sizes: "any" },
    ],
    apple: { url: "/apple-touch-icon.png", sizes: "180x180" },
  },
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <header className="account-shell-header">
          <a href="/" aria-label="taka ホーム">
            <img width="34" src="/brand/icon.svg" alt="" />
            <img width="76" src="/brand/wordmark.svg" alt="taka" />
          </a>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
