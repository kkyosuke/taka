import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { notFoundContent, notFoundMetadata } from "../../src/shared/not-found.ts";

test("404 のメタデータは日本語タイトルと noindex, nofollow を返す", () => {
  assert.equal(notFoundMetadata.title, "ページが見つかりません | TAKA");
  assert.deepEqual(notFoundMetadata.robots, { index: false, follow: false });
});

test("404 の案内内容とリンク先は安全な固定経路のみで構成される", () => {
  assert.equal(notFoundContent.code, "404");
  assert.equal(notFoundContent.heading, "ページが見つかりません");
  assert.ok(notFoundContent.description.length > 0);
  assert.deepEqual(notFoundContent.primaryLink, {
    href: "/",
    label: "トップページへ戻る",
  });
  assert.deepEqual(notFoundContent.secondaryLinks, [
    { href: "/login", label: "ログイン" },
    { href: "/demo", label: "デモを見る" },
    {
      href: "https://kyosuke.dev/about?service=taka#contact",
      label: "お問い合わせ",
    },
  ]);
  for (const link of [notFoundContent.primaryLink, ...notFoundContent.secondaryLinks]) {
    assert.match(link.href, /^(\/|https:\/\/)/);
    assert.ok(link.label.trim().length > 0);
  }
});

test("not-found.tsx は静的ページとして実装され、認証・DB・要求パスを参照しない", () => {
  const source = readFileSync(new URL("../../src/app/not-found.tsx", import.meta.url), "utf8");
  assert.match(source, /export const metadata:\s*Metadata\s*=\s*notFoundMetadata;/);
  assert.ok(source.includes('import "./not-found.css";'));
  assert.ok(source.includes('src="/brand/mascot.svg"'));
  for (const forbidden of [
    "cookies(",
    "headers(",
    "getSession",
    "getTaskDatabase",
    "usePathname",
    "searchParams",
    "dangerouslySetInnerHTML",
  ]) {
    assert.equal(source.includes(forbidden), false, `Unexpected dynamic/unsafe reference: ${forbidden}`);
  }
});
