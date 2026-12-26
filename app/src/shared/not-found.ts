// Single source of truth for the custom 404 page metadata and navigation links.
// Keep this module free of ORM/SDK dependencies.

import { noIndexRobots } from "./seo.ts";
import { TOKUSHOHO_CONTACT_URL } from "./tokushoho.ts";

export const notFoundMetadata = {
  title: "ページが見つかりません | TAKA",
  robots: noIndexRobots,
} as const;

export const notFoundContent = Object.freeze({
  code: "404",
  heading: "ページが見つかりません",
  description:
    "お探しのページは移動または削除されたか、URLが間違っている可能性があります。",
  primaryLink: Object.freeze({
    href: "/",
    label: "トップページへ戻る",
  }),
  secondaryLinks: Object.freeze([
    Object.freeze({ href: "/login", label: "ログイン" }),
    Object.freeze({ href: "/demo", label: "デモを見る" }),
    Object.freeze({
      href: TOKUSHOHO_CONTACT_URL,
      label: "お問い合わせ",
    }),
  ]),
});
