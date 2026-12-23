import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ogDescription, ogImage, siteDescription, siteName, siteOrigin } from "@/shared/seo";
import "./style.css";

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin),
  title: "taka | アカウント",
  description: siteDescription,
  openGraph: {
    type: "website",
    siteName,
    locale: "ja_JP",
    description: ogDescription,
    images: [ogImage],
  },
  twitter: {
    card: "summary_large_image",
    images: [ogImage.url],
  },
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
