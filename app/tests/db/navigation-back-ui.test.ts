import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const read = (path: string) => readFileSync(path, "utf8");

function loadSettings(globals: Record<string, unknown> = {}) {
  const source = read("public/live/settings-landing.js");
  const windowObj: Record<string, unknown> = {
    addEventListener() {},
    takaCompanion: { clone: () => ({ outerHTML: "" }) },
    takaTodoFlight: { takeOver: () => null, prepareProfile: () => null, follow: () => () => [], bridge: () => () => [], resumeLoading() {} },
  };
  const stubEl = {
    hidden: false,
    querySelector: () => null,
    contains: () => false,
    classList: { contains: () => false, add() {}, remove() {} },
  };
  const mq = { matches: true, addEventListener() {} };
  runInNewContext(source, {
    window: windowObj,
    document: {
      hidden: false,
      activeElement: null,
      body: { dataset: {}, style: { setProperty() {}, removeProperty() {} } },
      documentElement: { dataset: {} },
      querySelector: () => stubEl,
      addEventListener() {},
    },
    phone: mq,
    reducedMotion: { matches: false, addEventListener() {} },
    innerWidth: 390,
    ...globals,
  });
  return windowObj;
}

function loadBackSwipe() {
  return loadSettings().takaBackSwipe as {
    BACK_SWIPE_DISTANCE: number;
    BACK_SWIPE_FLING_DISTANCE: number;
    BACK_SWIPE_FLING_VELOCITY: number;
    BACK_SWIPE_RATIO: number;
    shouldTriggerBackSwipe: (dx: number, dy: number, width: number, elapsedMs?: number) => boolean;
  };
}

test("設定・MCP・タスク詳細・定期予定・アカウントの各戻るリンクが左向きシェブロンに統一されている", () => {
  const landingJs = read("public/live/settings-landing.js");
  assert.doesNotMatch(
    landingJs,
    /M5 15l7-7 7 7/,
    "設定画面の戻るリンクに上向き矢印が残っていないこと",
  );
  assert.match(
    landingJs,
    /class="settings-up"[^>]*title="\$\{backLabel\}"[\s\S]*?icon\("M15 18l-6-6 6-6"\)/,
    "設定・MCP画面の戻るリンクは左向きシェブロンと title を持つこと",
  );

  const mockupApp = read("../docs/mockups/app.js");
  assert.match(
    mockupApp,
    /back:\s*icon\("M15 18l-6-6 6-6"\)/,
    "ボード共通 actionIcons.back は左向きシェブロンに統一されていること",
  );

  const mockupSettings = read("../docs/mockups/settings.js");
  assert.match(
    mockupSettings,
    /back:\s*"M15 18l-6-6 6-6"/,
    "settings.js の paths.back は左向きシェブロンに統一されていること",
  );

  const accountHeading = read("src/app/account/heading.tsx");
  assert.match(
    accountHeading,
    /<path d="M15 18l-6-6 6-6" \/>/,
    "独立アカウント画面の戻るリンクは左向きシェブロンに統一されていること",
  );

  const planEditor = read("public/live/plan-editor.js");
  assert.match(
    planEditor,
    /back\.title\s*=\s*"定期タスク一覧に戻る";/,
    "定期タスク詳細の戻るリンクにも title が設定されていること",
  );
});

test("各画面の戻るUIは枠や影のないコンパクトなリンク調スタイルでライト・ダーク両配色に対応する", () => {
  const landingCss = read("public/live/settings-landing.css");
  const upBlock = landingCss.match(/\.settings-up\s*\{[^}]+\}/)?.[0] ?? "";
  assert.match(upBlock, /min-height:\s*44px/);
  assert.match(upBlock, /border:\s*0/);
  assert.match(upBlock, /background:\s*transparent/);
  assert.match(upBlock, /box-shadow:\s*none/);

  const nightUpBlock =
    landingCss.match(
      /#mobile-sky\[data-light=night\]\s*~\s*main\s*\{[\s\S]*?&\s*\.settings-up\s*\{[^}]+\}/,
    )?.[0] ?? "";
  assert.match(
    nightUpBlock,
    /color:\s*#dbeaff/,
    "夜空ダークモードの戻るリンク文字色が高コントラストであること",
  );
  assert.match(
    nightUpBlock,
    /background:\s*transparent/,
    "夜空ダークモードの戻るリンクが背景透過のコンパクトリンクであること",
  );

  const boardCss = read("public/live/board.css");
  assert.match(
    boardCss,
    /#w02 \.w-context \.w-return\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/s,
  );
  assert.match(
    boardCss,
    /#page-schedules \.plan-back,\s*#settings-content \.s-back\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/s,
  );

  const instructionsCss = read("public/live/instructions.css");
  assert.match(
    instructionsCss,
    /#board-instructions \.rules-back\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/s,
  );

  const hayateCss = read("public/live/hayate.css");
  assert.match(
    hayateCss,
    /\.hayate-ask \.hayate-ctx-modal-back\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/s,
  );

  const appStyle = read("src/app/style.css");
  assert.match(
    appStyle,
    /\.account-heading a\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/s,
  );

  const ambienceCss = read("public/live/ambience.css");
  assert.match(
    ambienceCss,
    /& #w02 \.w-context \.w-return,\s*& #page-schedules \.plan-back,\s*& #settings-content \.s-back,\s*& #board-instructions \.rules-back\s*\{[^}]*background:\s*transparent;[^}]*color:\s*#dbeaff;/s,
  );
});

