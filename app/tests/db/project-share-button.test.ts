import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("プロジェクト管理画面の共有ボタンは行全体へ引き伸ばさず縦中央に収まるピル型デザイン（ライト／ダーク対応）にする", () => {
  const boardCss = readFileSync("public/live/board.css", "utf8");

  // .s-project-row は stretch ではなく center で縦中央揃えにし、行全体の区切り線を持つ
  const rowMatch = boardCss.match(/\.s-project-row\s*\{([^}]*)\}/);
  assert.ok(rowMatch, ".s-project-row の定義が存在する");
  assert.match(rowMatch[1], /align-items:\s*center;/);
  assert.doesNotMatch(rowMatch[1], /align-items:\s*stretch;/);
  assert.match(rowMatch[1], /border-bottom:\s*1px solid var\(--line\);/);

  // .s-share-btn は固定コンパクト高さのピル型＋ ::after で 44px タップ領域を確保する
  const btnMatch = boardCss.match(/\.s-share-btn\s*\{([^}]*)\}/);
  assert.ok(btnMatch, ".s-share-btn の定義が存在する");
  assert.match(btnMatch[1], /height:\s*36px;/);
  assert.match(btnMatch[1], /border-radius:\s*999px;/);
  assert.match(btnMatch[1], /background:\s*#eef4ff;/);
  assert.match(btnMatch[1], /color:\s*#1d4ed8;/);
  assert.match(boardCss, /\.s-share-btn::after\s*\{[^}]*inset:\s*-4px 0;/);

  // ダークモードでもピル型の調和した配色と行区切り線を持つ
  assert.match(
    boardCss,
    /body:has\(#mobile-sky\[data-light=night\]\)\s+\.s-project-row\s*\{[^}]*border-bottom-color:\s*var\(--edge\);/,
  );
  assert.match(
    boardCss,
    /body:has\(#mobile-sky\[data-light=night\]\)\s+\.s-share-btn\s*\{[^}]*background:\s*#1b3155;[^}]*color:\s*#b9d7ff;/,
  );
});
