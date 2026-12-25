import assert from "node:assert/strict";
import { test } from "node:test";
import { briefSchema, briefText, inheritReportLinks, reportSchema, reportText } from "../src/authoring.ts";
import { isReviewQuestion } from "../src/reply-options.ts";

test("新しい構造化入力だけに表示文字数・行数・件数・HTTPSリンクを適用する", () => {
  const emoji = "👨‍👩‍👧‍👦";
  const url = "https://example.org/work?q=%2F%2f#review";
  const raw = { summary: emoji.repeat(120), links: [{ label: "差分", url }] };
  const report = reportSchema.parse(raw);
  assert.equal(report.links?.[0].url, url);
  assert.ok(reportText(report).includes(url));
  for (const invalid of [
    { summary: emoji.repeat(121) }, { summary: "a\nb" },
    { summary: "有効", checks: ["1", "2", "3", "4"] },
    { summary: "有効", links: Array(4).fill(raw.links[0]) },
    { summary: "有効", links: [{ label: "差分", url: "https://username@example.org/work" }] },
    { summary: "有効", links: [{ label: "差分", url: "https://example.org/work\n" }] },
    { summary: "有効", links: [{ label: "差分", url: "http://example.org/work" }] },
  ]) assert.ok(!reportSchema.safeParse(invalid).success, JSON.stringify(invalid));
  const brief = briefSchema.parse({ goal: "目的 A", work: "作業 B", done: "条件 C" });
  assert.equal(briefText(brief), "目的：目的 A\n作業：作業 B\n完了条件：条件 C");
  assert.ok(!briefSchema.safeParse({ ...brief, work: "1".repeat(161) }).success);
});

test("成果確認のリンク引き継ぎは未指定時だけ行い、明示指定・空配列・不正リンクを区別する", () => {
  const pr407 = [{ label: "PR #407", url: "https://github.com/example/taka/pull/407" }];
  const pr408 = [{ label: "PR #408", url: "https://github.com/example/taka/pull/408" }];
  const previous = reportSchema.parse({ summary: "初版", links: pr407 });

  const omitted = reportSchema.parse({ summary: "コンフリクト解消", checks: ["マージ可能"] });
  assert.deepEqual(inheritReportLinks(omitted, previous), { ...omitted, links: pr407 });

  const replaced = reportSchema.parse({ summary: "差し替え", links: pr408 });
  assert.deepEqual(inheritReportLinks(replaced, previous), replaced);

  const cleared = reportSchema.parse({ summary: "リンクなし", links: [] });
  assert.deepEqual(inheritReportLinks(cleared, previous), cleared);
  assert.deepEqual(inheritReportLinks(omitted, cleared), omitted);

  assert.deepEqual(inheritReportLinks(omitted, null), omitted);
  assert.deepEqual(inheritReportLinks(omitted, undefined), omitted);
  assert.deepEqual(inheritReportLinks(omitted, { summary: "リンクなし" }), omitted);
  assert.deepEqual(
    inheritReportLinks(omitted, {
      summary: "不正リンク",
      links: [{ label: "危険", url: "http://example.org/insecure" }],
    }),
    omitted,
  );
  assert.deepEqual(
    inheritReportLinks(omitted, {
      summary: "件数超過",
      links: Array(4).fill(pr407[0]),
    }),
    omitted,
  );

  assert.equal(isReviewQuestion("review", true), true);
  assert.equal(isReviewQuestion("review", false), true);
  assert.equal(isReviewQuestion(undefined, true), true);
  assert.equal(isReviewQuestion(null, true), true);
  assert.equal(isReviewQuestion(undefined, false), false);
  assert.equal(isReviewQuestion("text", false), false);
  assert.equal(isReviewQuestion("choice", false), false);
  assert.equal(isReviewQuestion("permission", false), false);
});
