import type { ReactNode } from "react";
import "./style.css";

export const metadata = {
  title: "taka | アカウント",
  icons: { icon: "/brand/icon.svg" },
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <header>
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
