import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  safeErrorDigest,
  serverErrorContent,
  serverErrorTitle,
} from "../../src/shared/server-error.ts";

test("500 の案内文・タイトル・リンク先は安全な固定経路のみで構成される", () => {
  assert.equal(serverErrorTitle, "エラーが発生しました | TAKA");
  assert.equal(serverErrorContent.code, "500");
  assert.equal(serverErrorContent.heading, "エラーが発生しました");
  assert.ok(serverErrorContent.description.length > 0);
  assert.equal(serverErrorContent.retryLabel, "もう一度試す");
  assert.equal(serverErrorContent.referenceLabel, "お問い合わせ番号");
  assert.deepEqual(serverErrorContent.secondaryLinks, [
    { href: "/", label: "トップページへ戻る" },
    { href: "/app", label: "ボードを開く" },
    {
      href: "https://kyosuke.dev/about?service=taka#contact",
      label: "お問い合わせ",
    },
  ]);
  for (const link of serverErrorContent.secondaryLinks) {
    assert.match(link.href, /^(\/|https:\/\/)/);
    assert.ok(link.label.trim().length > 0);
  }
});

test("safeErrorDigest は安全な不透明 digest のみ許可し、内部メッセージや長大文字列を拒否する", () => {
  assert.equal(safeErrorDigest("1234567890"), "1234567890");
  assert.equal(safeErrorDigest("NEXT_DIGEST-abc_01"), "NEXT_DIGEST-abc_01");
  assert.equal(safeErrorDigest("a".repeat(64)), "a".repeat(64));

  for (const invalid of [
    "",
    "a".repeat(65),
    "no such table: legal_document",
    "<script>alert(1)</script>",
    "digest with space",
    "line1\nline2",
    "secret/path",
    undefined,
    null,
    12345,
    {},
  ]) {
    assert.equal(safeErrorDigest(invalid), null, String(invalid));
  }
});

test("error.tsx / global-error.tsx / error-view.tsx は noindex と安全設計を守る", () => {
  const errorSource = readFileSync(
    new URL("../../src/app/error.tsx", import.meta.url),
    "utf8",
  );
  const globalSource = readFileSync(
    new URL("../../src/app/global-error.tsx", import.meta.url),
    "utf8",
  );
  const viewSource = readFileSync(
    new URL("../../src/app/error-view.tsx", import.meta.url),
    "utf8",
  );

  for (const [name, src] of [
    ["error.tsx", errorSource],
    ["global-error.tsx", globalSource],
    ["error-view.tsx", viewSource],
  ] as const) {
    assert.ok(src.startsWith('"use client";'), `${name} must be a Client Component`);
    for (const forbidden of [
      "error.message",
      "error.stack",
      "dangerouslySetInnerHTML",
      "cookies(",
      "headers(",
      "getSession",
      "getTaskDatabase",
    ]) {
      assert.equal(
        src.includes(forbidden),
        false,
        `${name} must not reference ${forbidden}`,
      );
    }
  }

  assert.ok(errorSource.includes('<meta name="robots" content="noindex, nofollow" />'));
  assert.ok(errorSource.includes("router.refresh()"));
  assert.ok(errorSource.includes("reset()"));
  assert.ok(errorSource.includes("serverErrorTitle"));

  assert.ok(globalSource.includes('<html lang="ja">'));
  assert.ok(globalSource.includes('<meta name="robots" content="noindex, nofollow" />'));
  assert.ok(globalSource.includes('import "./style.css";'));
  assert.ok(globalSource.includes("location.reload()"));
  assert.ok(globalSource.includes("serverErrorTitle"));

  assert.ok(viewSource.includes('import "./error.css";'));
  assert.ok(viewSource.includes('src="/brand/mascot.svg"'));
  assert.ok(viewSource.includes("safeErrorDigest(digest)"));
});
