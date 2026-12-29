export default {
  files: {
    "ambienceCss": "public/live/ambience.css",
    "annotateJs": "public/live/annotate.js",
    "boardCss": "public/live/board.css",
  },
  cases: [
    ["annotateJs", "const panel = document.createElement(\"section\");", "const panel = document.createElement(\"details\");"],
    ["annotateJs", "<span>ファイルを添付</span><button type=\"button\" class=\"drawing-add\" data-choose aria-label=\"ファイルを添付\" title=\"ファイルを添付\">${actionIcons.add}</button>", "<span>スクショを添付</span>"],
    ["annotateJs", "const view = panel.querySelector(\".drawing-preview\");", "const view = panel.querySelector(\"div\");"],
    ["annotateJs", "        window.takaToast?.error(\"12MB以下のPNG、JPEG、WebPを選んでください。\", {", "        /* toast removed */ if (false) window.takaToast?.error(\"\", {"],
    ["boardCss", ".request-composer :is(summary,.drawing-head) > svg:first-child {", ".request-composer :is(summary,.drawing-head) svg:first-child {"],
    ["boardCss", ".request-composer .drawing .drawing-add {\n  flex:none; width:44px; height:44px;", ".request-composer .drawing .drawing-add {\n  flex:none; width:24px; height:24px;"],
    ["ambienceCss", "      & :is(.drawing-add, .drawing-actions button, footer button[type=button]) {", "      & :is(.drawing-actions button, footer button[type=button]) {"],
  ],
};
