export default {
  files: {
    "boardCss": "public/live/board.css",
    "inviteAcceptForm": "src/app/invite/[token]/accept-form.tsx",
    "mockupSettings": "../docs/mockups/settings.js",
  },
  cases: [
    ["boardCss", "height: min(620px, 86dvh);", "height: auto;"],
    ["boardCss", "#edit-setting[open]:has(.s-share-dialog) {\n  display: flex;", "#edit-setting:has(.s-share-dialog) {\n  display: block;"],
    ["boardCss", ".s-share-dialog .s-top {\n  margin-bottom: 0;\n}", ".s-share-dialog .s-top {\n  margin-bottom: 16px;\n}"],
    ["boardCss", ".s-share-dialog :is(#share-issued-url, #share-status, #share-error):empty {\n  display: none;\n}", ".s-share-dialog :is(#share-issued-url, #share-status, #share-error):empty {\n  display: block;\n}"],
    ["mockupSettings", 'role="tablist" aria-label="招待方法"', 'class="no-tabs"'],
    ["mockupSettings", 'showIssued(res.url, "招待リンクを発行しました。URL は一度だけ表示されます。"),\n            "link",', 'showIssued(res.url, "招待リンクを発行しました。URL は一度だけ表示されます。"),'],
    ["inviteAcceptForm", "disabled={!ready}", "disabled={false}"],
  ],
};
