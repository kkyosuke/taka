import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("プロジェクト編集モーダルのアイコン削除は「アイコンを選ぶ」枠右端の×ボタンで操作でき、謎ボックスが出ない", () => {
  const settingsJs = readFileSync("../docs/mockups/settings.js", "utf8");
  const settingsCss = readFileSync("../docs/mockups/settings.css", "utf8");
  const appCss = readFileSync("../docs/mockups/app.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");

  assert.match(
    settingsJs,
    /<div class="project-upload">[\s\S]*?<label class="project-upload-pick">[\s\S]*?<input type="hidden" name="removeIcon" value="">[\s\S]*?<button type="button" class="project-icon-clear" aria-label="アイコンを削除" title="アイコンを削除"/,
    "アイコン削除は .project-upload 内の右端×ボタンと hidden removeIcon で構成すること",
  );
  assert.doesNotMatch(
    settingsJs,
    /type="checkbox" name="removeIcon"/,
    "別行の removeIcon チェックボックスを使わないこと",
  );
  assert.match(
    settingsJs,
    /let icon = data\.get\("removeIcon"\) === "1" \? null : defaults\?\.icon \?\? null;/,
    "removeIcon=1 送信時にアイコンを null で削除すること",
  );

  assert.match(
    settingsCss,
    /\.project-picker input,\s*\.project-upload-pick input \{/,
    "ファイル入力オーバーレイは .project-upload-pick 内に限定し、×ボタンへ被せないこと",
  );
  assert.match(
    settingsCss,
    /\.project-upload \.project-icon-clear \{[\s\S]*?width:\s*44px;[\s\S]*?height:\s*44px;/,
    "×削除ボタンは 44x44px のタップ領域を確保すること",
  );
  assert.match(
    settingsCss,
    /\.project-upload \.project-icon-clear\[hidden\] \{ display:none; \}/,
    "未設定時は×削除ボタンを確実に非表示にすること",
  );

  assert.doesNotMatch(
    appCss,
    /^\s*input\s*\{/m,
    "docs/mockups/app.css の汎用 input ルールが checkbox/radio に直接当たらないこと",
  );
  const excludedMatches = appCss.match(/input:not\(\[type="checkbox"\],\s*\[type="radio"\]\)\s*\{/g) ?? [];
  assert.equal(
    excludedMatches.length,
    2,
    "PC・モバイル双方の汎用 input ルールが checkbox/radio を除外していること",
  );

  assert.match(
    ambienceCss,
    /& \.project-upload \.project-icon-clear \{ color:var\(--soft\); background:transparent; \}/,
    "ダークモードでも×削除ボタンの配色・背景が定義されていること",
  );
});
