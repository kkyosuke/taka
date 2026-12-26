import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("アカウント設定のプロフィール編集は×ボタンに横幅を奪われず、アイコン行と全幅の名前欄に整理されている", () => {
  const iconTsx = read("src/app/account/profile-icon.tsx");
  assert.match(
    iconTsx,
    /className="profile-icon-row"/,
    "アイコン・説明・×ボタンが専用の横並び行で構成されていること",
  );
  assert.match(
    iconTsx,
    /className="profile-icon-frame"[\s\S]*?className="profile-icon-badge"/,
    "アバターに丸型フレームと編集用カメラバッジが配置されていること",
  );
  assert.match(
    iconTsx,
    /className="profile-icon-meta"[\s\S]*?<strong>個人のアイコン<\/strong>/,
    "アイコン説明メタ領域にタイトルと補助文言があること",
  );
  assert.match(
    iconTsx,
    /className="profile-icon-clear"[\s\S]*?aria-label=\{preview \? "選択を取り消す" : "個人のアイコンを削除"\}/,
    "×ボタンのアクセシブル名が維持されていること",
  );

  const landingCss = read("public/live/settings-landing.css");
  assert.doesNotMatch(
    landingCss,
    /grid-template-columns:\s*44px minmax\(44px,\s*auto\) minmax\(0,\s*1fr\)/,
    "×ボタン専用の固定列で名前入力欄の横幅を削る旧3列グリッドが残っていないこと",
  );
  const editorBlock =
    landingCss.match(
      /#account-controls \.profile-editor\s*\{[\s\S]*?^\}/m,
    )?.[0] ?? "";
  assert.match(
    editorBlock,
    /grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    "プロフィール編集カードは 1 列全幅レイアウトであること",
  );
  assert.match(
    editorBlock,
    /border-radius:\s*16px/,
    "プロフィール編集エリアが丸角カードで整えられていること",
  );
  assert.match(
    editorBlock,
    /border-top:\s*1px solid var\(--edge/,
    "アイコン行と名前フォームの間に仕切り線があること",
  );

  const appStyle = read("src/app/style.css");
  assert.match(appStyle, /\.profile-icon-row\s*\{/);
  assert.match(appStyle, /\.profile-icon-frame\s*\{/);
  assert.match(appStyle, /\.profile-icon-badge\s*\{/);
});
