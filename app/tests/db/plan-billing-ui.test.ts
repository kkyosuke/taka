import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("「プラン・お支払い」画面は構造化された価格表示と左右2カラムの操作ボタン契約を満たす", () => {
  const tsx = readFileSync("src/app/account/plan-panel.tsx", "utf8");
  const settingsCss = readFileSync("public/live/settings-landing.css", "utf8");
  const appStyleCss = readFileSync("src/app/style.css", "utf8");

  assert.match(
    tsx,
    /<div className="plan-price">[\s\S]*?className="plan-discount-pill"[\s\S]*?className="plan-price-regular"[\s\S]*?<strong className="plan-price-amount">/,
    "現在プランの価格表示は割引ピル・通常価格・強調価格の構造化ブロックで描画すること",
  );

  for (const [label, css] of [
    ["settings-landing.css", settingsCss],
    ["style.css", appStyleCss],
  ] as const) {
    assert.match(
      css,
      /\.plan-actions\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/,
      `${label}: プラン変更・解約ボタンは左右2カラムグリッドで配置すること`,
    );
    assert.match(
      css,
      /\.plan-actions:not\(:has\(> button:nth-child\(2\)\)\)\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);\s*\}/,
      `${label}: ボタンが1件のみのときは全幅1カラムにすること`,
    );
    assert.doesNotMatch(
      css,
      /\.plan-actions > button\s*\{\s*flex-basis:\s*100%;/,
      `${label}: モバイルでボタンを縦積みに戻す flex-basis: 100% を残さないこと`,
    );
    assert.match(
      css,
      /\.plan-price-amount\s*\{[\s\S]*?font-size:\s*19px;[\s\S]*?font-weight:\s*800;/,
      `${label}: 割引後価格を強調サイズ・太字で表示すること`,
    );
    assert.match(
      css,
      /\.plan-discount-pill\s*\{[\s\S]*?border-radius:\s*999px;/,
      `${label}: 30% OFF バッジをピル形状で装飾すること`,
    );
  }
});

test("比較表は4プランを横並びで比較し、直前の上限・解放条件・選択列同期・横幅対応を満たす", () => {
  const panel = readFileSync("src/app/account/plan-panel.tsx", "utf8");
  const dialogCss = readFileSync("public/live/plan-dialog.css", "utf8");
  assert.match(panel, /const previous = plans\[index - 1\];/);
  assert.match(panel, /prior != null && \(value === null \|\| value > prior\)/);
  assert.match(panel, /learning && previous !== undefined && !supportsInstructionLearning\(previous.id\)/);
  assert.match(panel, /className="plan-gain-label"/);
  assert.match(panel, /<PlanComparisonTable[\s\S]*plans=\{availablePlans\}[\s\S]*selectedId=\{selectedId\}[\s\S]*onSelect=\{\(id\) =>/);
  assert.match(panel, /<table className="plan-compare-table">/);
  assert.match(panel, /className="plan-compare-col-btn"[\s\S]*aria-pressed=\{chosen\}/);
  assert.match(panel, /className="plan-dialog-actions"/);
  assert.match(dialogCss, /\.plan-chooser-dialog \.plan-option-grid[\s\S]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(dialogCss, /@media \(max-width: 719px\)[\s\S]*\.plan-chooser-dialog \.plan-option-grid[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(dialogCss, /\.plan-compare-wrap\s*\{[\s\S]*position:\s*relative;[\s\S]*overflow-x:\s*auto;/);
  assert.match(dialogCss, /\.plan-compare-table th\.plan-compare-metric[\s\S]*position:\s*sticky;\s*left:\s*0;/);
  assert.match(dialogCss, /\.plan-chooser-dialog \.plan-dialog-actions[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
});
