// Single source of truth for the custom 500 error pages (error.tsx & global-error.tsx).
// Keep this module free of ORM/SDK dependencies.

import { appPath, sitePath } from "./routes.ts";
import { TOKUSHOHO_CONTACT_URL } from "./tokushoho.ts";

export const serverErrorTitle = "エラーが発生しました | TAKA";

export const serverErrorContent = Object.freeze({
  code: "500",
  heading: "エラーが発生しました",
  description:
    "ページの表示中に問題が発生しました。時間をおいて再度お試しください。",
  retryLabel: "もう一度試す",
  referenceLabel: "お問い合わせ番号",
  secondaryLinks: Object.freeze([
    Object.freeze({ href: sitePath, label: "トップページへ戻る" }),
    Object.freeze({ href: appPath, label: "ボードを開く" }),
    Object.freeze({
      href: TOKUSHOHO_CONTACT_URL,
      label: "お問い合わせ",
    }),
  ]),
});

const safeDigestPattern = /^[A-Za-z0-9_-]{1,64}$/;

// Only expose opaque Next.js error digests; never render raw error messages or stack traces.
export function safeErrorDigest(digest: unknown): string | null {
  return typeof digest === "string" && safeDigestPattern.test(digest)
    ? digest
    : null;
}
