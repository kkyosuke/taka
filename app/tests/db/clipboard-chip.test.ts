import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadClipboardChip() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/share-target.js", "utf8"), {
    window,
    URL,
    URLSearchParams,
  });
  runInNewContext(readFileSync("public/live/clipboard-chip.js", "utf8"), {
    window,
    URL,
    URLSearchParams,
  });
  return window.takaClipboardChip as {
    looksSensitive: (text: string) => boolean;
    fingerprint: (text: string) => string;
    classifyClipboardText: (raw: unknown) => {
      kind: "url" | "text";
      url: string;
      text: string;
      preview: string;
      fingerprint: string;
      taskDraft: { title: string; description: string };
      hayateDraft: string;
    } | null;
  };
}

test("classifyClipboardText は URL とテキストを分類し、短文・空白・危険 URL を適切に扱う", () => {
  const { classifyClipboardText, fingerprint } = loadClipboardChip();

  assert.equal(classifyClipboardText(""), null);
  assert.equal(classifyClipboardText("  ab  "), null);
  assert.equal(classifyClipboardText(null), null);

  const urlItem = classifyClipboardText("https://example.test/issues/42");
  assert.ok(urlItem);
  assert.equal(urlItem.kind, "url");
  assert.equal(urlItem.url, "https://example.test/issues/42");
  assert.match(urlItem.taskDraft.title, /example\.test\/issues\/42/);
  assert.equal(urlItem.taskDraft.description, "https://example.test/issues/42");
  assert.equal(urlItem.hayateDraft, "https://example.test/issues/42");
  assert.equal(urlItem.fingerprint, fingerprint("https://example.test/issues/42"));

  const textItem = classifyClipboardText("ログイン画面の余白を直す\n詳細を確認する");
  assert.ok(textItem);
  assert.equal(textItem.kind, "text");
  assert.equal(textItem.url, "");
  assert.equal(textItem.taskDraft.title, "ログイン画面の余白を直す");
  assert.equal(textItem.taskDraft.description, "ログイン画面の余白を直す\n詳細を確認する");

  // Long text preview is truncated with ellipsis.
  const longText = "あ".repeat(90);
  const longItem = classifyClipboardText(longText);
  assert.ok(longItem);
  assert.equal(longItem.preview.length, 57);
  assert.ok(longItem.preview.endsWith("…"));

  // Embedded URL in text is extracted cleanly.
  const embedded = classifyClipboardText("確認依頼 https://example.test/pr/99 を確認");
  assert.ok(embedded);
  assert.equal(embedded.kind, "text");
  assert.equal(embedded.url, "https://example.test/pr/99");

  // Dangerous scheme is not treated as url.
  const jsItem = classifyClipboardText("javascript:alert(1)");
  assert.ok(jsItem);
  assert.equal(jsItem.kind, "text");
  assert.equal(jsItem.url, "");
});

test("looksSensitive は秘密トークンや鍵形式の文字列を自動提案から除外する", () => {
  const { looksSensitive, classifyClipboardText } = loadClipboardChip();
  const synthetic = [
    ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ0ZXN0MTIzIn0", "signaturepayloadvalue"].join("."),
    ["sk", "live", "a".repeat(24)].join("_"),
    ["ghp", "b".repeat(28)].join("_"),
    ["taka", "c".repeat(20)].join("_"),
    ["Bearer", "d".repeat(28)].join(" "),
    ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" "),
  ];
  for (const sample of synthetic) {
    assert.equal(looksSensitive(sample), true, "should block sensitive text");
    assert.equal(classifyClipboardText(sample), null);
  }
  assert.equal(looksSensitive("通常のタスクメモ https://example.test/docs"), false);
});

test("classifyClipboardText は TAKA 自身の同一オリジン URL 単体を自動提案から除外し、外部 URL やメモ文は維持する", () => {
  const { classifyClipboardText } = loadClipboardChip() as ReturnType<typeof loadClipboardChip> & {
    classifyClipboardText: (raw: unknown, selfOrigin?: string) => ReturnType<ReturnType<typeof loadClipboardChip>["classifyClipboardText"]>;
  };
  assert.equal(classifyClipboardText("https://taka.kyosuke.dev/mcp", "https://taka.kyosuke.dev"), null);
  assert.equal(classifyClipboardText("http://127.0.0.1:3142/mcp", "http://127.0.0.1:3142"), null);
  assert.equal(classifyClipboardText("https://taka.kyosuke.dev/invite/abc123", "https://taka.kyosuke.dev"), null);
  // External URLs and text notes referencing URLs remain suggested.
  const external = classifyClipboardText("https://example.test/pull/108", "https://taka.kyosuke.dev");
  assert.ok(external);
  assert.equal(external.kind, "url");
  const note = classifyClipboardText("設定確認メモ https://taka.kyosuke.dev/mcp", "https://taka.kyosuke.dev");
  assert.ok(note);
  assert.equal(note.kind, "text");
});