test("右スワイプで戻る判定は距離・速度・縦スクロール除外の境界値を正しく処理する", () => {
  const { shouldTriggerBackSwipe } = loadBackSwipe();
  // Normal right swipe across threshold -> triggers back
  assert.equal(shouldTriggerBackSwipe(80, 10, 390, 260), true);
  assert.equal(shouldTriggerBackSwipe(72, 0, 320, 250), true);
  // Quick short flick -> triggers back
  assert.equal(shouldTriggerBackSwipe(50, 8, 390, 100), true);
  // Slow short drag -> does NOT trigger back
  assert.equal(shouldTriggerBackSwipe(50, 8, 390, 300), false);
  // Left swipe or zero -> does NOT trigger back
  assert.equal(shouldTriggerBackSwipe(-90, 0, 390, 150), false);
  assert.equal(shouldTriggerBackSwipe(0, 0, 390, 150), false);
  // Vertical scroll or diagonal scroll -> does NOT trigger back
  assert.equal(shouldTriggerBackSwipe(80, 70, 390, 180), false);
  assert.equal(shouldTriggerBackSwipe(20, 140, 390, 180), false);
  // Invalid values -> safe false
  assert.equal(shouldTriggerBackSwipe(NaN, 0, 390, 100), false);

  const tabSwipeJs = read("public/live/board-tab-swipe.js");
  assert.match(
    tabSwipeJs,
    /#page-schedules\[data-plan-detail\]:not\(\[hidden\]\)/,
    "定期予定詳細ではメインタブスワイプを抑止して戻るスワイプに譲ること",
  );
});

