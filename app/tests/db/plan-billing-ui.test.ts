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

test("比較は契約価格の種類を問わず選択肢の直前の上限と解放条件を見る", () => {
  const panel = readFileSync("src/app/account/plan-panel.tsx", "utf8");
  assert.match(panel, /previous=\{availablePlans\[index - 1\]\}/);
  assert.match(panel, /prior != null && \(value === null \|\| value > prior\)/);
  assert.match(panel, /learning && previous !== undefined && !supportsInstructionLearning\(previous.id\)/);
  assert.match(panel, /className="plan-gain-label"/);
});
