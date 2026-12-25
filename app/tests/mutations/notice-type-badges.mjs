export default {
  files: {
    "ambienceCss": "public/live/ambience.css",
    "boardCss": "public/live/board.css",
    "liveModel": "public/live/model.js",
    "morningJs": "public/live/morning.js",
  },
  cases: [
    ["morningJs", '<span class="notice-kind morning" data-notice-type="morning">${sunIcon}<span>朝の報告</span></span>', "<span>朝の報告</span>"],
    ["morningJs", 'panel.dataset.noticeKind = "morning";', ""],
    ["liveModel", 'label: "AIへの指示の改善",', 'label: "通知",'],
    ["liveModel", 'label: "作業の停滞",', 'label: "停滞",'],
    ["liveModel", 'label: "先行タスク完了",', 'label: "完了",'],
    ["boardCss", ".notice-kind.learning { color: #5b21b6; background: #f2ecff; border-color: #d6c3fe; }", ".notice-kind.removed { color: #5b21b6; }"],
    ["ambienceCss", "& .notice-kind.morning { color:#ffe08a; background:#3f3016; border-color:#755925; }", "& .notice-kind.removed { color:#ffe08a; }"],
  ],
};
