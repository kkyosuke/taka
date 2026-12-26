export default {
  files: {
    "boardCss": "public/live/board.css",
    "mockupAppCss": "../docs/mockups/app.css",
    "mockupDeckCss": "../docs/mockups/deck.css",
  },
  cases: [
    ["mockupAppCss", "    transform: translate3d(0, 0, 0);\n    backface-visibility: hidden;\n    will-change: transform;", "    transform: none;\n    backface-visibility: hidden;\n    will-change: transform;"],
    ["mockupAppCss", "    transform: translate3d(0, 0, 0);\n    backface-visibility: hidden;\n    will-change: transform;", "    transform: translate3d(0, 0, 0);\n    backface-visibility: visible;\n    will-change: transform;"],
    ["mockupAppCss", "    transform: translate3d(0, 0, 0);\n    backface-visibility: hidden;\n    will-change: transform;", "    transform: translate3d(0, 0, 0);\n    backface-visibility: hidden;\n    will-change: auto;"],
    ["boardCss", "  body[data-authenticated] > header {\n    z-index: 3;\n  }", "  body[data-authenticated] > header {\n    z-index: 1;\n  }"],
    ["boardCss", "  body[data-authenticated]:has(#page-tasks:not([hidden])) {\n    overflow-x: clip;\n  }", "  body[data-authenticated]:has(#page-tasks:not([hidden])) {\n    overflow-x: hidden;\n  }"],
    ["boardCss", "    position: fixed;\n    inset: auto 0 0 0;\n    width: 100%;", "    position: static;\n    inset: auto 0 0 0;\n    width: 100%;"],
    ["boardCss", "    position: fixed;\n    inset: auto 0 0 0;\n    width: 100%;", "    position: fixed;\n    inset: auto;\n    width: 100%;"],
    ["boardCss", "    box-shadow: 0 -4px 18px #1637680a;\n    transform: translate3d(0, 0, 0);\n    backface-visibility: hidden;\n    will-change: transform;", "    box-shadow: 0 -4px 18px #1637680a;\n    transform: none;\n    backface-visibility: hidden;\n    will-change: transform;"],
    ["boardCss", "    box-shadow: 0 -4px 18px #1637680a;\n    transform: translate3d(0, 0, 0);\n    backface-visibility: hidden;\n    will-change: transform;", "    box-shadow: 0 -4px 18px #1637680a;\n    transform: translate3d(0, 0, 0);\n    backface-visibility: visible;\n    will-change: transform;"],
    ["boardCss", "    box-shadow: 0 -4px 18px #1637680a;\n    transform: translate3d(0, 0, 0);\n    backface-visibility: hidden;\n    will-change: transform;", "    box-shadow: 0 -4px 18px #1637680a;\n    transform: translate3d(0, 0, 0);\n    backface-visibility: hidden;\n    will-change: auto;"],
    ["mockupDeckCss", '  body.todo-keyboard-open:has(#page-todo:not([hidden])) nav[aria-label="メイン"]', '  body.todo-keyboard-open nav[aria-label="メイン"]'],
  ],
};
