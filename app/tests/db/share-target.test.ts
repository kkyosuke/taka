import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadShareTarget() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/share-target.js", "utf8"), {
    window,
    URL,
    URLSearchParams,
  });
  return window.takaQuickIntake as {
    sanitizeSharedUrl: (raw: unknown) => string;
    parseShareParams: (search: string | URLSearchParams) => {
      title: string;
      text: string;
      url: string;
    } | null;
    buildShareTaskDraft: (shared: { title: string; text: string; url: string }) => {
      title: string;
      description: string;
    };
    buildShareHayateDraft: (shared: { title: string; text: string; url: string }) => string;
  };
}

test("taka.webmanifest に安全な GET Web Share Target が定義されている", () => {
  const manifest = JSON.parse(readFileSync("public/taka.webmanifest", "utf8"));
  assert.deepEqual(manifest.share_target, {
    action: "/app",
    method: "GET",
    params: {
      title: "share_title",
      text: "share_text",
      url: "share_url",
    },
  });
});

test("sanitizeSharedUrl は http/https のみ許可し、危険スキームや認証情報入り URL を拒否する", () => {
  const { sanitizeSharedUrl } = loadShareTarget();
  assert.equal(
    sanitizeSharedUrl("https://example.com/pull/42?tab=files"),
    "https://example.com/pull/42?tab=files",
  );
  assert.equal(sanitizeSharedUrl("http://example.com/path"), "http://example.com/path");
  assert.equal(sanitizeSharedUrl("javascript:alert(1)"), "");
  assert.equal(sanitizeSharedUrl("data:text/html,<script>alert(1)</script>"), "");
  assert.equal(sanitizeSharedUrl("https://user:pass@example.com/secret"), "");
  assert.equal(sanitizeSharedUrl("https://user@example.com/secret"), "");
  assert.equal(sanitizeSharedUrl("not a url"), "");
  assert.equal(sanitizeSharedUrl(""), "");
});

test("parseShareParams は通常共有・Android text URL 共有・制御文字除去・上限・空入力を正しく処理する", () => {
  const { parseShareParams, buildShareTaskDraft, buildShareHayateDraft } = loadShareTarget();

  assert.equal(parseShareParams(""), null);
  assert.equal(parseShareParams("?share_url=javascript:alert(1)"), null);

  const normal = parseShareParams(
    "?share_title=%E8%A8%AD%E8%A8%88%E3%83%A1%E3%83%A2&share_text=%E7%A2%BA%E8%AA%8D%E3%81%97%E3%81%A6%E3%81%8F%E3%81%A0%E3%81%95%E3%81%84&share_url=https%3A%2F%2Fexample.com%2Fdoc",
  );
  assert.deepEqual({ ...normal }, {
    title: "設計メモ",
    text: "確認してください",
    url: "https://example.com/doc",
  });

  // Android Chrome puts URL inside share_text when share_url is omitted.
  const androidOnlyUrl = parseShareParams("?share_text=https%3A%2F%2Fexample.com%2Fissue%2F7");
  assert.deepEqual({ ...androidOnlyUrl }, {
    title: "",
    text: "",
    url: "https://example.com/issue/7",
  });
  const urlDraft = buildShareTaskDraft(androidOnlyUrl!);
  assert.match(urlDraft.title, /example\.com\/issue\/7/);
  assert.equal(urlDraft.description, "https://example.com/issue/7");

  // Duplicate URL already inside text is not appended twice.
  const embedded = parseShareParams(
    "?share_title=PR&share_text=Review%20https%3A%2F%2Fexample.com%2Fpr%2F1",
  );
  assert.deepEqual({ ...embedded }, {
    title: "PR",
    text: "Review https://example.com/pr/1",
    url: "https://example.com/pr/1",
  });
  const taskDraft = buildShareTaskDraft(embedded!);
  assert.equal(taskDraft.title, "PR");
  assert.equal(taskDraft.description, "Review https://example.com/pr/1");

  const hayateDraft = buildShareHayateDraft(normal!);
  assert.equal(hayateDraft, "設計メモ\n確認してください\nhttps://example.com/doc");
  assert.equal(buildShareHayateDraft(embedded!), "PR\nReview https://example.com/pr/1");

  // Length limits and control characters.
  const longTitle = "a".repeat(250);
  const clipped = parseShareParams(`?share_title=${longTitle}\u0007`);
  assert.equal(clipped?.title.length, 160);
});
