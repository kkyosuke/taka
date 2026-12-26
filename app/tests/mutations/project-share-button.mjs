export default {
  files: {
    "boardCss": "public/live/board.css",
  },
  cases: [
    ["boardCss", ".s-project-row {\n  display: flex;\n  align-items: center;", ".s-project-row {\n  display: flex;\n  align-items: stretch;"],
    ["boardCss", "  border-bottom: 1px solid var(--line);\n}\n.s-project-row > .s-line", "  border-bottom: 0;\n}\n.s-project-row > .s-line"],
    ["boardCss", "  height: 36px;\n  min-height: 36px;", "  height: auto;\n  min-height: 44px;"],
    ["boardCss", "  padding: 0 13px;\n  border-radius: 999px;", "  padding: 0 13px;\n  border-radius: 12px;"],
    ["boardCss", ".s-share-btn::after {\n  content: \"\";\n  position: absolute;\n  inset: -4px 0;\n}", ".s-share-btn::after {\n  content: none;\n}"],
    ["boardCss", "  body:has(#mobile-sky[data-light=night]) .s-share-btn {\n    background: #1b3155;\n    color: #b9d7ff;", "  body:has(#mobile-sky[data-light=night]) .s-share-btn {\n    background: #ffffff;\n    color: #000000;"],
  ],
};
