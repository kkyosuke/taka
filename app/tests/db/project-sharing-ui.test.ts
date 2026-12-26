import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("共有モーダルは固定サイズ・コンパクト上部余白・メール/リンクのタブ切替契約を満たす", () => {
  const settingsJs = readFileSync("../docs/mockups/settings.js", "utf8");
  const boardCss = readFileSync("public/live/board.css", "utf8");

  assert.match(
    boardCss,
    /#edit-setting:has\(\.s-share-dialog\)\s*\{[\s\S]*?width:\s*min\(460px, calc\(100vw - 24px\)\);[\s\S]*?height:\s*min\(620px, 86dvh\);/,
    "共有モーダルはローディング前後でサイズが変わらない固定寸法を持つこと",
  );
  assert.match(
    boardCss,
    /#edit-setting\[open\]:has\(\.s-share-dialog\)\s*\{[\s\S]*?display:\s*flex;/,
    "open 状態の共有モーダルのみ flex レイアウトを使うこと",
  );
  assert.match(
    boardCss,
    /\.s-share-dialog \.s-top\s*\{\s*margin-bottom:\s*0;\s*\}/,
    "共有モーダル上部 .s-top の余分な下マージンを打ち消すこと",
  );
  assert.match(
    boardCss,
    /\.s-share-dialog :is\(#share-issued-url, #share-status, #share-error\):empty\s*\{\s*display:\s*none;\s*\}/,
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
