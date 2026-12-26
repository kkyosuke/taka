export default {
  files: {
    "accountHeadingTsx": "src/app/account/heading.tsx",
    "boardTabSwipe": "public/live/board-tab-swipe.js",
    "mockupApp": "../docs/mockups/app.js",
    "planEditorJs": "public/live/plan-editor.js",
    "planPanelTsx": "src/app/account/plan-panel.tsx",
    "settingsLandingCss": "public/live/settings-landing.css",
    "settingsLandingJs": "public/live/settings-landing.js",
  },
  cases: [
    ["settingsLandingJs", "icon(\"M15 18l-6-6 6-6\")", "icon(\"M5 15l7-7 7 7\")"],
    ["settingsLandingJs", "if (dx <= 0 || dx <= Math.abs(dy) * BACK_SWIPE_RATIO) return false;", "if (dx <= 0) return false;"],
    ["settingsLandingJs", "return dx >= BACK_SWIPE_FLING_DISTANCE && velocity >= BACK_SWIPE_FLING_VELOCITY;", "return false;"],
    ["settingsLandingCss", "color:#dbeaff;", "color:var(--accent);"],
    ["boardTabSwipe", "#page-schedules[data-plan-detail]:not([hidden]), ", ""],
    ["mockupApp", "back: icon(\"M15 18l-6-6 6-6\")", "back: icon(\"M19 12H5m6-6-6 6 6 6\")"],
    ["accountHeadingTsx", "<path d=\"M15 18l-6-6 6-6\" />", "<path d=\"M19 12H5m6-6-6 6 6 6\" />"],
    ["planEditorJs", "back.title = \"定期タスク一覧に戻る\";", ""],
    ["planPanelTsx", "className=\"plan-usage-shortcut-chevron\"", "className=\"plan-usage-shortcut-plain\""],
  ],
};
