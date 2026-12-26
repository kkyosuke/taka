import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("お知らせ画面は5種別すべてのバッジ（朝の報告・AIへの指示の改善・自動更新・作業の停滞・先行タスク完了）をライト／ダーク両配色で表示する", () => {
  const morningJs = readFileSync("public/live/morning.js", "utf8");
  const modelJs = readFileSync("public/live/model.js", "utf8");
  const boardCss = readFileSync("public/live/board.css", "utf8");
  const workflowCss = readFileSync("public/live/workflow.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");

  // 1) 朝の報告バッジ
  assert.match(morningJs, /class="notice-kind morning" data-notice-type="morning"/);
  assert.match(morningJs, /<span>朝の報告<\/span>/);
  assert.match(morningJs, /panel\.dataset\.noticeKind = "morning"/);
  assert.match(workflowCss, /#morning-report \.morning-head/);

  // 2) タスク系4種別のメタデータと描画
  assert.match(modelJs, /label:\s*"AIへの指示の改善"/);
  assert.match(modelJs, /label:\s*"AIへの指示を自動更新"/);
  assert.match(modelJs, /label:\s*"作業の停滞"/);
  assert.match(modelJs, /label:\s*"先行タスク完了"/);
  assert.match(modelJs, /data-notice-kind="\$\{meta\.kind\}"/);
  assert.match(modelJs, /class="notice-kind \$\{meta\.tone\}" data-notice-type="\$\{meta\.kind\}"/);
  assert.doesNotMatch(
    modelJs,
    /<span aria-hidden="true" class="notice-kind/,
    "種別ラベルバッジ全体を aria-hidden にしない",
  );

  // 3) デスクトップでも .notice-kind を隠さず、全5種別の配色と左アクセントバーを持つ
  assert.doesNotMatch(
    boardCss,
    /#todo-notices\s+\.notice-kind\s*\{\s*display:\s*none/,
    "PC 表示で種別バッジを非表示にしない",
  );
  for (const tone of ["morning", "ready", "stalled", "learning", "learning-applied"]) {
    assert.match(boardCss, new RegExp(`\\.notice-kind\\.${tone}(?![\\w-])`));
    assert.match(ambienceCss, new RegExp(`& \\.notice-kind\\.${tone}(?![\\w-])`));
  }
  for (const kind of ["dependency", "stalled", "instruction_proposal", "instruction_auto_applied"]) {
    assert.match(boardCss, new RegExp(`#todo-notices li\\[data-notice-kind="${kind}"\\]`));
    assert.match(ambienceCss, new RegExp(`#page-notices #todo-notices li\\[data-notice-kind="${kind}"\\]`));
  }
  assert.match(ambienceCss, /& #morning-report\s*\{/);
});
