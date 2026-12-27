import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("プロジェクト詳細の4タブ構成とインライン共有パネル・招待タブ契約を満たす", () => {
  const settingsJs = readFileSync("../docs/mockups/settings.js", "utf8");
  const boardCss = readFileSync("public/live/board.css", "utf8");

  assert.doesNotMatch(
    settingsJs,
    /class="s-share-dialog"/,
    "共有UIはモーダルではなくプロジェクト詳細のインラインタブで表示すること",
  );
  assert.match(
    settingsJs,
    /role="tablist" aria-label="プロジェクト詳細の切替"/,
    "プロジェクト詳細に編集・共有・通知設定・タグのタブリストが存在すること",
  );
  assert.match(
    settingsJs,
    /id="project-panel-edit"[\s\S]*?role="tabpanel"[\s\S]*?id="project-panel-share"[\s\S]*?role="tabpanel"[\s\S]*?id="project-panel-notify"[\s\S]*?role="tabpanel"[\s\S]*?id="project-panel-tags"[\s\S]*?role="tabpanel"/,
    "編集・共有・通知設定・タグの4つの tabpanel が揃っていること",
  );
  assert.match(
    settingsJs,
    /class="taka-sk s-share-skeleton-block"/,
    "共有パネルの読み込み中は共通 .taka-sk スケルトンを使うこと",
  );
  assert.match(
    boardCss,
    /\.s-share-panel\s*\{[\s\S]*?min-height:\s*240px;/,
    "共有パネルはローディング中のレイアウトずれを抑える最小高さを確保すること",
  );
  assert.match(
    boardCss,
    /\.s-share-panel :is\(#share-issued-url, #share-status, #share-error\):empty\s*\{\s*display:\s*none;\s*\}/,
    "空のステータス要素で余白が広がらないこと",
  );
  assert.match(
    settingsJs,
    /role="tablist" aria-label="招待方法"/,
    "招待方法のタブリストが存在すること",
  );
  assert.match(
    settingsJs,
    /id="share-panel-email"[\s\S]*?role="tabpanel"[\s\S]*?id="share-panel-link"[\s\S]*?role="tabpanel"/,
    "メール招待と招待リンク発行が独立した tabpanel で切り替えられること",
  );
  assert.match(
    settingsJs,
    /showIssued\(res\.url, "招待リンクを発行しました。URL は一度だけ表示されます。"\),\s*"link"/,
    "招待リンク発行後にリンクタブを維持して再描画すること",
  );
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");
  assert.match(
    ambienceCss,
    /& #project-detail\s*\{\s*--tint:var\(--header-shortcut-tint\);\s*color-scheme:dark;\s*\}/,
    "夜空ダークモードで #project-detail の --tint と color-scheme が暗色トークンへ切り替わること",
  );
  assert.match(
    settingsJs,
    /data-share-quota/,
    "共有パネルに共有メンバー数・共有プロジェクト数の利用枠表示があること",
  );
  assert.match(
    settingsJs,
    /s-share-limit-banner/,
    "共有上限到達時の案内バナーとプラン画面導線があること",
  );
  assert.match(
    boardCss,
    /^\.s-share-quota \{[\s\S]*?^\.s-share-limit-banner \{/m,
    "共有利用枠と上限バナーのスタイル定義が board.css にあること",
  );
});

test("招待承諾フォームはクライアントハイドレーション完了まで参加ボタンを無効化し早期クリック取りこぼしを防ぐ", () => {
  const acceptForm = readFileSync("src/app/invite/[token]/accept-form.tsx", "utf8");
  assert.match(
    acceptForm,
    /const \[ready, setReady\] = useState\(false\);[\s\S]*?useEffect\(\(\) => setReady\(true\), \[\]\);/,
    "ConsentForm と同じく useEffect でハイドレーション完了を検知すること",
  );
  assert.match(
    acceptForm,
    /disabled=\{!ready\}/,
    "ハイドレーション前のクリックが失われないよう BusyButton に disabled={!ready} を渡すこと",
  );
});
