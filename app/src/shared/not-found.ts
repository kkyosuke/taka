// Single source of truth for the custom 404 page metadata and navigation links.
// Keep this module free of ORM/SDK dependencies.

export const notFoundMetadata = {
  title: "ページが見つかりません | TAKA",
  robots: {
    index: false,
    follow: false,
  },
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
      href: "https://kyosuke.dev/about?service=taka#contact",
      label: "お問い合わせ",
    }),
  ]),
});
