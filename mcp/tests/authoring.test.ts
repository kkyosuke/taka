import assert from "node:assert/strict";
import { test } from "node:test";
import { briefSchema, briefText, reportSchema, reportText } from "../src/authoring.ts";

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