test("詳細・次画面への遷移リンクは右側に右向きシェブロンを表示する", () => {
  const planPanel = read("src/app/account/plan-panel.tsx");
  assert.match(
    planPanel,
    /className="plan-usage-shortcut-chevron"[\s\S]*?<path d="M9 5l7 7-7 7" \/>/,
    "プラン画面の使用量ショートカットに右向きシェブロンがあること",
  );

  const planDialogCss = read("public/live/plan-dialog.css");
  assert.match(
    planDialogCss,
    /\.board-plan \.plan-usage-shortcut-chevron\s*\{/,
  );

  const accountContent = read("src/app/account/content.tsx");
  assert.doesNotMatch(accountContent, /サポートに問い合わせ →/);
  assert.match(
    accountContent,
    /className="account-forward-link" href="\/account\/support"[\s\S]*?<SymbolIcon icon="arrow" \/>/,
    "独立アカウント画面のサポートリンクが右向きシェブロン SVG を使うこと",
  );
});

test("AIへの指示詳細は読込中でも戻るボタンと右スワイプが無効化されず、進行中読取を中断して一覧へ戻れる", () => {
  const instructionsJs = read("public/live/instructions.js");
  assert.match(
    instructionsJs,
    /backButton\.disabled = false;/,
    "読込中に backButton が disabled になって右スワイプやタップ戻りが黙殺されないこと",
  );
  assert.doesNotMatch(
    instructionsJs,
    /backButton\.disabled = busy;/,
    "読取専用の loadDetail 中に backButton を無効化しないこと",
  );
  assert.match(
    instructionsJs,
    /function returnToList\(\)\s*\{\s*closeHistory\(\);\s*readSeq\+\+;\s*busy = false;\s*detailProgress\.textContent = "";/,
    "returnToList が busy で早期 return せず、readSeq++ で進行中読取を無効化して一覧へ戻すこと",
  );
});

test("設定内の全詳細画面が右スライド遷移・インタラクティブスワイプバック・コンパクト戻るUIに統一されている", () => {
  const landingJs = read("public/live/settings-landing.js");
  const landingCss = read("public/live/settings-landing.css");
  const instructionsJs = read("public/live/instructions.js");
  const integrationsJs = read("public/live/integrations.js");
  const integrationsCss = read("public/live/integrations.css");
  const ambienceCss = read("public/live/ambience.css");

  assert.match(
    landingJs,
    /const detailSections = new Set\(\["project", "mcp", "support"\]\);/,
    "プロジェクト詳細・MCP接続設定・サポート問い合わせが設定内詳細画面として統一管理されること",
  );
  assert.match(
    landingJs,
    /const isPush = Boolean\(previous === "settings" && sections\.has\(prevTarget\) && detailSections\.has\(target\)\);/,
    "一覧から詳細への遷移を push として検出すること",
  );
  assert.match(
    landingJs,
    /const isPop = Boolean\(previous === "settings" && detailSections\.has\(prevTarget\) && sections\.has\(target\)\);/,
    "詳細から一覧への戻りを pop として検出すること",
  );
  assert.match(
    landingJs,
    /function stripSnapshotAttrs\(root\)/,
    "トランジション用スナップショットの重複 id / role / data-* を除去すること",
  );
  assert.match(
    landingJs,
    /const integrationBack = content\.querySelector\?\.\("#integrations \.integration-back"\);/,
    "外部連携詳細でも右スワイプバックが動作すること",
  );
  assert.match(
    landingJs,
    /return \{ before, navigate, heading, back, slideSubview, beforeMenu, returnFromMenu \};/,
    "サブビュー用の共通 slideSubview ヘルパーとメニューからの returnFromMenu を公開すること",
  );

  assert.match(
    landingCss,
    /\.settings-detail-head\s*\{/,
    "詳細画面用のコンパクトヘッダーが定義されていること",
  );
  assert.match(
    landingCss,
    /#page-settings\[data-settings-slide\] #settings-content\s*\{\s*overflow-x:clip;\s*\}/,
    "スライド中のみ横方向オーバーフローをクリップして PC サイドバーや横スクロールを壊さないこと",
  );
  assert.match(
    landingCss,
    /\.settings-slide-foreground\s*\{[^}]*position:relative;[^}]*top:0;/s,
    "スライド中の前面要素でモバイル固定ヘッダーの top オフセットを 0 にリセットすること",
  );

  assert.match(
    instructionsJs,
    /window\.takaSettings\.slideSubview\(\{[\s\S]*?direction:\s*"push"/,
    "AIへの指示のタイミング詳細表示で共通右スライドを使うこと",
  );
  assert.match(
    instructionsJs,
    /direction:\s*"pop"/,
    "AIへの指示の一覧復帰で共通右スライドを使うこと",
  );

  assert.match(
    integrationsJs,
    /const backIcon = icon\("M15 18l-6-6 6-6"\);/,
    "外部連携詳細の戻るボタンも左向きシェブロンを使うこと",
  );
  assert.match(
    integrationsJs,
    /window\.takaSettings\.slideSubview\(\{[\s\S]*?direction:\s*"push"/,
    "外部連携のサービス詳細表示で共通右スライドを使うこと",
  );
  assert.match(
    integrationsJs,
    /window\.takaSettings\.slideSubview\(\{[\s\S]*?direction:\s*"pop"/,
    "外部連携の一覧復帰で共通右スライドを使うこと",
  );
  assert.match(
    integrationsCss,
    /#integrations \.integration-back\s*\{[^}]*min-height:44px;[^}]*border:0;[^}]*background:transparent;[^}]*box-shadow:none;/s,
    "外部連携詳細の戻るボタンが枠や影のないコンパクトな44px以上リンクであること",
  );
  assert.match(
    ambienceCss,
    /& #integrations \.integration-back\s*\{[^}]*background:transparent;[^}]*color:#dbeaff;/s,
    "夜空ダークモードでも外部連携詳細の戻るボタンが高コントラストであること",
  );
});

test("設定詳細から右上メニューで開いたプランは戻り先を残し、サイドバーの切替は履歴を増やさない", () => {
  const steps: string[] = [];
  const location = { hash: "#mcp/codex" };
  const history = {
    state: { from: "settings" },
    pushState(state: { settingsEntry?: boolean }, _title: string, url: string) {
      steps.push("push " + url + " " + state.settingsEntry);
    },
    replaceState(_state: unknown, _title: string, url: string) { steps.push("replace " + url); },
  };
  const settings = loadSettings({ history, location, scrollY: 0 }).takaSettings as {
    navigate: (link: unknown, route: () => void) => boolean;
  };
  function open(menu: boolean) {
    const link = {
      hash: "#plan", matches: () => false,
      closest: (selector: string) => selector === "#settings-menu" ? menu : selector.includes(".preferences-list"),
    };
    assert.equal(settings.navigate(link, () => steps.push("route")), true);
  }
  open(true);
  open(false);
  location.hash = "#project/one";
  open(true);
  location.hash = "#account";
  open(true);
  assert.deepEqual(steps, [
    "push #plan true", "route", "replace #plan", "route",
    "push #plan true", "route", "replace #plan", "route",
  ]);
});
