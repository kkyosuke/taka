import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync("public/live/detail.js", "utf8");
const render = runInNewContext(
  source.slice(source.indexOf("function detailTagRow("), source.indexOf("function editTaskTags(")) + "\ndetailTagRow",
  { actionIcons: { edit: "<svg></svg>" }, taskTagBadge: (name:string) => "[" + name + "]" },
);

test("編集権限がないときはタグだけを表示し、未設定なら行を省く", () => {
  assert.equal(render(undefined, false), "");
  assert.equal(render([], false), "");
  const row = render(["印刷", "校正"], false);
  assert.ok(row.includes("[印刷][校正]"));
  assert.doesNotMatch(row, /<button/);
});

test("未設定時も設定後も同じ名前の鉛筆だけでタグ編集を開く", () => {
  for (const tags of [undefined, [], ["印刷"], ["印刷", "校正"]]) {
    const row = render(tags, true);
    assert.match(row, /<button type="button" class="icon-button" id="edit-task-tags" aria-label="タグを編集"[^>]*aria-haspopup="dialog"><svg><\/svg><\/button>/);
    assert.equal(row.includes('class="detail-tag-list"'), Boolean(tags?.length));
  }
});
