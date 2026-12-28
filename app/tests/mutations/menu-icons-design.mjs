export default {
  files: {
    "accountContent": "src/app/account/content.tsx",
    "ambienceCss": "public/live/ambience.css",
    "hayateContextsJs": "public/live/hayate-contexts.js",
    "laterJs": "public/live/later.js",
    "mockupSettings": "../docs/mockups/settings.js",
    "settingsCss": "../docs/mockups/settings.css",
  },
  cases: [
    ["settingsCss", "ellipse 50% 96% at 50% 100%", "ellipse 90% 96% at 50% 100%"],
    [
      "settingsCss",
      ".menu-icon-tile {\n  display: inline-grid;\n  place-items: center;\n  width: 32px;\n  height: 32px;",
      ".menu-icon-tile {\n  display: none;\n  width: 0;\n  height: 0;",
    ],
    [
      "mockupSettings",
      'data-share-tab="email">${glyph("mail")}<span>メールで招待</span>',
      'data-share-tab="email">メールで招待',
    ],
    [
      "mockupSettings",
      '<label class="s-line">${menuTile("projects")}<div><strong>プロジェクトの作成・編集を許可</strong>',
      '<label class="s-line"><div><strong>プロジェクトの作成・編集を許可</strong>',
    ],
    [
      "mockupSettings",
      '${menuTile("todo")}\n        <span class="project-pref-copy">Todo に表示',
      '<span class="project-pref-copy">Todo に表示',
    ],
    [
      "accountContent",
      '<details className="account-group" data-account-icon={icon}>',
      '<details className="account-group">',
    ],
    [
      "laterJs",
      "option.innerHTML = `${laterIcons[kind]}<span>${label}</span>`;",
      "option.textContent = label;",
    ],
    [
      "hayateContextsJs",
      'data-tab="task" aria-selected="true">${hayateContextIcons.task}<span>タスク</span>',
      'data-tab="task" aria-selected="true">タスク',
    ],
    [
      "ambienceCss",
      "& .menu-icon-tile,\n    & .rules-learning-mode-icon {",
      "& .removed-menu-icon-tile {",
    ],
  ],
};
