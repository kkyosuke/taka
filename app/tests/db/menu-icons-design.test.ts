import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("各種メニューに共通アイコンタイル（.menu-icon-tile）とインラインSVGアイコンが適用され、ライト／ダーク両配色に対応する", () => {
  const settingsJs = readFileSync("../docs/mockups/settings.js", "utf8");
  const settingsCss = readFileSync("../docs/mockups/settings.css", "utf8");
  const settingsLandingCss = readFileSync("public/live/settings-landing.css", "utf8");
  const boardCss = readFileSync("public/live/board.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");
  const laterJs = readFileSync("public/live/later.js", "utf8");
  const indexHtml = readFileSync("../docs/mockups/index.html", "utf8");
  const hayateContextsJs = readFileSync("public/live/hayate-contexts.js", "utf8");
  const instructionsJs = readFileSync("public/live/instructions.js", "utf8");
  const accountContent = readFileSync("src/app/account/content.tsx", "utf8");

  // 1) Shared menu icon tile helper & CSS definition + sidebar tones
  assert.match(settingsJs, /const menuTile = \(name, tone = name\) =>/);
  assert.match(settingsCss, /\.menu-icon-tile\s*\{[^}]*?display:\s*inline-grid;[^}]*?width:\s*32px;[^}]*?height:\s*32px;[^}]*?border-radius:\s*10px;/);
  assert.match(settingsCss, /\.preferences-list \[href="#instructions"\]\s*\{\s*--menu-icon:\s*#4f46e5;\s*\}/);
  assert.match(settingsCss, /\.preferences-list \[data-ask-companion\]\s*\{\s*--menu-icon:\s*#0284c7;\s*\}/);

  // 2) Settings sub-menus: guide links, project notification toggles, notification table, MCP permissions, invite tabs
  assert.match(settingsJs, /class="s-line s-guide-link" href="\/#plugins">\$\{menuTile\("integrations"\)\}/);
  assert.match(settingsJs, /class="s-line s-guide-link project-global-notices-link" href="#notifications">\$\{menuTile\("notifications"\)\}/);
  assert.match(settingsJs, /\$\{menuTile\("todo"\)\}[\s\S]*?Todo に表示/);
  assert.match(settingsJs, /\$\{menuTile\("mail"\)\}[\s\S]*?メール通知/);
  assert.match(settingsJs, /\$\{menuTile\("notifications"\)\}[\s\S]*?プッシュ通知/);
  assert.match(settingsJs, /class="channel-th-label">\$\{glyph\(key === "push" \? "notifications" : "mail"\)\}/);
  assert.match(settingsJs, /class="notice-topic-head">\$\{menuTile\(iconName, tone\)\}/);
  assert.match(settingsJs, /class="topic-choice-label">\$\{menuTile\(iconName, tone\)\}/);
  assert.match(settingsJs, /class="s-line">\$\{menuTile\("projects"\)\}<div><strong>プロジェクトの作成・編集を許可/);
  assert.match(settingsJs, /class="s-line">\$\{menuTile\("instructions"\)\}<div><strong>指示の更新を許可/);
  assert.match(settingsJs, /class="s-line">\$\{menuTile\("routing"\)\}<div><strong>受付依頼の振り分けを許可/);
  assert.match(settingsJs, /class="s-line">\$\{menuTile\("schedule"\)\}<div><strong>子タスクの担当変更を許可/);
  assert.match(settingsJs, /data-share-tab="email">\$\{glyph\("mail"\)\}<span>メールで招待<\/span>/);
  assert.match(settingsJs, /data-share-tab="link">\$\{glyph\("integrations"\)\}<span>招待リンクを発行<\/span>/);

  // 3) Account menu color-tinted icon tiles
  assert.match(accountContent, /className="account-group" data-account-icon=\{icon\}/);
  assert.match(accountContent, /data-account-icon="plan"/);
  assert.match(accountContent, /data-account-icon="support"/);
  assert.match(accountContent, /data-account-icon="logout"/);
  assert.match(
    settingsLandingCss,
    /#account-controls :is\(\.account-group:not\(\.profile-editor\) > summary, \.account-support, \.account-exit\) > svg:first-child\s*\{[^}]*?width:32px;[^}]*?height:32px;[^}]*?border-radius:10px;/,
  );

  // 4) Todo later popup menu, filter sheet, dependency controls, context picker tabs, learning modes
  assert.match(laterJs, /option\.dataset\.laterOption = kind;/);
  assert.match(laterJs, /option\.innerHTML = `\$\{laterIcons\[kind\]\}<span>\$\{label\}<\/span>`;/);
  assert.match(indexHtml, /id="task-filter-sheet-title"[\s\S]*?class="menu-inline-icon"/);
  assert.match(indexHtml, /data-mode="flow"[^>]*><svg class="menu-inline-icon"/);
  assert.match(indexHtml, /data-mode="stage"[^>]*><svg class="menu-inline-icon"/);
  assert.match(indexHtml, /data-dependency-filter[^>]*><svg class="menu-inline-icon"/);
  assert.match(hayateContextsJs, /data-tab="task" aria-selected="true">\$\{hayateContextIcons\.task\}<span>タスク<\/span>/);
  assert.match(hayateContextsJs, /data-tab="instruction" aria-selected="false">\$\{hayateContextIcons\.instruction\}<span>AIへの指示<\/span>/);
  assert.match(instructionsJs, /iconSpan\.className = "rules-learning-mode-icon";/);
  assert.match(boardCss, /\.s-share-tabs \[role="tab"\]\s*\{[^}]*?display:\s*inline-flex;[^}]*?gap:\s*6px;/);
  assert.match(boardCss, /\.later-popup \.hayate-choices button\s*\{[^}]*?display:\s*inline-flex;/);

  // 5) Dark mode luminous icon tile overrides
  assert.match(ambienceCss, /& \.menu-icon-tile,\s*& \.rules-learning-mode-icon\s*\{/);
  assert.match(
    ambienceCss,
    /& #account-controls :is\(\.account-group:not\(\.profile-editor\) > summary, \.account-support, \.account-exit\) > svg:first-child\s*\{/,
  );
});

test("プロフィールの風景だけを左右・上端で透明にし、相棒の絵をマスクしない", () => {
  const css = readFileSync("../docs/mockups/settings.css", "utf8");
  const landscape = css.match(/\.identity::before\s*\{([^}]+)\}/)?.[1] ?? "";
  const companion = css.match(/\.identity \.dialog-dismiss\s*\{([^}]*--companion-front[^}]*)\}/)?.[1] ?? "";
  assert.match(landscape, /var\(--landscape-preview-still\)/);
  const mask = landscape.match(/radial-gradient\(ellipse (\d+)% (\d+)% at 50% 100%, black \d+%, transparent 100%\)/);
  assert.ok(mask && Number(mask[1]) <= 50 && Number(mask[2]) <= 100);
  assert.match(companion, /var\(--companion-front,/);
  assert.doesNotMatch(companion, /mask/);
});
